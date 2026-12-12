# Contributing

Спасибо, что хочешь помочь! Это руководство поможет разобраться с устройством проекта и добавить что-то своё.

## Требования

- [Bun](https://bun.sh/) ≥ 1.0
- Node.js ≥ 18 (для совместимости типов)
- Chrome или Firefox для ручного тестирования

## Быстрый старт

```bash
git clone https://git.cu3rd.ru/cu3rd/lms-extension.git
cd lms-extension
bun install
```

### Сборка и разработка

| Команда                   | Описание                                           |
| ------------------------- | -------------------------------------------------- |
| `bun run build:chrome`    | Собрать для Chrome → `dist/chrome/`                |
| `bun run build:firefox`   | Собрать для Firefox → `dist/firefox/`              |
| `bun run dev:chrome`      | Режим watch для Chrome (пересборка при изменениях) |
| `bun run dev:firefox`     | Режим watch для Firefox                            |
| `bun run lint`            | Проверить код ESLint'ом                            |
| `bun run lint:fix`        | Автоисправление ESLint                             |
| `bun run format`          | Форматирование через Prettier                      |
| `bun run release:chrome`  | Собрать и упаковать `.zip` для Chrome Web Store    |
| `bun run release:firefox` | Собрать и упаковать `.xpi` для Firefox Add-ons     |

Релизы собирает Forgejo Actions в [git.cu3rd.ru/cu3rd/lms-extension](https://git.cu3rd.ru/cu3rd/lms-extension) (основной репозиторий; GitHub — зеркало). Релиз — это пуш тега `vX.Y.Z` в Forgejo; создавать и удалять теги может только команда `lms-extension-devs`:

```sh
git tag v2.8.5 && git push origin v2.8.5
```

Workflow **Release** (`.forgejo/workflows/release.yml`) создаёт по тегу релиз в Forgejo (тег вида `vX.Y.Z-beta.1` — prerelease) и запускает джобы:

- **Publish Chrome** прикрепляет `lms-extension-chrome.zip` к релизу и отправляет его в Chrome Web Store.
- **Publish Firefox** прикрепляет неподписанный `lms-extension-firefox.xpi` и отправляет версию в AMO через `web-ext sign --approval-timeout 0`. Ревью он не ждёт: оно идёт дольше, чем живёт раннер. Подписанный XPI после одобрения скачивается из кабинета AMO.
- **Publish Safari** (только стабильные теги) ждёт сборку Safari на GitHub и копирует `lms-extension-safari.dmg` и `appcast.xml` в релиз Forgejo. macOS-раннера в Forgejo нет, поэтому DMG собирает `.github/workflows/build-safari.yml` на GitHub: зеркало получает тот же тег, и workflow сам выкладывает DMG и appcast в GitHub Release — на него смотрит Sparkle у установленных приложений. Подробности — в [fastlane/README.md](fastlane/README.md#ci).

Версия расширения берётся из тега. Ручной запуск **Release** с полем `tag` существующего тега перевыпускает его: пересобирает Chrome и Firefox и заново копирует Safari-файлы из GitHub Release.

### Загрузить расширение в браузер

**Chrome:**

1. `bun run build:chrome`
2. Открой `chrome://extensions`
3. Включи «Режим разработчика» (правый верхний угол)
4. «Загрузить распакованное» → выбери папку `dist/chrome/`

**Firefox:**

1. `bun run build:firefox`
2. Открой `about:debugging#/runtime/this-firefox`
3. «Load Temporary Add-on...» → выбери любой файл внутри `dist/firefox/`

## Структура проекта

```
src/
├── background.ts          # Service worker: роутер навигации, авто-инжекция плагинов
├── grades-export.ts       # Сбор оценок для Excel: выполняется во вкладке LMS, без замыканий
├── mcp/                   # MCP: расширение исполняет LMS-запросы от AI-агентов студента
│   ├── mcp-calls.ts       # чистая логика: валидация вызова, URL, конфиг агента, backoff
│   ├── mcp-api.ts         # клиент бекенда mcp.lmsapi.cu3rd.ru (device key, ключи, long-poll)
│   └── mcp-loop.ts        # цикл исполнения в background + alarm-keepalive (флаг mcpEnabled)
├── popup/                 # UI попапа расширения: вкладки слева, настройки справа
│   ├── popup.html         # разметка вкладок (.tab-panel) и стили
│   ├── popup.js           # логика настроек; кнопки вкладок строит из .tab-panel
│   ├── popup_frame.js     # помечает меню в iframe панели на странице (html.in-frame)
│   ├── popup_loader.js    # грузит полифилл, затем popup.js и agent.js
│   ├── agent.js           # вкладка «Агент»: ключи MCP, доступ агентов и режим только для чтения
│   └── popup_dark.css
├── manifests/             # Манифесты расширения
│   ├── manifest.json      # Chrome MV3
│   └── manifest_firefox.json  # Firefox MV3
├── icons/                 # Иконки расширения (SVG, PNG)
├── preload.css            # CSS, вставляемый до загрузки страницы (content_scripts)
├── plugins/               # Все плагины — см. plugins/README.md
│   ├── _shared/           # Базовые утилиты, загружаются на каждой странице
│   └── ...
└── utils/
    └── dom.js             # Общие DOM-утилиты (insertCss, waitForElement)

scripts/
└── pack.js                # Скрипт упаковки для релиза

vite.config.js             # Конфиг сборки (Vite + crxjs)
eslint.config.js           # ESLint flat config
```

## Как добавить новый плагин

Подробная инструкция — в [`src/plugins/README.md`](src/plugins/README.md).

Хочешь сгенерировать плагин с помощью ИИ? Используй готовый промпт из [`src/plugins/AI-GUIDE.md`](src/plugins/AI-GUIDE.md) — скопируй его в ChatGPT/Claude и допиши что нужно реализовать.

Кратко:

1. Создай папку `src/plugins/my-plugin/`
2. Добавь `index.manifest.ts` с `id`, `matches`, `scripts`/`cssFiles`
3. Положи туда JS/CSS файлы плагина
4. Зарегистрируй новые файлы в `src/manifests/manifest.json` → `web_accessible_resources`
5. Собери и проверь в браузере

## Код-стиль

Проект использует ESLint + Prettier. Pre-commit хук автоматически проверяет и форматирует staged-файлы через lint-staged.

Коммиты должны следовать формату [Conventional Commits](https://www.conventionalcommits.org/), например:
`feat: add dark theme`, `fix(popup): correct alignment`, `chore: update deps`. Commit-msg хук проверяет это автоматически.

- JS-файлы в `src/` для браузерного окружения, глобалы `webextensions` доступны
- Файлы в `scripts/` и `vite.config.js` для Node.js окружения
- Постепенный переход на TypeScript: новый код в `.ts`, старые скрипты остаются в `.js`

## Типичные ошибки

**Функция из одного скрипта не видна в другом** — убедись, что оба скрипта подключаются как обычные пути (не через `?script`). В `vite.config.js` должен быть `treeshake: false`.

**Плагин не срабатывает** — проверь, что `matches(url)` возвращает `true` для нужного URL, и что файлы из `scripts` указаны в `web_accessible_resources` манифеста.
