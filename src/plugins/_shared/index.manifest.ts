// Plain JS scripts are referenced as hardcoded paths so they are injected as
// regular global scripts (not ES module bundles), preserving cross-file globals.
import type { PluginManifest } from '../types';
import { isLmsUrl } from '../lms-hosts';

const manifest = {
  id: '_shared',
  matches: (url: string) => isLmsUrl(url),
  cssFiles: ['styles.css'],
  scripts: [
    // browser-polyfill must be first so subsequent scripts can use `browser.*`
    'browser-polyfill.js',
    'plugins/_shared/course_names.js',
    // Области фона (страница, курс, раздел) нужны фону раньше, чем он стартует,
    // и логотипу: по ним он узнаёт, стоит ли где-то своя картинка фона.
    'plugins/_shared/background_scopes.js',
    'plugins/_shared/custom_logo.js',
    'plugins/_shared/header_autoscale.js',
    'plugins/_shared/custom_background.js',
    // Редактору фона — пережатие гифок; файл защищён от повторной загрузки,
    // так что со страницами курсов, где он тоже нужен, не конфликтует.
    'plugins/course-view/gif_reencode.js',
    'plugins/_shared/background_editor.js',
    // Каталог переменных нужен и теме, и редактору — поэтому идёт первым.
    'plugins/_shared/theme_tokens.js',
    'plugins/_shared/custom_theme.js',
    'plugins/_shared/theme_editor_host.js',
    'plugins/_shared/version_check.js',
    'plugins/_shared/reset.js',
    'plugins/_shared/friends_tab.js',
    'plugins/_shared/hide_bonus.js',
    'plugins/_shared/cu-clubs.js',
    'plugins/_shared/plugin_page_loader.js',
    'plugins/_shared/feedback_menu.js',
    'plugins/_shared/snow.js',
    // Плашка примерки темы из мастерской — пока примерка идёт.
    'plugins/_shared/workshop_tryon.js',
  ],
} satisfies PluginManifest;

export default manifest;
