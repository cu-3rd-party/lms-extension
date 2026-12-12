import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// Вкладка «Агент» попапа (src/popup/agent.js): при открытии спрашивает у
// background состояние (MCP_GET_STATE) и рисует его, тумблеры шлют MCP_*_SET.
//
// Регрессия: в 12f6ed9 вместе со старым контестом из файла выпали refresh() и
// обработчики трёх тумблеров, а вызовы refresh() остались. agent.js — обычный
// скрипт, его никто не импортирует, поэтому сборка прошла, а вкладка падала с
// «refresh is not defined»: состояние не спрашивала, статусы были пустые,
// тумблеры не реагировали.
//
// Скрипт — не модуль, поэтому читается с диска и запускается в пустом контексте,
// где нет ничего, кроме заглушек document и chrome.

interface Stub {
  textContent: string;
  className: string;
  checked: boolean;
  disabled: boolean;
  hidden: boolean;
  listeners: Record<string, Array<() => void>>;
  addEventListener(type: string, handler: () => void): void;
  append(): void;
  appendChild(): void;
}

const element = (): Stub => ({
  textContent: '',
  className: '',
  checked: false,
  disabled: false,
  hidden: false,
  listeners: {},
  addEventListener(type, handler) {
    (this.listeners[type] ??= []).push(handler);
  },
  append() {},
  appendChild() {},
});

// Обработчики асинхронные: макрозадача даёт им доработать все await.
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

// overrides подменяют поля состояния в ответе background (undefined — поля нет).
function openTab(overrides: Record<string, unknown> = {}) {
  const elements = new Map<string, Stub>();
  const sent: Array<Record<string, unknown>> = [];
  const intervals: Array<() => void> = [];

  // Состояние на «сервере»: серверный режим включён, остальное выключено.
  const state: Record<string, unknown> = {
    success: true,
    enabled: false,
    registered: true,
    keys: [],
    lastPollOk: null,
    hosted: { enabled: true, expires_at: '2026-12-31T00:00:00.000Z' },
    time: { enabled: false },
    contest: { enabled: false },
    ycal: { enabled: false },
    readOnly: { enabled: false },
    ...overrides,
  };
  // Ответ background в форме respondWith (src/background.ts).
  const reply = (message: Record<string, unknown>) =>
    message.action === 'MCP_GET_STATE' ? { ...state } : { success: true, enabled: message.enabled };

  const document = {
    getElementById: (id: string) => {
      if (!elements.has(id)) elements.set(id, element());
      return elements.get(id)!;
    },
    createElement: element,
    querySelector: () => ({ hidden: false }),
  };
  // Дисклеймеры ещё не приняты (storage пустой) — подтверждение считаем данным.
  const chrome = {
    storage: {
      local: {
        get: (_keys: unknown, callback: (stored: object) => void) => callback({}),
        set: () => {},
      },
    },
    runtime: {
      lastError: undefined,
      sendMessage: (message: Record<string, unknown>, callback: (reply: unknown) => void) => {
        sent.push(message);
        // как настоящий бекенд: переключение read-only меняет то, что вернёт MCP_GET_STATE
        if (message.action === 'MCP_READONLY_SET') {
          state.readOnly = { enabled: message.enabled };
        }
        callback(reply(message));
      },
    },
    permissions: {
      contains: (_origins: unknown, callback: (granted: boolean) => void) => callback(true),
      request: (_origins: unknown, callback: (granted: boolean) => void) => callback(true),
    },
  };

  vm.runInContext(
    readFileSync(new URL('../../src/popup/agent.js', import.meta.url), 'utf8'),
    vm.createContext({
      document,
      chrome,
      navigator: { clipboard: { writeText: async () => {} } },
      confirm: () => true,
      alert: () => {},
      prompt: () => null,
      setInterval: (handler: () => void) => {
        intervals.push(handler);
        return 0;
      },
    })
  );

  const change = async (id: string, checked: boolean) => {
    const target = elements.get(id)!;
    target.checked = checked;
    for (const handler of target.listeners.change ?? []) handler();
    await flush();
  };

  return { elements, sent, intervals, change };
}

