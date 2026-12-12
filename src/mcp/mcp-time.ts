// Интеграция агента с time.cu.ru (форк Mattermost): студент отдаёт серверу
// сессионный токен MMAUTHTOKEN, и бекенд mcp.lmsapi.cu3rd.ru сам отвечает на
// вызовы агентов к /api/v4 — браузер может быть закрыт. Режим только
// серверный (hosted), relay через расширение для тайма не делаем.
//
// Кука MMAUTHTOKEN HttpOnly, но расширению она доступна через browser.cookies.
// При перелогине в тайм токен меняется, поэтому подписываемся на
// browser.cookies.onChanged и, пока интеграция включена, переливаем свежий
// токен на сервер сами. Выход из тайма (кука удалена) выключает интеграцию.

import browser from 'webextension-polyfill';
import * as mcpApi from './mcp-api';
import { mcpStudentId } from './mcp-loop';

const TIME_ORIGIN = 'https://time.cu.ru';
// Имя сессионной куки Mattermost; то же значение — константа CookieName на бекенде.
const SESSION_COOKIE = 'MMAUTHTOKEN';

// Намерение студента: интеграция включена. По этому флагу воркер переливает
// свежий токен после перелогина и выключает интеграцию при выходе из тайма.
// Состояние на сервере может отставать (токен протух), флаг — нет.
const STORAGE_TIME_ENABLED = 'mcpTimeEnabled';

async function isTimeEnabled(): Promise<boolean> {
  const stored = await browser.storage.local.get(STORAGE_TIME_ENABLED);
  return stored[STORAGE_TIME_ENABLED] === true;
}

/** Сессионный токен time.cu.ru; нет — студент не залогинен, ошибка для попапа. */
async function grabSessionToken(): Promise<string> {
  const cookie = await browser.cookies.get({ url: `${TIME_ORIGIN}/`, name: SESSION_COOKIE });
  if (!cookie?.value) {
    throw new Error('не нашёл сессионную куку time.cu.ru — войдите в тайм и попробуйте снова');
  }
  return cookie.value;
}

/** Включает/выключает интеграцию; возвращает состояние с сервера. */
export async function mcpTimeSetEnabled(enabled: boolean): Promise<mcpApi.TimeState> {
  const id = await mcpStudentId();
  if (!enabled) {
    await browser.storage.local.set({ [STORAGE_TIME_ENABLED]: false });
    await mcpApi.disableTime(id);
    return mcpApi.getTimeState(id);
  }
  const token = await grabSessionToken();
  const state = await mcpApi.enableTime(id, { token });
  await browser.storage.local.set({ [STORAGE_TIME_ENABLED]: true });
  return state;
}

// Перелогин в тайм меняет MMAUTHTOKEN: пока интеграция включена, переливаем
// свежий токен на сервер. Удаление куки (выход из тайма) выключает интеграцию.
function onCookieChanged(change: browser.Cookies.OnChangedChangeInfoType): void {
  const cookie = change.cookie;
  const ourDomain = cookie.domain === 'time.cu.ru' || cookie.domain.endsWith('.time.cu.ru');
  if (cookie.name !== SESSION_COOKIE || !ourDomain) return;
  void (async () => {
    if (!(await isTimeEnabled())) return;
    try {
      const id = await mcpStudentId();
      if (change.removed || !cookie.value) {
        await browser.storage.local.set({ [STORAGE_TIME_ENABLED]: false });
        await mcpApi.disableTime(id);
        return;
      }
      await mcpApi.enableTime(id, { token: cookie.value });
    } catch (error) {
      console.warn('[MCP] не удалось обновить токен тайма:', (error as Error)?.message || error);
    }
  })();
}

export function initMcpTime(): void {
  browser.cookies.onChanged.addListener(onCookieChanged);
}
