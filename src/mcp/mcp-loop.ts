// Цикл исполнения MCP-вызовов в background.
//
// Бекенд mcp.lmsapi.cu3rd.ru держит очередь вызовов от AI-агентов студента.
// Пока студент включил «Доступ агентов к LMS» в попапе, мы long-poll'им
// очередь, выполняем каждый вызов как fetch к LMS с его куками и возвращаем
// ответ бекенду. Расширение ничего не знает о схеме LMS API — валидирует
// только форму вызова (см. mcp-calls.ts).
//
// Service worker MV3 засыпает, поэтому цикл подстрахован alarm'ом
// `mcp-keepalive` (паттерн offline/offline-sync.ts): раз в минуту он
// перезапускает цикл, если тот умер вместе с воркером.

import browser from 'webextension-polyfill';
import * as mcpApi from './mcp-api';
import {
  buildCallUrl,
  buildMultipartFormData,
  encodeBody,
  pollBackoffMs,
  validateCall,
  METHODS_WITH_BODY,
  type McpCall,
  type McpCallResult,
} from './mcp-calls';
import { workshopIdentity } from '../workshop-background';

const STORAGE_ENABLED = 'mcpEnabled';
// Метка последнего успешного poll — попап по ней рисует «расширение на связи».
const STORAGE_LAST_POLL_OK = 'mcpLastPollOk';
// Последний известный student_id: в Firefox id достаётся только из открытой
// вкладки LMS, а поллить надо и после её закрытия. Кэш живёт до первого 401.
const STORAGE_STUDENT_ID = 'mcpStudentId';

const ALARM = 'mcp-keepalive';
// Long-poll: бекенд держит соединение до 25 секунд и отвечает 204, если
// вызовов не было. Держать дольше не стоит — service worker всё равно
// недолговечен.
const POLL_TIMEOUT_SEC = 25;

interface McpDeps {
  /** Origin LMS, где сейчас работает студент; null — origin ещё неизвестен. */
  lmsOrigin: () => string | null;
  /** path → полный URL на текущем origin (как в background.ts). */
  lmsApi: (path: string) => string;
}

let deps: McpDeps | null = null;
// Guard от дублей: alarm, попап и onStartup могут позвать start одновременно.
let running = false;
let abort: AbortController | null = null;

async function isEnabled(): Promise<boolean> {
  const stored = await browser.storage.local.get(STORAGE_ENABLED);
  return stored[STORAGE_ENABLED] === true;
}

/**
 * student_id из LMS — тот же механизм, что у workshop (вкладка LMS в Safari и
 * Firefox). Не удалось достать сейчас (вкладка закрыта) — берём кэш, чтобы
 * поллинг продолжался; 401 от бекенда всё равно перерегистрирует устройство.
 */
export async function mcpStudentId(): Promise<string> {
  if (!deps) throw new Error('MCP не инициализирован');
  const stored = await browser.storage.local.get(STORAGE_STUDENT_ID);
  const cached = stored[STORAGE_STUDENT_ID];
  try {
    const id = await workshopIdentity(deps.lmsApi);
    if (id !== cached) await browser.storage.local.set({ [STORAGE_STUDENT_ID]: id });
    return id;
  } catch (error) {
    if (typeof cached === 'string' && cached) return cached;
    throw error;
  }
}

/** Пауза, которую можно прервать остановкой цикла. */
function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true }
    );
  });
}

/**
 * Выполняет один вызов и возвращает результат бекенду. 4xx/5xx от LMS — это
 * НЕ ошибка исполнения: агенту нужен настоящий ответ, включая статус.
 */
