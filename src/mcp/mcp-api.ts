// Клиент бекенда mcp.lmsapi.cu3rd.ru. Бекенд принимает вызовы от AI-агентов
// студента (MCP) и релеит их в расширение; здесь только HTTP: регистрация
// устройства, ключи агентов, long-poll и возврат результатов.
//
// Авторизация — как у биржи обмена парами (plugins/timetable/swap_api.js):
// токен сессии LMS лежит в HttpOnly-куках и недоступен, поэтому бекенд
// опознаёт студента по device key из storage.local плюс X-Student-Id.

import browser from 'webextension-polyfill';
import type { McpCall, McpCallResult } from './mcp-calls';

export const MCP_BACKEND_ORIGIN = 'https://mcp.lmsapi.cu3rd.ru';

const STORAGE_DEVICE_KEY = 'mcpDeviceKey';

export interface AgentKey {
  id: string;
  name: string;
  /** Есть только в ответе на создание — дальше сервер ключ не показывает. */
  key?: string;
  created_at: string;
  last_used_at?: string | null;
}

/** Ключ устройства: генерируется один раз и живёт в storage.local. */
export async function getDeviceKey(): Promise<string> {
  const stored = await browser.storage.local.get(STORAGE_DEVICE_KEY);
  const existing = stored[STORAGE_DEVICE_KEY];
  if (typeof existing === 'string' && existing) return existing;

  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  const key = Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  await browser.storage.local.set({ [STORAGE_DEVICE_KEY]: key });
  return key;
}

export class McpApiError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message);
  }
}

/** Ошибки бекенд отдаёт как {"detail": "..."} — достаём человекочитаемое. */
async function readErrorDetail(response: Response): Promise<string> {
  try {
    const data = (await response.json()) as { detail?: unknown };
    if (typeof data?.detail === 'string' && data.detail) return data.detail;
  } catch (_error) {
    // тело не JSON — покажем просто статус
  }
  return `HTTP ${response.status}`;
}