test('при открытии спрашивает состояние и рисует его', async () => {
  const tab = openTab();
  await flush();

  expect(tab.sent).toContainEqual({ action: 'MCP_GET_STATE' });
  expect(tab.elements.get('agent-enabled-toggle')?.checked).toBe(false);
  expect(tab.elements.get('agent-status')?.textContent).toBe(
    'Выключено: агенты не могут обратиться к вашей LMS.'
  );
  expect(tab.elements.get('agent-hosted-toggle')?.checked).toBe(true);
  expect(tab.elements.get('agent-hosted-status')?.textContent).toContain(
    'Включён: сессия LMS хранится на сервере'
  );
  expect(tab.elements.get('agent-readonly-toggle')?.checked).toBe(false);
  expect(tab.elements.get('agent-readonly-status')?.textContent).toBe(
    'Выключен: агент может изменять данные от вашего имени.'
  );
});

test('read-only рисует состояние сервера и шлёт MCP_READONLY_SET в обе стороны', async () => {
  const tab = openTab();
  await flush();

  await tab.change('agent-readonly-toggle', true);
  expect(tab.sent).toContainEqual({ action: 'MCP_READONLY_SET', enabled: true });
  expect(tab.elements.get('agent-readonly-toggle')?.checked).toBe(true);
  expect(tab.elements.get('agent-readonly-status')?.textContent).toContain(
    'Включён: агент видит только читающие инструменты'
  );

  await tab.change('agent-readonly-toggle', false);
  expect(tab.sent).toContainEqual({ action: 'MCP_READONLY_SET', enabled: false });
  expect(tab.elements.get('agent-readonly-toggle')?.checked).toBe(false);
  expect(tab.elements.get('agent-readonly-status')?.textContent).toBe(
    'Выключен: агент может изменять данные от вашего имени.'
  );
});

test('read-only без ответа бекенда выключен и не переключается', async () => {
  // старый бекенд без /api/v1/readonly: состояния в ответе нет
  const tab = openTab({ readOnly: undefined });
  await flush();

  const toggle = tab.elements.get('agent-readonly-toggle')!;
  expect(toggle.disabled).toBe(true);
  expect(tab.elements.get('agent-readonly-status')?.textContent).toContain(
    'Состояние режима только для чтения неизвестно (бекенд не ответил).'
  );
});

test('read-only включённый на сервере показан включённым', async () => {
  const tab = openTab({ readOnly: { enabled: true } });
  await flush();

  expect(tab.elements.get('agent-readonly-toggle')?.checked).toBe(true);
  expect(tab.elements.get('agent-readonly-status')?.className).toBe(
    'status-text integration-status_ok'
  );
});

test('пока вкладка открыта, состояние переспрашивается по таймеру', async () => {
  const tab = openTab();
  await flush();

  expect(tab.intervals).toHaveLength(1);
  const before = tab.sent.length;
  for (const tick of tab.intervals) tick();
  await flush();

  expect(tab.sent.slice(before)).toEqual([{ action: 'MCP_GET_STATE' }]);
});

test('тумблер доступа шлёт MCP_SET_ENABLED в обе стороны', async () => {
  const tab = openTab();
  await flush();

  await tab.change('agent-enabled-toggle', true);
  expect(tab.sent).toContainEqual({ action: 'MCP_SET_ENABLED', enabled: true });

  await tab.change('agent-enabled-toggle', false);
  expect(tab.sent).toContainEqual({ action: 'MCP_SET_ENABLED', enabled: false });
});

test('серверный режим, тайм и Яндекс шлют свои MCP_*_SET', async () => {
  const tab = openTab();
  await flush();

  // Серверный режим во включён — выключаем без дисклеймера.
  await tab.change('agent-hosted-toggle', false);
  expect(tab.sent).toContainEqual({ action: 'MCP_HOSTED_SET', enabled: false });

  await tab.change('agent-time-toggle', true);
  expect(tab.sent).toContainEqual({ action: 'MCP_TIME_SET', enabled: true });

  await tab.change('agent-contest-toggle', true);
  expect(tab.sent).toContainEqual({ action: 'MCP_YANDEX_SET', enabled: true });
});
