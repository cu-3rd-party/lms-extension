// popup_loader.js
// Loads browser-polyfill first (absolute extension URL), then popup.js.
// External module script — complies with MV3 CSP (no inline scripts allowed).
// chrome is available as a global in extension page contexts even for module scripts.
import * as XLSX from 'xlsx-js-style';

export {};

window.XLSX = XLSX;

const polyfill = document.createElement('script');
polyfill.src = chrome.runtime.getURL('browser-polyfill.js');
polyfill.onload = () => {
  const main = document.createElement('script');
  main.src = chrome.runtime.getURL('popup/popup.js');
  document.body.appendChild(main);
  // Вкладка «Агент» — отдельным скриптом: она работает на chrome.* с
  // колбэками и от popup.js не зависит.
  const agent = document.createElement('script');
  agent.src = chrome.runtime.getURL('popup/agent.js');
  document.body.appendChild(agent);
};
document.body.appendChild(polyfill);
