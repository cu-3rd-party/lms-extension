// var используется намеренно: при повторном внедрении const бросает «already declared».
var SKIPPED_TASKS_KEY = SKIPPED_TASKS_KEY || 'cu.lms.skipped-tasks';

var EMOJI_REGEX = EMOJI_REGEX || /(?:🔴|🔵|⚫️|⚫|❤️|💙|🖤)/g;

// ИСПРАВЛЕНИЕ #167
function normalizeText(text) {
  if (!text) return '';
  let out = text;
  out = out.split('❤️').join('🔴');
  out = out.split('💙').join('🔵');
  out = out.split('🖤').join('⚫️');
  return out.trim();
}

function getTaskIdentifier(taskName, courseName) {
  if (!taskName || !courseName) return null;
  return `${normalizeText(courseName).toLowerCase()}::${normalizeText(taskName).toLowerCase()}`;
}

function getLegacyTaskIdentifier(taskName, courseName) {
  if (!taskName || !courseName) return null;
  const strip = (t) => t.replace(EMOJI_REGEX, '').trim().toLowerCase();
  return `${strip(courseName)}::${strip(taskName)}`;
}

function getSkippedTasks() {
  try {
    const skipped = localStorage.getItem(SKIPPED_TASKS_KEY);
    return skipped ? new Set(JSON.parse(skipped)) : new Set();
  } catch (_e) {
    return new Set();
  }
}

// Внедряем стили для светлой темы. Они без !important, поэтому ваша темная тема легко их перекроет.
function injectBadgeStyles() {
  if (document.getElementById('apricot-badge-styles')) return;
  const style = document.createElement('style');
  style.id = 'apricot-badge-styles';
  style.textContent = `
    /* Общая геометрия плашки в точности как на платформе */
    cu-task-state-badge.state-chip {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        padding: 4px 8px;
        border-radius: 4px;
        font-size: 13px;
        font-weight: 500;
        line-height: 16px;
        border: 1px solid transparent;
        flex: 0 0 auto;
    }
    cu-task-state-badge.state-chip .circle {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        margin-right: 6px;
        flex-shrink: 0;
        /* ИДЕАЛЬНО: Кружок всегда автоматически наследует цвет текста! */
        background-color: currentColor; 
    }

    /* --- ЦВЕТА СВЕТЛОЙ ТЕМЫ --- */
    /* На проверке */
    cu-task-state-badge.state-chip.task-state_base { background-color: #E6F7F8; color: #0093A8; }
    
    /* В работе */
    cu-task-state-badge.state-chip.task-state_warning { background-color: #FDF2D5; color: #B45309; } 
    
    /* Решение прикреплено / Оценка */
    cu-task-state-badge.state-chip.task-state_positive { background-color: #E8F5E9; color: #28A745; }
    
    /* Можно доработать / Не сдано */
    cu-task-state-badge.state-chip.task-state_negative { background-color: #FFEBF0; color: #FE456A; }
    
    /* Задано */
    cu-task-state-badge.state-chip.task-state_neutral { background-color: #F4F4F5; color: #6B7280; }

    /* Несколько заданий в одном лонгриде — ряд чипов без переноса. */
    .culms-overview-chips {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        flex: 0 0 auto;
        margin-left: 12px;
        white-space: nowrap;
    }
  `;
  document.head.appendChild(style);
}