async function rawRequest(
  studentId: string,
  method: string,
  path: string,
  body?: unknown,
  signal?: AbortSignal
): Promise<Response> {
  const deviceKey = await getDeviceKey();
  const headers: Record<string, string> = {
    Accept: 'application/json',
    Authorization: `Bearer ${deviceKey}`,
    'X-Student-Id': studentId,
  };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  return fetch(`${MCP_BACKEND_ORIGIN}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal,
  });
}

/**
 * Запрос к бекенду. 401 значит, что сервер не знает этот ключ (базу
 * пересоздали или устройство вытеснили) — перерегистрируемся и повторяем
 * один раз, как в swap_api.js.
 */
async function request<T>(
  studentId: string,
  method: string,
  path: string,
  body?: unknown,
  options: { signal?: AbortSignal; retried?: boolean } = {}
): Promise<T> {
  const response = await rawRequest(studentId, method, path, body, options.signal);

  if (response.status === 401 && !options.retried) {
    await register(studentId);
    return request<T>(studentId, method, path, body, { ...options, retried: true });
  }
  if (!response.ok && response.status !== 204) {
    throw new McpApiError(await readErrorDetail(response), response.status);
  }
  if (response.status === 204) return null as T;
  return (await response.json()) as T;
}

/**
 * Привязывает студента к устройству. Идемпотентно: зовём при включении
 * MCP-доступа и при каждом 401.
 */
export async function register(studentId: string): Promise<void> {
  const deviceKey = await getDeviceKey();
  const response = await rawRequest(studentId, 'POST', '/api/v1/register', {
    student_id: studentId,
    device_key: deviceKey,
  });
  if (!response.ok) throw new McpApiError(await readErrorDetail(response), response.status);
}

export const createAgentKey = (studentId: string, name: string): Promise<AgentKey> =>
  request<AgentKey>(studentId, 'POST', '/api/v1/agent-keys', { name });

export const listAgentKeys = (studentId: string): Promise<AgentKey[]> =>
  request<AgentKey[]>(studentId, 'GET', '/api/v1/agent-keys');

export const revokeAgentKey = (studentId: string, id: string): Promise<null> =>
  request<null>(studentId, 'DELETE', `/api/v1/agent-keys/${encodeURIComponent(id)}`);

/**
 * Long-poll следующего вызова. null — за timeout ничего не пришло (204).
 * 401 здесь обрабатывать нельзя общим путём с AbortSignal: ретрай через
 * request() уже умеет и сигнал, и перерегистрацию.
 */
export const poll = async (
  studentId: string,
  timeoutSec: number,
  signal: AbortSignal
): Promise<McpCall | null> => {
  // Сервер отдаёт конверт {"call": {...}} с полем id; null — ничего за таймаут.
  const out = await request<{ call: McpCall } | null>(
    studentId,
    'GET',
    `/api/v1/poll?timeout=${timeoutSec}`,
    undefined,
    { signal }
  );
  return out?.call ?? null;
};

/** Результат выполнения вызова. Ошибка LMS API — тоже result со status 'ok'. */
export const postResult = (
  studentId: string,
  callId: string,
  result: McpCallResult
): Promise<null> =>
  request<null>(studentId, 'POST', `/api/v1/calls/${encodeURIComponent(callId)}/result`, result);

// --- Hosted-режим: токены Keycloak живут на сервере, он сам отвечает агентам ---

/** Состояние hosted-режима на сервере. */
export interface HostedState {
  enabled: boolean;
  expires_at?: string;
  updated_at?: string;
}

/** Сессионная кука LMS (bff.cookie), которую расширение передаёт серверу при включении. */
export interface HostedCookie {
  cookie: string;
}

export const getHostedState = (studentId: string): Promise<HostedState> =>
  request<HostedState>(studentId, 'GET', '/api/v1/hosted');

export const enableHosted = (studentId: string, body: HostedCookie): Promise<HostedState> =>
  request<HostedState>(studentId, 'PUT', '/api/v1/hosted', body);

export const disableHosted = (studentId: string): Promise<null> =>
  request<null>(studentId, 'DELETE', '/api/v1/hosted');

// --- Интеграция с time.cu.ru: токен MMAUTHTOKEN живёт на сервере ---

/** Состояние интеграции с time.cu.ru на сервере. */
export interface TimeState {
  enabled: boolean;
  expires_at?: string;
  updated_at?: string;
}

/** Сессионный токен time.cu.ru (значение куки MMAUTHTOKEN). */
export interface TimeToken {
  token: string;
}

export const getTimeState = (studentId: string): Promise<TimeState> =>
  request<TimeState>(studentId, 'GET', '/api/v1/time');

export const enableTime = (studentId: string, body: TimeToken): Promise<TimeState> =>
  request<TimeState>(studentId, 'PUT', '/api/v1/time', body);

export const disableTime = (studentId: string): Promise<null> =>
  request<null>(studentId, 'DELETE', '/api/v1/time');

// --- Интеграция с Яндекс Контестом: паспортные куки живут на сервере ---

/** Состояние интеграции с контестом на сервере. */
export type ContestState = TimeState;

/** Cookie-заголовок сессии contest.yandex.ru (паспортные куки Яндекса). */
export interface ContestCookie {
  cookie: string;
}

export const getContestState = (studentId: string): Promise<ContestState> =>
  request<ContestState>(studentId, 'GET', '/api/v1/contest');

export const enableContest = (studentId: string, body: ContestCookie): Promise<ContestState> =>
  request<ContestState>(studentId, 'PUT', '/api/v1/contest', body);

export const disableContest = (studentId: string): Promise<null> =>
  request<null>(studentId, 'DELETE', '/api/v1/contest');

// --- Интеграция с Яндекс Календарём и Почтой: та же паспортная кука, что и у контеста ---

/** Состояние интеграции с календарём/почтой на сервере. */
export type YcalState = TimeState;

export const getYcalState = (studentId: string): Promise<YcalState> =>
  request<YcalState>(studentId, 'GET', '/api/v1/ycal');

export const enableYcal = (studentId: string, body: ContestCookie): Promise<YcalState> =>
  request<YcalState>(studentId, 'PUT', '/api/v1/ycal', body);

export const disableYcal = (studentId: string): Promise<null> =>
  request<null>(studentId, 'DELETE', '/api/v1/ycal');

// --- Режим только для чтения: флаг студента на сервере, тела у запросов нет ---

/** Состояние режима только для чтения на сервере. */
export interface ReadOnlyState {
  enabled: boolean;
}

export const getReadOnlyState = (studentId: string): Promise<ReadOnlyState> =>
  request<ReadOnlyState>(studentId, 'GET', '/api/v1/readonly');

export const enableReadOnly = (studentId: string): Promise<ReadOnlyState> =>
  request<ReadOnlyState>(studentId, 'PUT', '/api/v1/readonly');

export const disableReadOnly = (studentId: string): Promise<null> =>
  request<null>(studentId, 'DELETE', '/api/v1/readonly');