async function executeCall(id: string, call: McpCall): Promise<void> {
  const post = (result: McpCallResult) => mcpApi.postResult(id, call.id, result);

  const invalid = validateCall(call);
  if (invalid) {
    await post({ status: 'error', error: invalid });
    return;
  }
  const origin = deps?.lmsOrigin();
  if (!origin) {
    await post({ status: 'error', error: 'откройте LMS — расширение не знает её адрес' });
    return;
  }

  const headers: Record<string, string> = { Accept: 'application/json' };
  const init: RequestInit = { method: call.method, credentials: 'include', headers };
  if (call.multipart != null && METHODS_WITH_BODY.has(call.method)) {
    // Загрузка файлов: /content в LMS принимает только multipart/form-data.
    // Content-Type не ставим — fetch сам добавит boundary FormData.
    try {
      init.body = buildMultipartFormData(call.multipart);
    } catch (error) {
      await post({ status: 'error', error: (error as Error)?.message || String(error) });
      return;
    }
  } else if (call.body != null && METHODS_WITH_BODY.has(call.method)) {
    headers['Content-Type'] = 'application/json';
    init.body = call.body;
  }

  try {
    const response = await fetch(origin + buildCallUrl(call.path, call.query), init);
    // Не response.text(): на бинарном теле (файлы) он молча испортил бы байты.
    const { body, body_base64 } = encodeBody(
      new Uint8Array(await response.arrayBuffer()),
      response.headers.get('Content-Type')
    );
    await post({ status: 'ok', status_code: response.status, body, body_base64 });
  } catch (error) {
    await post({ status: 'error', error: (error as Error)?.message || String(error) });
  }
}

async function loop(): Promise<void> {
  abort = new AbortController();
  const signal = abort.signal;
  let failures = 0;
  try {
    while (!signal.aborted && (await isEnabled())) {
      try {
        const id = await mcpStudentId();
        const call = await mcpApi.poll(id, POLL_TIMEOUT_SEC, signal);
        failures = 0;
        await browser.storage.local.set({ [STORAGE_LAST_POLL_OK]: Date.now() });
        if (call) await executeCall(id, call);
      } catch (error) {
        // Остановку по abort ошибкой не считаем.
        if (signal.aborted) break;
        failures += 1;
        console.warn('[MCP] poll не удался:', (error as Error)?.message || error);
        await sleep(pollBackoffMs(failures), signal);
      }
    }
  } finally {
    running = false;
    abort = null;
  }
}

/** Запускает цикл, если MCP включён и цикл ещё не идёт. */
export async function startMcpLoop(): Promise<void> {
  if (running || !(await isEnabled())) return;
  running = true;
  void loop();
}

export function stopMcpLoop(): void {
  abort?.abort();
}

async function syncAlarm(enabled: boolean): Promise<void> {
  if (!browser.alarms) return;
  if (!enabled) {
    await browser.alarms.clear(ALARM);
    return;
  }
  const existing = await browser.alarms.get(ALARM);
  if (!existing) browser.alarms.create(ALARM, { periodInMinutes: 1 });
}

// --- ДЛЯ ПОПАПА ---

export interface McpState {
  enabled: boolean;
  /** Бекенд знает это устройство (удалось спросить список ключей). */
  registered: boolean;
  keys: mcpApi.AgentKey[];
  lastPollOk: number | null;
  /** Hosted-режим с сервера; нет — бекенд не ответил. */
  hosted?: mcpApi.HostedState;
  /** Интеграция с time.cu.ru с сервера; нет — бекенд не ответил. */
  time?: mcpApi.TimeState;
  /** Интеграция с контестом с сервера; нет — бекенд не ответил. */
  contest?: mcpApi.ContestState;
  /** Интеграция с календарём/почтой Яндекса с сервера; нет — бекенд не ответил. */
  ycal?: mcpApi.YcalState;
  /** Режим только для чтения с сервера; нет — бекенд не ответил. */
  readOnly?: mcpApi.ReadOnlyState;
  error?: string;
}