// eslint-disable-next-line no-unused-vars
async function activateCourseOverviewTaskStatus() {
  const match = window.location.pathname.match(/(?:actual|archived)\/(\d+)/);
  if (!match) return;

  const courseId = parseInt(match[1]);

  try {
    injectBadgeStyles(); // Добавляем стили на страницу

    const [exercisesResponse, performanceResponse] = await Promise.all([
      fetch(`/api/micro-lms/courses/${courseId}/exercises`),
      fetch(`/api/micro-lms/courses/${courseId}/student-performance`),
    ]);

    const exercisesData = await exercisesResponse.json();
    const performanceData = await performanceResponse.json();

    const skippedTasks = getSkippedTasks();
    const courseName = exercisesData.name;

    const exercisesByLongread = {};
    exercisesData.exercises.forEach((exercise) => {
      if (exercise.longread) {
        if (!exercisesByLongread[exercise.longread.id]) {
          exercisesByLongread[exercise.longread.id] = [];
        }
        exercisesByLongread[exercise.longread.id].push(exercise);
      }
    });

    const longreadToTaskMap = {};
    const perfByExercise = new Map(
      (performanceData.tasks || []).map((task) => [task.exerciseId, task])
    );

    for (const [longreadId, exercises] of Object.entries(exercisesByLongread)) {
      const tasks = [];

      for (const exercise of exercises) {
        const taskPerf = perfByExercise.get(exercise.id);
        if (!taskPerf) continue;

        // Скип хранится по id задачи (см. tasks_fix.js): названия внутри курса
        // не уникальны. `student-performance` отдаёт тот же id, что и
        // `/tasks/student`, поэтому ключи сходятся. Старые ключи-названия
        // продолжаем понимать ради уже скипнутых заданий.
        const idIdentifier = taskPerf.id != null ? `id:${taskPerf.id}` : null;
        const taskIdentifier = getTaskIdentifier(exercise.name, courseName);
        const legacyTaskIdentifier = getLegacyTaskIdentifier(exercise.name, courseName);

        let state = taskPerf.state;
        const score = Number(
          Math.min((taskPerf.score || 0) + (taskPerf.extraScore || 0), 10).toFixed(2)
        );

        const isSkipped =
          (idIdentifier && skippedTasks.has(idIdentifier)) ||
          skippedTasks.has(taskIdentifier) ||
          skippedTasks.has(legacyTaskIdentifier);

        // Если задача уже получила итоговую оценку (проверена или «Не сдано»
        // с баллом 0), «Метод скипа» не показываем — сразу итоговый балл.
        // Скип-чип — только для задач без оценки (Задано, В работе, На проверке…).
        const isGraded = state === 'evaluated' || state === 'failed';
        const showScore = isSkipped && isGraded;
        if (isSkipped && !isGraded) {
          state = 'skipped';
        }

        tasks.push({ state: state, score: score, name: exercise.name || '', showScore });
      }

      if (tasks.length) {
        longreadToTaskMap[longreadId] = tasks;
      }
    }

    const courseOverview = await waitForElement('cu-course-overview', 10000);

    // Ссылки на лонгриды Taiga рисует, только пока тема раскрыта, а признак
    // раскрытия в разных версиях висит на разных элементах (в 4 — `aria-expanded`
    // у `tui-expand`, в 5 — у кнопки аккордеона). Поэтому следим не за ним,
    // а за появлением самих ссылок: addStatusChips повторно ничего не дорисует.
    addStatusChips(courseOverview, longreadToTaskMap);
    window.cuCourseOverviewStatusObserver?.disconnect();
    const observer = new MutationObserver(() => addStatusChips(courseOverview, longreadToTaskMap));
    observer.observe(courseOverview, { childList: true, subtree: true });
    window.cuCourseOverviewStatusObserver = observer;
  } catch (e) {
    console.log('Error:', e);
  }
}

