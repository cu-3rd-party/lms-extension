// Интеграция агента с сервисами Яндекса (календарь, почта, контест): студент
// отдаёт серверу Cookie-заголовок своей паспортной сессии Яндекса, и бекенд
// mcp.lmsapi.cu3rd.ru сам ходит в calendar.yandex.ru, mail.yandex.ru и
// contest.yandex.ru — браузер может быть закрыт. Режим только серверный (hosted).
//
// Все сервисы авторизуются паспортными куками Яндекса (Session_id и
// компания), но набор и видимость кук у каждого свои (например, host-only
// на конкретном домене), поэтому читаем куки со всех сервисов и склеиваем в
// один Cookie-заголовок. На сервере кука хранится в двух сессиях (contest и
// ycal, почта ходит через ycal). Перелогин меняет Session_id: пока интеграция
// включена, переливаем свежий набор на оба бекенда из browser.cookies.onChanged.
// Удаление Session_id (выход) выключает интеграцию.

import browser from 'webextension-polyfill';
import * as mcpApi from './mcp-api';
import { mcpStudentId } from './mcp-loop';

// Origin'ы сервисов Яндекса, у которых читаем паспортную сессию. Список
// продублирован host-правами в manifest.config.js и в попапе (agent.js) —
// при добавлении сервиса правь все три места.
const YANDEX_ORIGINS = [
  'https://contest.yandex.ru',
  'https://calendar.yandex.ru',
  'https://mail.yandex.ru',
  'https://passport.yandex.ru',
];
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

/**
 * Cookie-заголовок паспортной сессии; нет Session_id — студент не залогинен.
 *
 * Куки собираем со всех сервисов Яндекса, а не только с contest.yandex.ru:
 * одна и та же .yandex.ru-кука может быть не видна на другом домене, а
 * сервис-специфичные host-only куки (например, после входа через passport)
 * нужны календарю и почте. Дубликаты (одинаковые domain/path/name) схлопываем.
 */
async function grabCookieHeader(): Promise<string> {
  const seen = new Set<string>();
  const parts: string[] = [];

  for (const origin of YANDEX_ORIGINS) {
    // В Firefox host-право на конкретный сервис мог не выдаться — остальные
    // сервисы всё равно проверяем, а не роняем всю интеграцию.
    const cookies = await browser.cookies.getAll({ url: `${origin}/` }).catch((error: unknown) => {
      console.warn(
        `[MCP] не удалось прочитать куки ${origin}:`,
        (error as Error)?.message || error
      );
      return [];
    });
    for (const cookie of cookies) {
      if (!cookie.value) continue;
      const key = `${cookie.domain}\u0000${cookie.path}\u0000${cookie.name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      parts.push(`${cookie.name}=${cookie.value}`);
    }
  }

  if (!parts.some((part) => part.startsWith(`${SESSION_COOKIE}=`))) {
    throw new Error('не нашёл сессию Яндекса — войдите в любой сервис Яндекса и попробуйте снова');
  }

  return parts.join('; ');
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