export async function mcpGetState(): Promise<McpState> {
  const stored = await browser.storage.local.get([STORAGE_ENABLED, STORAGE_LAST_POLL_OK]);
  const base = {
    enabled: stored[STORAGE_ENABLED] === true,
    lastPollOk:
      typeof stored[STORAGE_LAST_POLL_OK] === 'number' ? stored[STORAGE_LAST_POLL_OK] : null,
  };
  try {
    const id = await mcpStudentId();
    const keys = await mcpApi.listAgentKeys(id);
    // Hosted-, time-, contest-, ycal- и read-only-состояние — не критично: без них попап просто не покажет тумблеры.
    let hosted: mcpApi.HostedState | undefined;
    try {
      hosted = await mcpApi.getHostedState(id);
    } catch (_error) {}
    let time: mcpApi.TimeState | undefined;
    try {
      time = await mcpApi.getTimeState(id);
    } catch (_error) {}
    let contest: mcpApi.ContestState | undefined;
    try {
      contest = await mcpApi.getContestState(id);
    } catch (_error) {}
    let ycal: mcpApi.YcalState | undefined;
    try {
      ycal = await mcpApi.getYcalState(id);
    } catch (_error) {}
    let readOnly: mcpApi.ReadOnlyState | undefined;
    try {
      readOnly = await mcpApi.getReadOnlyState(id);
    } catch (_error) {}
    return { ...base, registered: true, keys, hosted, time, contest, ycal, readOnly };
  } catch (error) {
    // LMS закрыта или бекенд недоступен — попап покажет это, а не упадёт.
    return { ...base, registered: false, keys: [], error: (error as Error)?.message };
  }
}

export async function mcpSetEnabled(enabled: boolean): Promise<McpState> {
  await browser.storage.local.set({ [STORAGE_ENABLED]: enabled });
  await syncAlarm(enabled);
  if (enabled) {
    // Регистрируемся сразу, чтобы попап сразу увидел ключи; не получилось
    // (LMS закрыта) — не страшно, цикл перерегистрируется при первом 401.
    try {
      await mcpApi.register(await mcpStudentId());
    } catch (_error) {}
    await startMcpLoop();
  } else {
    stopMcpLoop();
  }
  return mcpGetState();
}

/**
 * Включает/выключает для агентов режим только для чтения; возвращает состояние
 * с сервера. Флаг живёт на сервере: он сам скрывает изменяющие инструменты от
 * агента и отвергает их вызовы, расширение только переключает.
 */
export async function mcpSetReadOnly(enabled: boolean): Promise<mcpApi.ReadOnlyState> {
  const id = await mcpStudentId();
  if (!enabled) {
    await mcpApi.disableReadOnly(id);
    return mcpApi.getReadOnlyState(id);
  }
  return mcpApi.enableReadOnly(id);
}

export async function mcpCreateKey(name: string): Promise<mcpApi.AgentKey> {
  return mcpApi.createAgentKey(await mcpStudentId(), name);
}

export async function mcpRevokeKey(id: string): Promise<null> {
  return mcpApi.revokeAgentKey(await mcpStudentId(), id);
}

// --- ИНИЦИАЛИЗАЦИЯ ---

export function initMcp(mcpDeps: McpDeps): void {
  deps = mcpDeps;

  void isEnabled().then((enabled) => {
    void syncAlarm(enabled);
    if (enabled) void startMcpLoop();
  });

  // Воркер проснулся по alarm'у — хороший момент поднять умерший цикл.
  browser.alarms?.onAlarm.addListener((alarm) => {
    if (alarm.name === ALARM) void startMcpLoop();
  });

  // Старт браузера и установка/обновление расширения.
  browser.runtime.onStartup.addListener(() => void startMcpLoop());
  browser.runtime.onInstalled.addListener(() => void startMcpLoop());

  // Флаг могли поменять мимо попапа (импорт настроек) — реагируем на само
  // хранилище, а не только на сообщение.
  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes[STORAGE_ENABLED]) return;
    const enabled = changes[STORAGE_ENABLED].newValue === true;
    void syncAlarm(enabled);
    if (enabled) void startMcpLoop();
    else stopMcpLoop();
  });
}
