// Чистая логика MCP-исполнителя: валидация вызова, сборка URL, конфиг для
// агента, backoff. Отдельно от mcp-api.ts и mcp-loop.ts, чтобы проверялось
// без браузера (tests/source/mcp-calls.test.ts).
//
// Расширение — «тупой исполнитель»: бекенд присылает {method, path, query,
// body} или {…, multipart} для загрузки файлов, мы выполняем запрос к LMS с
// куками студента и возвращаем ответ как есть. Схемы LMS API здесь нет и быть
// не должно — какие запросы нужны агенту, решает бекенд.

/** Вызов от бекенда (GET /api/v1/poll). body — JSON-строка или null. */
export interface McpCall {
  id: string;
  method: string;
  path: string;
  query?: string | null;
  body?: string | null;
  /** Multipart-тело (загрузка файлов); заменяет body. */
  multipart?: McpMultipart | null;
}

/**
 * Multipart/form-data тело вызова: текстовые поля и один файловый part.
 * Содержимое файла приходит base64 (или data URL) — бинарь через JSON не
 * пронести, поэтому декодируем здесь, при сборке FormData.
 */
export interface McpMultipart {
  fields?: Record<string, string> | null;
  filename: string;
  file_content_type?: string | null;
  file: string;
}

/** Что возвращаем бекенду (POST /api/v1/calls/{id}/result). */
export interface McpCallResult {
  status: 'ok' | 'error';
  status_code?: number;
  body?: string;
  /** body закодирован base64 (нетекстовый ответ, например файл). */
  body_base64?: boolean;
  error?: string;
}

const ALLOWED_METHODS = new Set(['GET', 'POST', 'PUT', 'DELETE', 'PATCH']);

/** Методы, у которых тело запроса имеет смысл. */
export const METHODS_WITH_BODY = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * Проверка вызова перед выполнением: null — можно выполнять, иначе текст
 * ошибки для postResult. Пускаем только /api/* — всё остальное для агента
 * не предназначено.
 */
export function validateCall(call: McpCall): string | null {
  if (typeof call.path !== 'string' || !call.path.startsWith('/api/')) {
    return 'недопустимый путь: ожидается /api/...';
  }
  // Абсолютный URL или «..» в пути увели бы запрос с origin LMS.
  if (call.path.includes('://') || call.path.includes('..')) {
    return 'недопустимый путь';
  }
  if (!ALLOWED_METHODS.has(call.method)) {
    return `недопустимый метод: ${call.method}`;
  }
  return null;
}

/** Путь с query-строкой из вызова. */
export function buildCallUrl(path: string, query?: string | null): string {
  return query ? `${path}?${query}` : path;
}

/** base64 или data URL → байты. Бросает Error на невалидном вводе. */
export function decodeFileContent(content: string): Uint8Array<ArrayBuffer> {
  let payload = content.trim();
  if (payload.startsWith('data:')) {
    const comma = payload.indexOf(',');
    if (comma < 0) throw new Error('невалидный data URL');
    payload = payload.slice(comma + 1);
  }
  let binary: string;
  try {
    binary = atob(payload);
  } catch (_error) {
    throw new Error('содержимое файла не декодируется из base64');
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/**
 * FormData из multipart-описания вызова. Content-Type с boundary выставит
 * сам fetch — вручную его ставить нельзя.
 */
export function buildMultipartFormData(multipart: McpMultipart): FormData {
  if (!multipart.filename) throw new Error('в multipart нет filename');
  const form = new FormData();
  for (const [name, value] of Object.entries(multipart.fields ?? {})) {
    form.append(name, value);
  }
  const blob = new Blob([decodeFileContent(multipart.file)], {
    type: multipart.file_content_type || 'application/octet-stream',
  });
  form.append('file', blob, multipart.filename);
  return form;
}

// Content-Type, чьи тела безопасно читать как текст.
const TEXTUAL_CONTENT_TYPE = /(^text\/|json|xml|javascript|x-www-form-urlencoded|svg)/i;

/**
 * Тело ответа в форму результата: текст отдаём строкой, бинарь — base64
 * с флагом body_base64. response.text() на бинарном теле молча заменил бы
 * битые UTF-8-последовательности на U+FFFD, и файл доехал бы испорченным.
 */
export function encodeBody(
  bytes: Uint8Array,
  contentType: string | null
): Pick<McpCallResult, 'body' | 'body_base64'> {
  let textual = contentType != null && TEXTUAL_CONTENT_TYPE.test(contentType);
  if (!textual) {
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      textual = true;
    } catch (_error) {}
  }
  if (textual) return { body: new TextDecoder().decode(bytes) };
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return { body: btoa(binary), body_base64: true };
}

/**
 * Готовый конфиг MCP-сервера для Claude Code/Desktop. Ключ вставляется
 * целиком: он показывается один раз и больше нигде не хранится.
 */
export function buildAgentConfig(key: string): string {
  return JSON.stringify(
    {
      mcpServers: {
        'cu-lms': {
          type: 'http',
          url: 'https://mcp.lmsapi.cu3rd.ru/mcp',
          headers: { Authorization: `Bearer ${key}` },
        },
      },
    },
    null,
    2
  );
}

// Poll упал — ждём подольше с каждой неудачей, но не дольше минуты: бекенд
// может просто перезагружаться, и долбить его в это время незачем.
const POLL_BACKOFF_BASE_MS = 5000;
const POLL_BACKOFF_MAX_MS = 60000;

export function pollBackoffMs(failures: number): number {
  const power = Math.max(0, failures - 1);
  return Math.min(POLL_BACKOFF_BASE_MS * 2 ** power, POLL_BACKOFF_MAX_MS);
}
