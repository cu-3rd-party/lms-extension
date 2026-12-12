// Hosted-режим MCP: студент отдаёт серверу сессионную куку LMS, и дальше
// бекенд mcp.lmsapi.cu3rd.ru сам отвечает на вызовы агентов — браузер может
// быть закрыт.
//
// LMS работает через BFF: токенов Keycloak в браузере нет, API принимает
// HttpOnly-куку bff.cookie, которую BFF перевыпускает на каждый ответ
// (скользящие 14 суток). Кука HttpOnly, но расширению она доступна через
// browser.cookies; дальше сервер сам сохраняет её перевыпуск из Set-Cookie
// и пингует LMS для keep-alive.

import browser from 'webextension-polyfill';
import * as mcpApi from './mcp-api';
import { mcpStudentId } from './mcp-loop';

// Имя сессионной куки BFF; то же значение — дефолт MCP_HOSTED_COOKIE_NAME на бекенде.
const SESSION_COOKIE = 'bff.cookie';

interface HostedDeps {
  /** Origin LMS, где сейчас работает студент; null — origin ещё неизвестен. */
  lmsOrigin: () => string | null;
}

let deps: HostedDeps | null = null;

export function initMcpHosted(hostedDeps: HostedDeps): void {
  deps = hostedDeps;
}

/** Сессионная кука LMS; нет — студент не залогинен, ошибка для попапа. */
async function grabSessionCookie(): Promise<string> {
  const origin = deps?.lmsOrigin();
  if (!origin) throw new Error('откройте LMS — расширение не знает её адрес');
  const cookie = await browser.cookies.get({ url: `${origin}/`, name: SESSION_COOKIE });
  if (!cookie?.value) {
    throw new Error('не нашёл сессионную куку LMS — войдите в LMS и попробуйте снова');
  }
  return cookie.value;
}

/** Включает/выключает hosted-режим; возвращает состояние с сервера. */
export async function mcpHostedSetEnabled(enabled: boolean): Promise<mcpApi.HostedState> {
  const id = await mcpStudentId();
  if (!enabled) {
    await mcpApi.disableHosted(id);
    return mcpApi.getHostedState(id);
  }
  const cookie = await grabSessionCookie();
  return mcpApi.enableHosted(id, { cookie });
}