function badgeForTask(task) {
  const state = task.state;
  const score = task.score;
  let badgeClass, badgeText;
  let hasCircle = true;
  let customStyle = '';

  if (task.showScore) {
    // Задача под скипом, но уже с итоговой оценкой — сразу балл.
    return {
      badgeClass: state === 'failed' ? 'task-state_negative' : 'task-state_positive',
      badgeText: `${score}/10`,
      hasCircle: false,
      customStyle: '',
      state,
    };
  }

  switch (state) {
    case 'backlog':
      badgeClass = 'task-state_neutral';
      badgeText = 'Задано';
      break;
    case 'inProgress':
      badgeClass = 'task-state_warning';
      badgeText = 'В работе';
      break;
    case 'submitted':
    case 'hasSolution':
      badgeClass = 'task-state_positive';
      badgeText = 'Решение прикреплено';
      break;
    case 'reworking':
    case 'revision':
      badgeClass = 'task-state_negative';
      badgeText = 'Можно доработать';
      break;
    case 'review':
      badgeClass = 'task-state_base';
      badgeText = 'На проверке';
      break;
    case 'failed':
      badgeClass = 'task-state_negative';
      badgeText = 'Не сдано';
      hasCircle = false; // У "Не сдано" кружка нет
      break;
    case 'evaluated':
      badgeClass = 'task-state_positive';
      badgeText = `${score}/10`;
      hasCircle = false; // У оценки кружка нет
      break;
    case 'skipped':
      badgeClass = 'task-state_neutral';
      badgeText = 'Метод скипа';
      hasCircle = false;
      // Для кастомного скипа оставляем жесткий фиолетовый
      customStyle =
        'background-color: #b516d7 !important; color: white !important; border: none !important;';
      break;
    default:
      return null;
  }

  if (!badgeText) return null;
  return { badgeClass, badgeText, hasCircle, customStyle, state };
}

function addStatusChips(container, longreadToTaskMap) {
  const longreadLinks = container.querySelectorAll('a.longread');

  longreadLinks.forEach(function (link) {
    const hrefMatch = link.getAttribute('href').match(/longreads\/(\d+)/);
    if (!hrefMatch) return;

    const longreadId = parseInt(hrefMatch[1]);
    const tasks = longreadToTaskMap[longreadId];
    const existingChips = link.querySelector('.culms-overview-chips');
    // Чипы старой версии плагина вешались прямо на ссылку — подчищаем их.
    const legacyChips = Array.from(link.querySelectorAll('.state-chip')).filter(
      (chip) => chip.parentElement === link
    );

    const rendered = (Array.isArray(tasks) ? tasks : [])
      .map((task) => {
        const badge = badgeForTask(task);
        return badge ? { ...badge, name: task.name || '' } : null;
      })
      .filter(Boolean);

    if (!rendered.length) {
      existingChips?.remove();
      legacyChips.forEach((chip) => chip.remove());
      return;
    }

    const signature = JSON.stringify(
      rendered.map((chip) => [chip.state, chip.badgeText, chip.name])
    );

    if (
      existingChips &&
      existingChips.dataset.longreadId === String(longreadId) &&
      existingChips.dataset.signature === signature
    ) {
      return;
    }

    existingChips?.remove();
    legacyChips.forEach((chip) => chip.remove());

    // --- ЛЕЙАУТ ---
    link.style.display = 'flex';
    link.style.justifyContent = 'space-between';
    link.style.alignItems = 'center';
    link.style.flexWrap = 'nowrap';

    const h3 = link.querySelector('h3');
    if (h3) {
      h3.style.flex = '1 1 auto';
      h3.style.marginRight = '12px';
      h3.style.minWidth = '0';
    }

    const chips = document.createElement('span');
    chips.className = 'culms-overview-chips';
    chips.dataset.longreadId = String(longreadId);
    chips.dataset.signature = signature;

    rendered.forEach((chip) => {
      const badge = document.createElement('cu-task-state-badge');
      badge.setAttribute('data-size', 'xs');
      badge.className = `${chip.badgeClass} state-chip`;
      badge.dataset.longreadId = String(longreadId);
      badge.dataset.state = chip.state;
      if (chip.customStyle) badge.setAttribute('style', chip.customStyle);
      // Если заданий несколько, подсказка с названием помогает понять, где какой балл.
      if (rendered.length > 1 && chip.name) badge.title = chip.name;

      if (chip.hasCircle) {
        const circle = document.createElement('div');
        circle.className = 'circle';
        badge.appendChild(circle);
      }
      const text = document.createElement('span');
      text.textContent = chip.badgeText;
      badge.appendChild(text);
      chips.appendChild(badge);
    });

    link.appendChild(chips);
  });
}
