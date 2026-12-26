// advanced_statements.js (Версия 61 — новая таблица LMS + расчёт с блокерами)

(async function () {
  'use strict';

  // --- ЗАЩИТА ОТ ДУБЛИРОВАНИЯ ---
  if (window.isAdvancedStatementsRunning) return;
  window.isAdvancedStatementsRunning = true;

  // --- КОНФИГУРАЦИЯ ---
  const TARGET_PATH_REGEX = /^\/learn\/reports\/student-performance\/.*\d+\/activity$/;
  const API_URL_TEMPLATE = '/api/micro-lms/courses/{courseId}/student-performance';
  const ACTIVITIES_PERFORMANCE_URL = '/api/micro-lms/courses/{courseId}/activities-performance';
  // Минимальный балл, с которым засчитываем сдачу несданного блокера
  // в прогнозе «если сдать все блокеры на минимум».
  const BLOCKER_MIN_SCORE = 3.5;

  // --- СЕЛЕКТОРЫ ---
  // LMS отдаёт ведомость активности двумя компонентами: старым
  // `cu-student-activity-performance-table` и новым
  // `cu-student-activity-performance-table-legacy` (именно он сейчас на
  // странице). Без второго селектора строка «Накоплено на данный момент»
  // просто не появлялась.
  const TABLE_WRAPPER_SELECTOR =
    'cu-student-activity-performance-table, cu-student-activity-performance-table-legacy';
  const ORIGINAL_TABLE_SELECTOR = 'table.cu-table';
  const ROW_ID = 'adv-accumulated-row';

  let retryTimer = null;

  // --- ГЛАВНАЯ ФУНКЦИЯ ---
  async function tryRenderModule() {
    if (!TARGET_PATH_REGEX.test(window.location.pathname)) {
      resetState();
      return;
    }

    const rowEl = document.getElementById(ROW_ID);
    if (rowEl) {
      if (!document.body.contains(rowEl)) {
        resetState();
      } else {
        return;
      }
    }

    const tableWrapper = document.querySelector(TABLE_WRAPPER_SELECTOR);
    const originalTable = tableWrapper ? tableWrapper.querySelector(ORIGINAL_TABLE_SELECTOR) : null;

    if (!tableWrapper || !originalTable) {
      clearTimeout(retryTimer);
      retryTimer = setTimeout(tryRenderModule, 500);
      return;
    }

    console.log('[Adv. Statements] Таблица найдена. Читаем данные API...');
    try {
      const { endOfCourseCalcEnabled } = await browser.storage.sync.get('endOfCourseCalcEnabled');
      const calculationMode = endOfCourseCalcEnabled ? 'endOfCourse' : 'current';

      const courseId = getCourseId();
      const [tasks, activitiesPerformance] = await Promise.all([
        fetchPerformanceData(courseId),
        fetchActivitiesPerformance(courseId),
      ]);

      if (tasks.length === 0) return;

      const calculatedData = calculateScoresFromAPI(tasks, calculationMode, activitiesPerformance);
      renderAccumulatedMetric(calculatedData, originalTable);
    } catch (error) {
      console.error('[Adv. Statements] Ошибка:', error);
      clearTimeout(retryTimer);
      retryTimer = setTimeout(tryRenderModule, 1000);
    }
  }

  // --- РАСЧЕТ БАЛЛОВ НАПРЯМУЮ ИЗ API ---
  function calculateScoresFromAPI(tasks, mode, activitiesPerformance) {
    const activities = new Map();

    // Группируем таски по ID активности
    tasks.forEach((task) => {
      if (!task.activity) return;
      const actId = task.activity.id;

      if (!activities.has(actId)) {
        activities.set(actId, {
          name: task.activity.name,
          weight: task.activity.weight || 0,
          maxCount: task.activity.maxExercisesCount || 0,
          scores: [],
          sum: 0,
          maxPossibleSum: 0, // Для расчета максимума из того, что уже сдано
        });
      }

      // Если за таск стоит оценка (даже 0)
      if (task.score !== null) {
        const activity = activities.get(actId);
        activity.scores.push(task.score);
        activity.sum += task.score;
        activity.maxPossibleSum += task.maxScore || 10;
      }
    });

    let totalWeightedScore = 0;
    let totalMaxScoreSoFar = 0;

    for (const data of activities.values()) {
      const actualCount = data.scores.length;
      let divisor;

      // Режим "За весь курс" (endOfCourse)
      if (mode === 'endOfCourse' && data.maxCount > 0) {
        divisor = data.maxCount;
        // Максимум на данный момент: если бы за все сданные таски мы получили максимум
        totalMaxScoreSoFar += (data.maxPossibleSum / divisor) * data.weight;
      }
      // Режим "Только по сданным" (current)
      else {
        divisor = actualCount;
        if (actualCount > 0) {
          totalMaxScoreSoFar += (data.maxPossibleSum / divisor) * data.weight;
        }
      }

      const avg = divisor > 0 ? data.sum / divisor : 0;
      const weightedScore = avg * data.weight;

      totalWeightedScore += weightedScore;
    }

    const projection = calculateBlockersProjection(
      tasks,
      activitiesPerformance,
      totalWeightedScore
    );

    return {
      totalWeightedScore: totalWeightedScore.toFixed(2),
      totalMaxScoreSoFar: totalMaxScoreSoFar.toFixed(2),
      blockersProjection: projection.score,
      pendingBlockers: projection.names,
      hasBlockers: projection.hasBlockers,
    };
  }

  /**
   * Балл, который был бы, если сдать все ещё не сданные блокеры на минимум
   * (BLOCKER_MIN_SCORE). Уже сданные блокеры не трогаем — их вклад в накоп
   * остаётся фактическим.
   */
  function calculateBlockersProjection(tasks, activitiesPerformance, currentTotal) {
    const items = Array.isArray(activitiesPerformance?.items) ? activitiesPerformance.items : [];
    if (!items.length) return { hasBlockers: false, names: [], score: null };

    const tasksByActivity = new Map();
    for (const task of tasks) {
      const id = task?.activity?.id;
      if (id == null) continue;
      if (!tasksByActivity.has(id)) tasksByActivity.set(id, []);
      tasksByActivity.get(id).push(task);
    }

    let hasBlockers = false;
    let delta = 0;
    const names = [];

    for (const item of items) {
      const activity = item?.activity;
      if (!activity?.isBlocker) continue;
      hasBlockers = true;

      const weight = Number(activity.weight) || 0;
      if (weight <= 0) continue; // блокер без веса на накоп не влияет

      const activityTasks = tasksByActivity.get(activity.id) || [];
      if (isBlockerPassed(item, activityTasks)) continue;

      // Блокер ещё не сдан: заменяем его вклад (weight * текущий средний)
      // на вклад при минимальной сдаче — weight * 3.5.
      const currentContribution = Number(item.total) || 0;
      delta += weight * BLOCKER_MIN_SCORE - currentContribution;
      names.push(activity.name || 'Блокер');
    }

    if (!hasBlockers) return { hasBlockers: false, names: [], score: null };
    return {
      hasBlockers: true,
      names,
      score: Math.min(10, Math.max(0, currentTotal + delta)),
    };
  }

  /** Сдан ли блокер активности: средний балл и/или число работ не ниже порога. */
  function isBlockerPassed(item, activityTasks) {
    const activity = item.activity || {};
    const average = Number(item.average) || 0;

    if (activity.averageScoreThreshold != null) {
      if (average < Number(activity.averageScoreThreshold)) return false;
    }

    const atLeast = activity.atLeastScoreBlocker;
    if (atLeast && typeof atLeast === 'object') {
      const threshold = Number(atLeast.threshold) || 0;
      const required = Number(atLeast.count) || 0;
      const passed = activityTasks.filter(
        (task) => task.score != null && Number(task.score) >= threshold
      ).length;
      if (passed < required) return false;
    }

    return true;
  }

  // --- ВСПОМОГАТЕЛЬНЫЕ ФУНКЦИИ ---
  function getCourseId() {
    const match = window.location.pathname.match(/\/(\d+)\/activity/);
    return match ? match[1] : null;
  }

  async function fetchPerformanceData(courseId) {
    if (!courseId) return [];
    try {
      const response = await fetch(API_URL_TEMPLATE.replace('{courseId}', courseId));
      if (!response.ok) throw new Error();
      const data = await response.json();
      return data.tasks || [];
    } catch (error) {
      return [];
    }
  }

  async function fetchActivitiesPerformance(courseId) {
    if (!courseId) return null;
    try {
      const response = await fetch(ACTIVITIES_PERFORMANCE_URL.replace('{courseId}', courseId));
      if (!response.ok) return null;
      return await response.json();
    } catch (error) {
      return null;
    }
  }

  function resetState() {
    const rowEl = document.getElementById(ROW_ID);
    if (rowEl) rowEl.remove();

    clearTimeout(retryTimer);
    retryTimer = null;
  }

  function renderAccumulatedMetric(data, originalTable) {
    const existingRow = document.getElementById(ROW_ID);
    if (existingRow) existingRow.remove();

    const tfoot = originalTable.querySelector('tfoot');
    if (!tfoot) return;

    const actual = parseFloat(data.totalWeightedScore);
    const max = parseFloat(data.totalMaxScoreSoFar);
    let percentageStr = '0%';
    if (max > 0) {
      percentageStr = Math.round((actual / max) * 100) + '%';
    }

    let blockersHtml = '';
    if (data.hasBlockers && data.blockersProjection != null) {
      const names = data.pendingBlockers?.length ? ` (${data.pendingBlockers.join(', ')})` : '';
      blockersHtml =
        ` &middot; если сдать все блокеры на ${BLOCKER_MIN_SCORE}${names}: ` +
        `<b style="color: var(--tui-text-01);">${data.blockersProjection.toFixed(2)}</b>`;
    }

    // Выравнивание слева (text-align: left) и удалены отступы справа
    const accumulationRow = document.createElement('tr');
    accumulationRow.id = ROW_ID;
    accumulationRow.setAttribute('tuitr', '');
    accumulationRow.innerHTML = `
        <td colspan="7" tuitd style="text-align: left; padding: 12px 16px; color: #888; font-size: 13px; border-top: 1px solid rgba(255,255,255,0.08);">
            Накоплено на данный момент: <b style="color: var(--tui-text-01);">${data.totalWeightedScore}</b> / <b>${data.totalMaxScoreSoFar}</b> (${percentageStr})${blockersHtml}
        </td>
    `;

    tfoot.appendChild(accumulationRow);
  }

  // --- ОБРАБОТЧИК НАВИГАЦИИ ---
  const navigationObserver = new MutationObserver(() => {
    tryRenderModule();
  });

  navigationObserver.observe(document.body, { childList: true, subtree: true });
  tryRenderModule();

  console.log('[Adv. Statements] Скрипт загружен. Используются данные из API (без хардкода).');
})();
