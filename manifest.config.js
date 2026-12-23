import { defineManifest } from '@crxjs/vite-plugin';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const pkg = require('./package.json');

const BROWSER = process.env.BROWSER ?? 'chrome';

export default defineManifest({
  manifest_version: 3,
  name: 'CU LMS Enhancer',
  version: pkg.version,
  description:
    'Неофициальная доработка CU LMS, возвращает утерянные функции, добавляет темную тему, отображение весов заданий',
  // unlimitedStorage: без него storage.local — это 10 МБ на всё расширение,
  // а анимированная обложка занимает до мегабайта на курс.
  permissions: [
    'storage',
    'unlimitedStorage',
    'scripting',
    'webNavigation',
    'cookies',
    'activeTab',
    'downloads',
    // Офлайн-копия LMS докачивается по таймеру (src/offline/offline-sync.ts).
    'alarms',
  ],
  host_permissions: [
    // Два домена LMS — полноценные зеркала одного приложения.
    // Список продублирован в src/plugins/lms-hosts.ts, правь оба места.
    'https://my.centraluniversity.ru/*',
    'https://my.cu.ru/*',
    'https://id.centraluniversity.ru/*',
    'https://id.cu.ru/*',
    'https://gist.github.com/*',
    'https://mail.yandex.ru/*',
    'https://calendar.yandex.ru/*',
    'https://passport.yandex.ru/*',
    'https://akhcheck.ru/*',
    'https://contest.yandex.ru/*',
    'https://back.akhcheck.ru/*',
    'https://storage.yandexcloud.net/*',
    // https://github.com/cu-3rd-party/lms-future-exams-backend
    'https://lms.exams.cu3rd.ru/*',
    // https://github.com/cu-3rd-party/lms-swap-backend
    'https://lms.swap.cu3rd.ru/*',
    // https://github.com/cu-3rd-party/lms-workshop
    'https://lms.workshop.cu3rd.ru/*',
    // Бекенд MCP: релеит вызовы AI-агентов студента в расширение (src/mcp/).
    'https://mcp.lmsapi.cu3rd.ru/*',
    // Мессенджер (форк Mattermost): расширение читает сессионную куку
    // MMAUTHTOKEN для интеграции агента с чатами (src/mcp/mcp-time.ts).
    'https://time.cu.ru/*',
    // Видеозаписи пар лежат в Контур.Толк (course-view/course_videos.js).
    'https://centraluniversity.ktalk.ru/*',
  ],
  background:
    BROWSER === 'firefox'
      ? { scripts: ['browser-polyfill.js', 'background.ts'] }
      : { service_worker: 'background.ts' },
  action: {
    default_popup: 'popup/popup.html',
  },
  content_scripts: [
    {
      matches: ['https://my.centraluniversity.ru/*', 'https://my.cu.ru/*'],
      js: ['plugins/_shared/akh_bridge.js'],
      run_at: 'document_start',
    },
    {
      // Дэшборд на «Мои курсы» появляется вместе со списком: шлюз прячет
      // список до данных и заранее качает их. future_exams_api.js — раньше
      // шлюза: тот просит у него расписание. См. exams_dashboard_gate.js.
      matches: ['https://my.centraluniversity.ru/*', 'https://my.cu.ru/*'],
      js: [
        'plugins/course-view/future_exams_api.js',
        'plugins/course-view/exams_dashboard_gate.js',
      ],
      run_at: 'document_start',
    },
    {
      // Выбор пар на «Мои пары» при закрытой записи — только просмотр групп
      // и трансляций. Состояние записи LMS спрашивает один раз при старте,
      // поэтому подмена встаёт раньше Angular: главный мир страницы и
      // document_start — синхронно, до любого скрипта LMS. Где `world` не
      // поддержан, скрипт выполнится в изолированном мире и ничего не тронет.
      // См. timetable/slot_view_main.js.
      matches: ['https://my.centraluniversity.ru/*', 'https://my.cu.ru/*'],
      js: ['plugins/timetable/slot_view_main.js'],
      run_at: 'document_start',
      world: 'MAIN',
    },
    {
      // Баллы на карточках «Мои курсы» должны появляться вместе с карточками, а не после
      // них: плагины внедряются по onCompleted (страница уже нарисована), поэтому этот
      // скрипт стартует раньше Angular и ставит бейдж в наблюдателе. См.
      // course-view/course_card_score.js. Без включённого тумблера в попапе ничего не делает.
      matches: ['https://my.centraluniversity.ru/*', 'https://my.cu.ru/*'],
      js: ['plugins/_shared/possible_score.js', 'plugins/course-view/course_card_score.js'],
      run_at: 'document_start',
    },
    {
      // Safari does not reliably expose SPA history changes through
      // webNavigation. The script is a no-op in Chrome and Firefox.
      matches: ['https://my.centraluniversity.ru/*', 'https://my.cu.ru/*'],
      js: ['plugins/_shared/safari_navigation.js'],
      run_at: 'document_start',
    },
    {
      matches: ['https://akhcheck.ru/*'],
      js: ['plugins/_shared/token_grabber.js'],
      run_at: 'document_idle',
    },
    {
      matches: [
        'https://my.centraluniversity.ru/*',
        'https://my.cu.ru/*',
        'https://id.centraluniversity.ru/*',
        'https://id.cu.ru/*',
        'https://gist.github.com/*',
      ],
      js: ['plugins/_shared/debug_utils.js'],
      run_at: 'document_start',
    },
    {
      matches: ['https://id.centraluniversity.ru/*', 'https://id.cu.ru/*'],
      js: ['plugins/login/fix_email_autocomplete.js'],
      run_at: 'document_idle',
    },
  ],
  web_accessible_resources: [
    {
      resources: [
        'browser-polyfill.js',
        'icons/*.svg',
        'icons/*.png',
        'popup/popup.html',
        'popup/popup.js',
        'popup/agent.js',
        'popup/popup_frame.js',
        'gist_dark.css',
        'popup/popup_dark.css',
        'styles.css',
        'plugins/_shared/course_names.js',
        'plugins/_shared/custom_logo.js',
        'plugins/_shared/header_autoscale.js',
        'plugins/_shared/background_scopes.js',
        'plugins/_shared/custom_background.js',
        'plugins/_shared/background_editor.js',
        'plugins/_shared/settings_registry.js',
        'plugins/_shared/theme_tokens.js',
        'plugins/_shared/custom_theme.js',
        'plugins/_shared/theme_editor_host.js',
        'plugins/theme-editor/theme-editor.html',
        'plugins/theme-editor/theme_editor.js',
        'plugins/workshop/workshop.html',
        'plugins/workshop/workshop.css',
        'plugins/workshop/workshop_api.js',
        'plugins/workshop/workshop.js',
        'plugins/_shared/workshop_tryon.js',
        'plugins/_shared/version_check.js',
        'plugins/_shared/reset.js',
        'plugins/_shared/friends_tab.js',
        'plugins/_shared/plugin_page_loader.js',
        'plugins/_shared/feedback_menu.js',
        'plugins/_shared/snow.js',
        'plugins/_shared/cu-clubs.js',
        'plugins/_shared/hide_bonus.js',
        'plugins/emoji-swap/emoji_swap.js',
        'plugins/courses/tasks_fix.js',
        'plugins/courses/apricot_tasks_fix.js',
        'plugins/courses/contest_tasks_fix.js',
        'plugins/course-view/gif_reencode.js',
        'plugins/course-view/course_cards.js',
        'plugins/course-view/course_cards.css',
        'plugins/course-view/courses_fix.js',
        'plugins/course-view/course_overview_task_status.js',
        'plugins/course-view/course_overview_autoscroll.js',
        'plugins/course-view/course_friends_list.js',
        'plugins/course-view/future_exams_api.js',
        'plugins/course-view/future_exams_view.js',
        'plugins/course-view/exams_dashboard.js',
        'plugins/course-view/exams_dashboard.css',
        'plugins/course-view/course_exporter.js',
        'plugins/course-view/course_videos.js',
        'plugins/_shared/lms_materials_api.js',
        'plugins/_shared/apricot_api.js',
        'plugins/longreads/homework_weight_fix.js',
        'plugins/longreads/pdf_dark_theme.js',
        'plugins/longreads/pdf_viewer.html',
        'plugins/longreads/pdf_viewer.js',
        'plugins/longreads/instant_doc_view_fix.js',
        'plugins/longreads/file_download.js',
        'plugins/longreads/task_status_adaptation.js',
        'plugins/longreads/rename_hw.js',
        'plugins/statements/advanced_statements.js',
        'plugins/statements/gradebook.js',
        'plugins/statements/gradebook.css',
        'plugins/timetable/timetable_status.js',
        'plugins/timetable/timetable_join.js',
        'plugins/timetable/timetable_join.css',
        'plugins/timetable/swap_api.js',
        'plugins/timetable/swap_order_button.js',
        'plugins/timetable/swap_menu.js',
        'plugins/timetable/swap.css',
        'plugins/attendance/attendance_api.js',
        'plugins/course-view/course_attendance_bar.js',
        'plugins/course-view/course_attendance_bar.css',
        'plugins/course-view/course_possible_score.js',
        'plugins/course-view/course_card_score.js',
        'plugins/_shared/possible_score.js',
        'plugins/course-view/course_possible_score.css',
        'plugins/attendance/attendance_summary.js',
        'plugins/attendance/attendance_course.js',
        'plugins/attendance/attendance.css',
        'plugins/_shared/fflate.umd.min.js',
        'plugins/_shared/save_file.html',
        'plugins/_shared/save_file.js',
        // Страница offline LMS (src/offline/README.md).
        'offline/offline.html',
        'offline/offline.css',
        'offline/offline_store.js',
        'offline/offline_viewer.js',
        'offline/offline_export.js',
        'offline/fonts/inter-cyrillic.woff2',
        'offline/fonts/inter-latin.woff2',
        'offline/fonts/OFL.txt',
        'plugins/_shared/pdf-lib.min.js',
      ],
      matches: ['https://my.centraluniversity.ru/*', 'https://my.cu.ru/*'],
    },
  ],
  icons: {
    128: 'icons/icon128.png',
  },
  // Firefox в MV3 не выдаёт host permissions автоматически, поэтому расширение
  // запрашивает самое нужное для агента (LMS + бекенд MCP) по клику в попапе.
  // В Chrome эти хосты уже в host_permissions, и Chrome считает такие optional-записи
  // избыточными, поэтому optional_host_permissions нужен только Firefox.
  ...(BROWSER === 'firefox' && {
    optional_host_permissions: [
      'https://my.centraluniversity.ru/*',
      'https://my.cu.ru/*',
      'https://mcp.lmsapi.cu3rd.ru/*',
      'https://time.cu.ru/*',
      'https://contest.yandex.ru/*',
    ],
    browser_specific_settings: {
      gecko: {
        id: 'cu-lms-enhancer@centraluniversity.ru',
        // Анонимная статистика (src/metrics.ts). technicalAndInteraction
        // бывает только необязательным: Firefox спрашивает его галочкой при
        // установке, а снять можно в about:addons.
        data_collection_permissions: {
          required: ['none'],
          optional: ['technicalAndInteraction'],
        },
      },
    },
  }),
});
