// header_autoscale.js — отключает автомасштабирование интерфейса LMS.
//
// LMS подгоняет интерфейс под ширину окна, и делает это двумя способами:
//   • на /learn/* — выставляет инлайновый `zoom` на `cu-header`: шапка,
//     логотип и пункты меню раздуваются на широком экране и сжимаются на
//     узком (1280 px → 0.888889);
//   • на /profile/* и других страницах нового дизайна — ставит на `<html>`
//     `--scale-factor` и `font-size: 88%`, из-за чего через rem съезжает весь
//     интерфейс, а не только шапка.
//
// Отключаем двумя слоями: CSS-правилом с `!important` (авторское правило
// сильнее инлайнового стиля без `!important` — шапка не успевает мигнуть,
// пока JS не убрал стиль) и снятием самого инлайнового значения (на случай
// браузера, который проигнорирует переопределение `zoom`). Мутации `style`
// ловим наблюдателем: LMS пересчитывает масштаб на ресайзе и снова пишет
// инлайн, поэтому просто снять атрибут один раз мало. Раскладка не ломается:
// шапка лежит в потоке, и `.content-wrapper` сам сдвигается под её высоту.
//
// Тумблер в попапе: «Оформление» → «Отключить автомасштаб шапки»
// (`disableHeaderAutoScale`), по умолчанию включён — возвращаем поведение LMS
// до появления автоскейла. Настройка живая: переключение применяется сразу,
// без перезагрузки страницы; при выключении шлём `resize`, чтобы LMS заново
// посчитала и вернула свой масштаб.

if (typeof browser === 'undefined') {
  var browser = chrome;
}

if (typeof window.__culmsHeaderAutoscaleInitialized === 'undefined') {
  window.__culmsHeaderAutoscaleInitialized = true;

  ('use strict');

  const SETTING_KEY = 'disableHeaderAutoScale';
  const STYLE_ID = 'culms-header-autoscale-off';

  // `font-size: 100%` возвращает размер шрифта браузера, а не жёсткие 16 px:
  // у кого в настройках браузера шрифт крупнее, тот его не потеряет.
  const CSS = `
cu-header { zoom: 1 !important; }
html[style*="--scale-factor"] { font-size: 100% !important; }
`;

  let isActive = false;
  let htmlObserver = null;
  let headerObserver = null;
  let attachObserver = null;

  /** Снимает инлайновый масштаб, который пишет LMS. */
  function stripInlineScale() {
    const header = document.querySelector('cu-header');
    if (header && header.style.getPropertyValue('zoom')) header.style.removeProperty('zoom');
    const root = document.documentElement;
    if (root && root.style.getPropertyValue('font-size')) root.style.removeProperty('font-size');
  }

  function bindObservers() {
    const root = document.documentElement;
    if (root && !htmlObserver) {
      htmlObserver = new MutationObserver(stripInlineScale);
      htmlObserver.observe(root, { attributes: true, attributeFilter: ['style'] });
    }

    const header = document.querySelector('cu-header');
    if (header) {
      if (!headerObserver) {
        headerObserver = new MutationObserver(stripInlineScale);
        headerObserver.observe(header, { attributes: true, attributeFilter: ['style'] });
      }
      return;
    }

    // Шапки ещё нет (SPA могла отрисовать позже) — ждём её появления.
    if (!attachObserver) {
      attachObserver = new MutationObserver(() => {
        if (!document.querySelector('cu-header')) return;
        attachObserver.disconnect();
        attachObserver = null;
        stripInlineScale();
        bindObservers();
      });
      attachObserver.observe(document.body || root, { childList: true, subtree: true });
    }
  }

  function unbindObservers() {
    htmlObserver?.disconnect();
    headerObserver?.disconnect();
    attachObserver?.disconnect();
    htmlObserver = null;
    headerObserver = null;
    attachObserver = null;
  }

  function apply(disabled) {
    const existing = document.getElementById(STYLE_ID);
    if (disabled) {
      if (!existing) {
        const style = document.createElement('style');
        style.id = STYLE_ID;
        style.textContent = CSS;
        (document.head || document.documentElement).appendChild(style);
      }
      stripInlineScale();
      bindObservers();
    } else {
      existing?.remove();
      unbindObservers();
      if (isActive) {
        // Наш стиль снят — пусть LMS пересчитает и вернёт свой zoom.
        try {
          window.dispatchEvent(new Event('resize'));
        } catch (_error) {
          // Старый браузер без конструктора Event — масштаб вернётся на ресайзе.
        }
      }
    }
    isActive = disabled;
  }

  browser.storage.onChanged.addListener((changes) => {
    if (changes[SETTING_KEY]) apply(changes[SETTING_KEY].newValue !== false);
  });

  browser.storage.sync
    .get(SETTING_KEY)
    .then((data) => apply(data[SETTING_KEY] !== false))
    .catch((err) => {
      console.error('[header_autoscale] Failed to read settings:', err);
    });
}
