// Интеграция агента с сервисами Яндекса (календарь, почта, контест): студент
// отдаёт серверу Cookie-заголовок своей паспортной сессии Яндекса, и бекенд
// mcp.lmsapi.cu3rd.ru сам ходит в calendar.yandex.ru, mail.yandex.ru и
// contest.yandex.ru — браузер может быть закрыт. Режим только серверный (hosted).
//
// Все три сервиса авторизуются паспортными куками Яндекса (Session_id и
// компания), поэтому отдаём все куки, видимые для contest.yandex.ru, одним
// заголовком: он же проходит для календаря и почты. На сервере кука хранится
// в двух сессиях (contest и ycal, почта ходит через ycal). Перелогин меняет
// Session_id: пока интеграция включена, переливаем свежий набор на оба бекенда
// из browser.cookies.onChanged. Удаление Session_id (выход) выключает интеграцию.

import browser from 'webextension-polyfill';
import * as mcpApi from './mcp-api';
import { mcpStudentId } from './mcp-loop';

const CONTEST_ORIGIN = 'https://contest.yandex.ru';
// Куки, по которым сервисы Яндекса узнают студента; без неё сессии нет.
const SESSION_COOKIE = 'Session_id';

// Намерение студента: интеграция включена. По этому флагу воркер переливает
// свежие куки после перелогина и выключает интеграцию при выходе из Яндекса.
const STORAGE_YANDEX_ENABLED = 'mcpYandexEnabled';
// Прежнее имя флага (только контест) — переносим один раз.
const STORAGE_CONTEST_ENABLED_LEGACY = 'mcpContestEnabled';

async function isYandexEnabled(): Promise<boolean> {
  const stored = await browser.storage.local.get(STORAGE_YANDEX_ENABLED);
  return stored[STORAGE_YANDEX_ENABLED] === true;
}

/** Cookie-заголовок паспортной сессии; нет Session_id — студент не залогинен. */
async function grabCookieHeader(): Promise<string> {
  const cookies = await browser.cookies.getAll({ url: `${CONTEST_ORIGIN}/` });
  if (!cookies.some((c) => c.name === SESSION_COOKIE && c.value)) {
    throw new Error('не нашёл сессию Яндекса — войдите в любой сервис Яндекса и попробуйте снова');
  }
  return cookies
    .filter((c) => c.value)
    .map((c) => `${c.name}=${c.value}`)
    .join('; ');
}

export interface YandexStates {
  contest: mcpApi.ContestState;
  ycal: mcpApi.YcalState;
}

/**
 * Включает/выключает интеграцию со всеми яндекс-сервисами; возвращает состояния
 * с сервера. Включение шлёт куку на оба бекенда (contest и ycal); если один из
 * них не принял куку (например, бекенд ещё не обновлён), второй всё равно
 * остаётся включённым, а текст ошибки уходит в error.
 */
export async function mcpYandexSetEnabled(
  enabled: boolean
): Promise<YandexStates & { error?: string }> {
  const id = await mcpStudentId();
  if (!enabled) {
    await browser.storage.local.set({ [STORAGE_YANDEX_ENABLED]: false });
    await Promise.allSettled([mcpApi.disableContest(id), mcpApi.disableYcal(id)]);
    const [contest, ycal] = await Promise.all([
      mcpApi.getContestState(id),
      mcpApi.getYcalState(id),
    ]);
    return { contest, ycal };
  }
  const cookie = await grabCookieHeader();
  const errors: string[] = [];
  const [contest, ycal] = await Promise.all([
    mcpApi.enableContest(id, { cookie }).catch((e) => {
      errors.push(`контест: ${(e as Error)?.message || e}`);
      return mcpApi.getContestState(id);
    }),
    mcpApi.enableYcal(id, { cookie }).catch((e) => {
      errors.push(`календарь/почта: ${(e as Error)?.message || e}`);
      return mcpApi.getYcalState(id);
    }),
  ]);
  await browser.storage.local.set({ [STORAGE_YANDEX_ENABLED]: true });
  return { contest, ycal, error: errors.join('; ') || undefined };
}

// Перелогин в Яндексе меняет Session_id: пока интеграция включена, переливаем
// свежий набор кук на оба бекенда. Удаление Session_id (выход) выключает всё.
function onCookieChanged(change: browser.Cookies.OnChangedChangeInfoType): void {
  const cookie = change.cookie;
  const yandexDomain = cookie.domain === 'yandex.ru' || cookie.domain.endsWith('.yandex.ru');
  if (cookie.name !== SESSION_COOKIE || !yandexDomain) return;
  void (async () => {
    if (!(await isYandexEnabled())) return;
    try {
      const id = await mcpStudentId();
      if (change.removed || !cookie.value) {
        await browser.storage.local.set({ [STORAGE_YANDEX_ENABLED]: false });
        await Promise.allSettled([mcpApi.disableContest(id), mcpApi.disableYcal(id)]);
        return;
      }
      const body = { cookie: await grabCookieHeader() };
      await Promise.allSettled([mcpApi.enableContest(id, body), mcpApi.enableYcal(id, body)]);
    } catch (error) {
      console.warn(
        '[MCP] не удалось обновить сессию яндекс-сервисов:',
        (error as Error)?.message || error
      );
    }
  })();
}

export function initMcpYandex(): void {
  // Миграция с флага «только контест»: включённый контест = включённые сервисы.
  void browser.storage.local
    .get([STORAGE_YANDEX_ENABLED, STORAGE_CONTEST_ENABLED_LEGACY])
    .then((stored) => {
      if (stored[STORAGE_YANDEX_ENABLED] === undefined && stored[STORAGE_CONTEST_ENABLED_LEGACY]) {
        void browser.storage.local.set({ [STORAGE_YANDEX_ENABLED]: true });
      }
      void browser.storage.local.remove(STORAGE_CONTEST_ENABLED_LEGACY);
    });
  browser.cookies.onChanged.addListener(onCookieChanged);
}
