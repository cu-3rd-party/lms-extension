// popup/agent.js — вкладка «Агент»: доступ AI-агентов к LMS через MCP.
//
// Вся работа — в background (src/mcp/mcp-loop.ts), попап только шлёт
// сообщения MCP_* и рисует состояние. Общается через chrome.* с колбэками,
// поэтому не зависит от полифилла и грузится отдельным скриптом до
// popup_loader.js.
'use strict';

(function initAgentTab() {
  const toggle = document.getElementById('agent-enabled-toggle');
  if (!toggle) return;

  const statusEl = document.getElementById('agent-status');
  const readOnlyToggle = document.getElementById('agent-readonly-toggle');
  const readOnlyStatusEl = document.getElementById('agent-readonly-status');
  const hostedToggle = document.getElementById('agent-hosted-toggle');
  const hostedStatusEl = document.getElementById('agent-hosted-status');
  const timeToggle = document.getElementById('agent-time-toggle');
  const timeStatusEl = document.getElementById('agent-time-status');
  const contestToggle = document.getElementById('agent-contest-toggle');
  const contestStatusEl = document.getElementById('agent-contest-status');
  const createBtn = document.getElementById('agent-create-btn');
  const newKeyBlock = document.getElementById('agent-new-key');
  const newKeyValue = document.getElementById('agent-new-key-value');
  const newKeyConfig = document.getElementById('agent-new-key-config');
  const copyConfigBtn = document.getElementById('agent-copy-config-btn');
  const copyKeyBtn = document.getElementById('agent-copy-key-btn');
  const copyStatus = document.getElementById('agent-copy-status');
  const keysList = document.getElementById('agent-keys-list');
  const keysEmpty = document.getElementById('agent-keys-empty');

  // Дисклеймер про честную учёбу можно скрыть крестиком — запоминаем в storage.
  const DISCLAIMER_DISMISSED_KEY = 'agentDisclaimerDismissed';
  const disclaimerEl = document.getElementById('agent-disclaimer');
  const disclaimerClose = document.getElementById('agent-disclaimer-close');
  if (disclaimerEl && disclaimerClose) {
    chrome.storage.local.get([DISCLAIMER_DISMISSED_KEY], (stored) => {
      disclaimerEl.hidden = stored[DISCLAIMER_DISMISSED_KEY] === true;
    });
    disclaimerClose.addEventListener('click', () => {
      disclaimerEl.hidden = true;
      chrome.storage.local.set({ [DISCLAIMER_DISMISSED_KEY]: true });
    });
  }

  // «Расширение на связи»: последний успешный poll был недавно.
  const ONLINE_WINDOW_MS = 2 * 60 * 1000;

  // Firefox в MV3 не выдаёт host permissions автоматически: без них background
  // не может ни прочитать student_id из вкладки LMS, ни ходить на бекенд MCP
  // (в консоли — «Missing host permission for the tab», fetch падает на CORS).
  // Запрашиваем по клику пользователя — жест обязателен для permissions.request.
  const HOST_ORIGINS = [
    'https://my.centraluniversity.ru/*',
    'https://my.cu.ru/*',
    'https://mcp.lmsapi.cu3rd.ru/*',
  ];

  // Для интеграции с таймом нужен доступ ещё и к time.cu.ru (кука MMAUTHTOKEN).
  const TIME_HOST_ORIGINS = ['https://time.cu.ru/*'];
  // Для интеграции с сервисами Яндекса нужен доступ ко всем сервисам, чьи
  // паспортные куки читаем (контест, календарь, почта, паспорт).
  const CONTEST_HOST_ORIGINS = [
    'https://contest.yandex.ru/*',
    'https://calendar.yandex.ru/*',
    'https://mail.yandex.ru/*',
    'https://passport.yandex.ru/*',
  ];

  function ensureOrigins(origins) {
    return new Promise((resolve) => {
      chrome.permissions.contains({ origins }, (has) => {
        if (has) {
          resolve(true);
          return;
        }
        chrome.permissions.request({ origins }, (granted) => {
          resolve(granted === true);
        });
      });
    });
  }

  function ensureHostPermissions() {
    return ensureOrigins(HOST_ORIGINS);
  }

  function send(message) {
    return new Promise((resolve) => {
      chrome.runtime.sendMessage(message, (response) => {
        if (chrome.runtime.lastError) {
          resolve({ success: false, error: chrome.runtime.lastError.message });
        } else {
          resolve(response || { success: false, error: 'нет ответа от background' });
        }
      });
    });
  }

  // Копия buildAgentConfig из src/mcp/mcp-calls.ts: попап — обычный скрипт и
  // импортировать модуль не может. Меняешь там — поменяй и здесь.
  function buildAgentConfig(key) {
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

  function formatDate(value) {
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? date.toLocaleDateString('ru-RU') : '';
  }

  function renderStatus(state) {
    if (!state.enabled) {
      statusEl.textContent = 'Выключено: агенты не могут обратиться к вашей LMS.';
      statusEl.className = 'status-text';
      return;
    }
    const online = state.lastPollOk && Date.now() - state.lastPollOk < ONLINE_WINDOW_MS;
    if (online) {
      statusEl.textContent = 'Включено · расширение на связи.';
      statusEl.className = 'status-text integration-status_ok';
    } else if (state.registered) {
      statusEl.textContent = 'Включено · расширение не на связи (браузер только что проснулся?).';
      statusEl.className = 'status-text';
    } else {
      statusEl.textContent =
        'Включено, но подключиться не вышло' +
        (state.error ? `: ${state.error}` : '') +
        '. Откройте LMS и войдите.';
      statusEl.className = 'status-text integration-status_error';
    }
  }

  function renderReadOnly(readOnly) {
    if (!readOnlyToggle) return;
    if (!readOnly) {
      readOnlyToggle.disabled = true;
      readOnlyStatusEl.textContent =
        'Состояние режима только для чтения неизвестно (бекенд не ответил).';
      readOnlyStatusEl.className = 'status-text';
      return;
    }
    readOnlyToggle.disabled = false;
    readOnlyToggle.checked = readOnly.enabled === true;
    if (readOnly.enabled) {
      readOnlyStatusEl.textContent =
        'Включён: агент видит только читающие инструменты, изменяющие скрыты, а их вызовы сервер отклоняет.';
      readOnlyStatusEl.className = 'status-text integration-status_ok';
    } else {
      readOnlyStatusEl.textContent = 'Выключен: агент может изменять данные от вашего имени.';
      readOnlyStatusEl.className = 'status-text';
    }
  }

  function renderHosted(hosted) {
    if (!hostedToggle) return;
    if (!hosted) {
      hostedToggle.disabled = true;
      hostedStatusEl.textContent = 'Состояние серверного режима неизвестно (бекенд не ответил).';
      hostedStatusEl.className = 'status-text';
      return;
    }
    hostedToggle.disabled = false;
    hostedToggle.checked = hosted.enabled === true;
    if (hosted.enabled) {
      const until = hosted.expires_at ? formatDate(hosted.expires_at) : '';
      hostedStatusEl.textContent =
        'Включён: сессия LMS хранится на сервере, агент работает без браузера' +
        (until ? ` (сессия до ${until})` : '') +
        '.';
      hostedStatusEl.className = 'status-text integration-status_ok';
    } else {
      hostedStatusEl.textContent = 'Выключен: вызовы агента выполняются через открытый браузер.';
      hostedStatusEl.className = 'status-text';
    }
  }

  function renderTime(time) {
    if (!timeToggle) return;
    if (!time) {
      timeToggle.disabled = true;
      timeStatusEl.textContent = 'Состояние интеграции с таймом неизвестно (бекенд не ответил).';
      timeStatusEl.className = 'status-text';
      return;
    }
    timeToggle.disabled = false;
    timeToggle.checked = time.enabled === true;
    if (time.enabled) {
      const until = time.expires_at ? formatDate(time.expires_at) : '';
      timeStatusEl.textContent =
        'Включена: агент видит ваши чаты time.cu.ru и может писать в них от вашего имени' +
        (until ? ` (сессия до ${until})` : '') +
        '.';
      timeStatusEl.className = 'status-text integration-status_ok';
    } else {
      timeStatusEl.textContent = 'Выключена: агент не видит ваши чаты.';
      timeStatusEl.className = 'status-text';
    }
  }

  function renderKeys(keys) {
    keysList.textContent = '';
    keysEmpty.hidden = keys.length > 0;
    for (const key of keys) {
      const item = document.createElement('li');
      item.className = 'agent-keys__item';

      const text = document.createElement('span');
      text.className = 'agent-keys__text';
      const name = document.createElement('span');
      name.className = 'agent-keys__name';
      name.textContent = key.name || 'без имени';
      const meta = document.createElement('span');
      meta.className = 'agent-keys__meta';
      const created = formatDate(key.created_at);
      const used = key.last_used_at
        ? `использовался ${formatDate(key.last_used_at)}`
        : 'ещё не использовался';
      meta.textContent = [created && `создан ${created}`, used].filter(Boolean).join(' · ');
      text.append(name, meta);

      const revoke = document.createElement('button');
      revoke.type = 'button';
      revoke.className = 'agent-keys__revoke';
      revoke.textContent = 'Отозвать';
      revoke.addEventListener('click', async () => {
        if (!confirm(`Отозвать ключ «${key.name}»? Агент с ним перестанет работать.`)) return;
        revoke.disabled = true;
        const result = await send({ action: 'MCP_REVOKE_KEY', id: key.id });
        if (!result.success) {
          revoke.disabled = false;
          alert(`Не удалось отозвать ключ: ${result.error}`);
          return;
        }
        void refresh();
      });

      item.append(text, revoke);
      keysList.appendChild(item);
    }
  }

  function renderContest(state) {
    if (!contestToggle) return;
    if (!state || !state.contest) {
      contestToggle.disabled = true;
      contestStatusEl.textContent =
        'Состояние интеграции с сервисами Яндекса неизвестно (бекенд не ответил).';
      contestStatusEl.className = 'status-text';
      return;
    }
    contestToggle.disabled = false;
    const on = state.contest.enabled === true || (state.ycal && state.ycal.enabled === true);
    contestToggle.checked = on;
    if (on) {
      const until = state.contest.expires_at ? formatDate(state.contest.expires_at) : '';
      contestStatusEl.textContent =
        'Включена: агент видит календарь, почту и контест и может действовать от вашего имени' +
        (until ? ` (сессия до ${until})` : '') +
        '.';
      contestStatusEl.className = 'status-text integration-status_ok';
    } else {
      contestStatusEl.textContent = 'Выключена: агент не видит календарь, почту и контест.';
      contestStatusEl.className = 'status-text';
    }
  }

  async function refresh() {
    const state = await send({ action: 'MCP_GET_STATE' });
    if (!state.success) {
      statusEl.textContent = `Не удалось получить состояние: ${state.error}`;
      statusEl.className = 'status-text integration-status_error';
      return;
    }
    toggle.checked = state.enabled;
    renderStatus(state);
    renderReadOnly(state.readOnly);
    renderHosted(state.hosted);
    renderTime(state.time);
    renderContest(state);
    renderKeys(state.keys || []);
  }

  toggle.addEventListener('change', async () => {
    toggle.disabled = true;
    if (toggle.checked) {
      const granted = await ensureHostPermissions();
      if (!granted) {
        toggle.checked = false;
        toggle.disabled = false;
        statusEl.textContent =
          'Без разрешения на доступ к my.centraluniversity.ru и mcp.lmsapi.cu3rd.ru агент не сможет читать LMS.';
        statusEl.className = 'status-text integration-status_error';
        return;
      }
    }
    const result = await send({ action: 'MCP_SET_ENABLED', enabled: toggle.checked });
    toggle.disabled = false;
    if (!result.success) {
      toggle.checked = !toggle.checked;
      statusEl.textContent = `Не удалось переключить: ${result.error}`;
      statusEl.className = 'status-text integration-status_error';
      return;
    }
    toggle.checked = result.enabled;
    renderStatus(result);
    renderKeys(result.keys || []);
  });

  // Read-only только ограничивает агента и ничего не передаёт на сервер, кроме
  // самого флага, — дисклеймер не нужен.
  if (readOnlyToggle) {
    readOnlyToggle.addEventListener('change', async () => {
      const enabling = readOnlyToggle.checked;
      readOnlyToggle.disabled = true;
      const result = await send({ action: 'MCP_READONLY_SET', enabled: enabling });
      readOnlyToggle.disabled = false;
      if (!result.success) {
        readOnlyToggle.checked = !enabling;
        readOnlyStatusEl.textContent = `Не удалось переключить: ${result.error}`;
        readOnlyStatusEl.className = 'status-text integration-status_error';
        return;
      }
      renderReadOnly(result);
      void refresh();
    });
  }

  // Дисклеймер серверного режима показывается один раз — при первом включении;
  // согласие запоминается в storage. Сессия LMS уезжает на сервер и действует
  // без браузера.
  const HOSTED_ACCEPTED_KEY = 'agentHostedDisclaimerAccepted';
  const HOSTED_DISCLAIMER =
    'Серверный режим: ваша сессия LMS (сессионная кука bff.cookie) будет храниться на сервере ' +
    'mcp.lmsapi.cu3rd.ru, и сервер сможет читать и изменять данные LMS от вашего имени даже ' +
    'при закрытом браузере — до тех пор, пока вы не выключите режим.\n\n' +
    'Мы не храним пароль и не видим его, но владение кукой равнозначно владению сессией. ' +
    'Включая режим, вы принимаете это на себя: всё, что агент сделает от вашего имени, — ваша ' +
    'личная ответственность, включая неакадемическое использование, которое мы не поддерживаем.\n\n' +
    'Включить серверный режим?';

  const hostedDisclaimerAccepted = () =>
    new Promise((resolve) => {
      chrome.storage.local.get([HOSTED_ACCEPTED_KEY], (stored) => {
        resolve(stored[HOSTED_ACCEPTED_KEY] === true);
      });
    });

  if (hostedToggle) {
    hostedToggle.addEventListener('change', async () => {
      const enabling = hostedToggle.checked;
      if (enabling && !(await hostedDisclaimerAccepted())) {
        if (!confirm(HOSTED_DISCLAIMER)) {
          hostedToggle.checked = false;
          return;
        }
        chrome.storage.local.set({ [HOSTED_ACCEPTED_KEY]: true });
      }
      hostedToggle.disabled = true;
      const result = await send({ action: 'MCP_HOSTED_SET', enabled: enabling });
      hostedToggle.disabled = false;
      if (!result.success) {
        hostedToggle.checked = !enabling;
        hostedStatusEl.textContent = `Не удалось переключить: ${result.error}`;
        hostedStatusEl.className = 'status-text integration-status_error';
        return;
      }
      renderHosted(result);
      void refresh();
    });
  }

  // Дисклеймер интеграции с таймом — тоже один раз: токен сессии time.cu.ru
  // уезжает на сервер и действует без браузера.
  const TIME_ACCEPTED_KEY = 'agentTimeDisclaimerAccepted';
  const TIME_DISCLAIMER =
    'Интеграция с таймом: ваша сессия time.cu.ru (токен MMAUTHTOKEN) будет храниться на сервере ' +
    'mcp.lmsapi.cu3rd.ru, и сервер сможет читать ваши чаты и писать в них от вашего имени даже ' +
    'при закрытом браузере — до тех пор, пока вы не выключите интеграцию.\n\n' +
    'Мы не храним пароль и не видим его, но владение токеном равнозначно владению сессией. ' +
    'Включая интеграцию, вы принимаете это на себя: всё, что агент сделает от вашего имени, — ваша ' +
    'личная ответственность.\n\n' +
    'Включить интеграцию с time.cu.ru?';

  const timeDisclaimerAccepted = () =>
    new Promise((resolve) => {
      chrome.storage.local.get([TIME_ACCEPTED_KEY], (stored) => {
        resolve(stored[TIME_ACCEPTED_KEY] === true);
      });
    });

  if (timeToggle) {
    timeToggle.addEventListener('change', async () => {
      const enabling = timeToggle.checked;
      if (enabling) {
        if (!(await timeDisclaimerAccepted())) {
          if (!confirm(TIME_DISCLAIMER)) {
            timeToggle.checked = false;
            return;
          }
          chrome.storage.local.set({ [TIME_ACCEPTED_KEY]: true });
        }
        const granted = await ensureOrigins(TIME_HOST_ORIGINS);
        if (!granted) {
          timeToggle.checked = false;
          timeStatusEl.textContent =
            'Без разрешения на доступ к time.cu.ru расширение не сможет прочитать сессионную куку тайма.';
          timeStatusEl.className = 'status-text integration-status_error';
          return;
        }
      }
      timeToggle.disabled = true;
      const result = await send({ action: 'MCP_TIME_SET', enabled: enabling });
      timeToggle.disabled = false;
      if (!result.success) {
        timeToggle.checked = !enabling;
        timeStatusEl.textContent = `Не удалось переключить: ${result.error}`;
        timeStatusEl.className = 'status-text integration-status_error';
        return;
      }
      renderTime(result);
      void refresh();
    });
  }

  // Дисклеймер контеста — один раз: паспортные куки Яндекса уезжают на сервер.
  const CONTEST_ACCEPTED_KEY = 'agentContestDisclaimerAccepted';
  const CONTEST_DISCLAIMER =
    'Интеграция с сервисами Яндекса (календарь, почта, контест): ваша паспортная сессия Яндекса (куки .yandex.ru, ' +
    'включая Session_id) будет храниться на сервере mcp.lmsapi.cu3rd.ru, и сервер сможет смотреть ' +
    'ваши посылки и отправлять решения от вашего имени даже при закрытом браузере — до тех пор, ' +
    'пока вы не выключите интеграцию.\n\n' +
    'Мы не храним пароль и не видим его, но владение куками равнозначно владению аккаунтом Яндекса. ' +
    'Включая интеграцию, вы принимаете это на себя: всё, что агент сделает от вашего имени, — ваша ' +
    'личная ответственность.\n\n' +
    'Включить интеграцию с сервисами Яндекса?';

  const contestDisclaimerAccepted = () =>
    new Promise((resolve) => {
      chrome.storage.local.get([CONTEST_ACCEPTED_KEY], (stored) => {
        resolve(stored[CONTEST_ACCEPTED_KEY] === true);
      });
    });

  if (contestToggle) {
    contestToggle.addEventListener('change', async () => {
      const enabling = contestToggle.checked;
      if (enabling) {
        if (!(await contestDisclaimerAccepted())) {
          if (!confirm(CONTEST_DISCLAIMER)) {
            contestToggle.checked = false;
            return;
          }
          chrome.storage.local.set({ [CONTEST_ACCEPTED_KEY]: true });
        }
        const granted = await ensureOrigins(CONTEST_HOST_ORIGINS);
        if (!granted) {
          contestToggle.checked = false;
          contestStatusEl.textContent =
            'Без разрешения на доступ к сервисам Яндекса расширение не сможет прочитать сессию.';
          contestStatusEl.className = 'status-text integration-status_error';
          return;
        }
      }
      contestToggle.disabled = true;
      const result = await send({ action: 'MCP_YANDEX_SET', enabled: enabling });
      contestToggle.disabled = false;
      if (!result.success) {
        contestToggle.checked = !enabling;
        contestStatusEl.textContent = `Не удалось переключить: ${result.error}`;
        contestStatusEl.className = 'status-text integration-status_error';
        return;
      }
      renderContest(result);
      if (result.error) {
        contestStatusEl.textContent = `Частично: ${result.error}`;
        contestStatusEl.className = 'status-text integration-status_error';
      }
      void refresh();
    });
  }

  createBtn.addEventListener('click', async () => {
    const name = prompt('Имя ключа — чтобы потом понять, какой агент им пользуется:', 'Claude');
    if (name === null) return;
    createBtn.disabled = true;
    const result = await send({ action: 'MCP_CREATE_KEY', name: name.trim() || 'Claude' });
    createBtn.disabled = false;
    if (!result.success || !result.key) {
      alert(`Не удалось создать ключ: ${result.error || 'нет ответа'}`);
      return;
    }
    // Ключ показывается один раз — сразу с готовым конфигом.
    newKeyValue.textContent = result.key;
    newKeyConfig.textContent = buildAgentConfig(result.key);
    newKeyBlock.hidden = false;
    copyStatus.textContent = '';
    void refresh();
  });

  async function copy(text, what) {
    try {
      await navigator.clipboard.writeText(text);
      copyStatus.textContent = `${what} скопирован.`;
    } catch (_error) {
      copyStatus.textContent = 'Не удалось скопировать — выделите текст вручную.';
    }
  }
  copyConfigBtn.addEventListener('click', () => copy(newKeyConfig.textContent, 'Конфиг'));
  copyKeyBtn.addEventListener('click', () => copy(newKeyValue.textContent, 'Ключ'));

  void refresh();
  // Пока вкладка открыта, состояние «на связи» обновляется само.
  setInterval(() => {
    if (!document.querySelector('.tab-panel[data-tab="agent"]')?.hidden) void refresh();
  }, 30000);
})();
