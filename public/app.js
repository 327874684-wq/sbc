'use strict';

/* ==========================================================================
   督办任务 · 前端逻辑（原生 JS，无构建、无外部依赖）
   ========================================================================== */

const DAY_MS = 24 * 60 * 60 * 1000;
const POLL_MS = 15000;
const MAX_TITLE = 80;

const ROLE_LABEL = { assigner: '安排人员', executor: '执行人员' };
const IMP_LABEL = { high: '高', medium: '中', low: '低' };
const TONE_LABELS = { 1: '温和提示', 2: '明确提醒', 3: '严肃提醒', 4: '严肃催办' };
const TAB_DEFS = [
  { key: 'all', label: '全部' },
  { key: 'normal', label: '正常推进' },
  { key: 'window', label: '即将到期' },
  { key: 'overdue', label: '已逾期' },
  { key: 'done', label: '已完成' },
];

const SVG_OPEN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">';
const ICONS = {
  x: `${SVG_OPEN}<path d="M6 6l12 12M18 6 6 18"/></svg>`,
  plus: `${SVG_OPEN}<path d="M12 5v14M5 12h14"/></svg>`,
  user: `${SVG_OPEN}<circle cx="12" cy="8" r="3.6"/><path d="M5 20c.8-3.6 3.4-5.5 7-5.5s6.2 1.9 7 5.5"/></svg>`,
  clock: `${SVG_OPEN}<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></svg>`,
  bell: `${SVG_OPEN}<path d="M18 9a6 6 0 1 0-12 0c0 5-2 6-2 6h16s-2-1-2-6"/><path d="M10 20a2.2 2.2 0 0 0 4 0"/></svg>`,
  check: `${SVG_OPEN}<path d="m5 12.5 4.5 4.5L19 7.5"/></svg>`,
  checkCircle: `${SVG_OPEN}<circle cx="12" cy="12" r="9"/><path d="m8 12.3 2.8 2.8L16.2 9"/></svg>`,
  edit: `${SVG_OPEN}<path d="M4 20h4l10.5-10.5a2.1 2.1 0 0 0-3-3L5 17v3Z"/><path d="m14.5 6.5 3 3"/></svg>`,
  trash: `${SVG_OPEN}<path d="M4 7h16"/><path d="M9 7V4.5h6V7"/><path d="m6.5 7 .8 12.2a1.5 1.5 0 0 0 1.5 1.3h6.4a1.5 1.5 0 0 0 1.5-1.3L17.5 7"/><path d="M10 11v5M14 11v5"/></svg>`,
  alert: `${SVG_OPEN}<path d="M12 4 2.8 19.5h18.4L12 4Z"/><path d="M12 10v4"/><circle cx="12" cy="16.8" r=".7" fill="currentColor" stroke="none"/></svg>`,
  info: `${SVG_OPEN}<circle cx="12" cy="12" r="9"/><path d="M12 11v5"/><circle cx="12" cy="7.8" r=".7" fill="currentColor" stroke="none"/></svg>`,
  note: `${SVG_OPEN}<path d="M5 4.5h14a1 1 0 0 1 1 1V16a1 1 0 0 1-1 1H9l-4 3V5.5a1 1 0 0 1 1-1Z"/><path d="M8.5 9h7M8.5 12.5h4.5"/></svg>`,
  flag: `${SVG_OPEN}<path d="M6 21V4"/><path d="M6 4.5h11l-2.2 4 2.2 4H6"/></svg>`,
  clipboard: `${SVG_OPEN}<path d="M9 4h6"/><path d="M9 4a2 2 0 0 0-2 2v1h10V6a2 2 0 0 0-2-2"/><path d="M7 7H6a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-1"/><path d="m9 14 2 2 4-4"/></svg>`,
};
const TOAST_ICONS = { info: ICONS.info, success: ICONS.checkCircle, error: ICONS.alert, alert: ICONS.bell };

/* --------------------------------------------------------------------------
   状态与 DOM
   -------------------------------------------------------------------------- */

const state = {
  token: storageGet('duban_token'),
  me: null,
  users: [],
  tasks: [],
  activeTab: 'all',
  query: '',
  activeTaskId: null,
  reminderSnapshot: null,
  pollTimer: null,
  reqSeq: 0,
  loadFailed: false,
  loadError: '',
  drawerKey: '',
};

const $ = (id) => document.getElementById(id);
const loginView = $('loginView');
const loginForm = $('loginForm');
const loginUsername = $('loginUsername');
const loginPassword = $('loginPassword');
const loginError = $('loginError');
const loginBtn = $('loginBtn');

const appView = $('appView');
const userAvatar = $('userAvatar');
const userName = $('userName');
const userRole = $('userRole');
const btnUsers = $('btnUsers');
const btnPassword = $('btnPassword');
const btnLogout = $('btnLogout');
const pageTitle = $('pageTitle');
const pageSubtitle = $('pageSubtitle');
const searchInput = $('searchInput');
const btnNewTask = $('btnNewTask');
const demoBanner = $('demoBanner');
const tabsEl = $('tabs');
const taskList = $('taskList');
const drawerRoot = $('drawerRoot');
const modalRoot = $('modalRoot');
const toastRoot = $('toastRoot');

/* --------------------------------------------------------------------------
   工具函数
   -------------------------------------------------------------------------- */

function storageGet(key) {
  try {
    return localStorage.getItem(key) || '';
  } catch {
    return '';
  }
}

function storageSet(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* 浏览器禁用存储时退化为仅本次会话有效 */
  }
}

function storageRemove(key) {
  try {
    localStorage.removeItem(key);
  } catch {
    /* ignore */
  }
}

const ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
function esc(value) {
  return String(value === undefined || value === null ? '' : value).replace(/[&<>"']/g, (ch) => ESC_MAP[ch]);
}

function pad(n) {
  return String(n).padStart(2, '0');
}

function fmtDateTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const now = new Date();
  const year = d.getFullYear() !== now.getFullYear() ? `${d.getFullYear()}年` : '';
  return `${year}${d.getMonth() + 1}月${d.getDate()}日 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function toLocalInput(date) {
  const d = date instanceof Date ? date : new Date(date);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function defaultDueDate() {
  const d = new Date();
  d.setDate(d.getDate() + 7);
  d.setHours(17, 0, 0, 0);
  return d;
}

function toneLevelFor(count) {
  if (count <= 1) return 1;
  if (count === 2) return 2;
  if (count === 3) return 3;
  return 4;
}

/** 根据当前时间判断任务所处状态（仅用于展示；权限与提醒以服务端为准）。 */
function taskView(task, now = Date.now()) {
  if (task.status === 'done') return { key: 'done', cls: 'done', label: '已完成', tab: 'done' };
  const due = new Date(task.dueAt).getTime();
  if (now >= due) {
    const days = Math.floor((now - due) / DAY_MS);
    return {
      key: 'overdue',
      cls: 'overdue',
      label: days >= 1 ? `已逾期 ${days} 天` : '已逾期',
      tab: 'overdue',
    };
  }
  if (now >= due - 3 * DAY_MS) {
    const remain = due - now;
    const label = remain < DAY_MS
      ? `即将到期 · 剩约 ${Math.max(1, Math.ceil(remain / 3600000))} 小时`
      : `即将到期 · 剩 ${Math.ceil(remain / DAY_MS)} 天`;
    return { key: 'window', cls: 'window', label, tab: 'window' };
  }
  return { key: 'normal', cls: 'normal', label: '正常推进', tab: 'normal' };
}

function sortUsers(list) {
  return list.sort((a, b) => {
    if (a.role !== b.role) return a.role === 'assigner' ? -1 : 1;
    const t = String(a.createdAt || '').localeCompare(String(b.createdAt || ''));
    return t !== 0 ? t : String(a.name).localeCompare(String(b.name), 'zh-CN');
  });
}

/* --------------------------------------------------------------------------
   网络请求
   -------------------------------------------------------------------------- */

class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

async function api(path, options = {}) {
  const { method = 'GET', body, auth = true } = options;
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (auth && state.token) headers['X-Auth-Token'] = state.token;

  let res;
  try {
    res = await fetch(path, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError('无法连接服务，请确认应用正在运行后重试', 0);
  }

  let data = null;
  const text = await res.text();
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  if (!res.ok) {
    if (res.status === 401 && auth) handleSessionExpired();
    throw new ApiError((data && data.error) || `请求失败（${res.status}）`, res.status);
  }
  return data || {};
}

/* --------------------------------------------------------------------------
   Toast 与登录提示
   -------------------------------------------------------------------------- */

function toast(message, type = 'info', duration = 3800) {
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.setAttribute('role', type === 'error' || type === 'alert' ? 'alert' : 'status');
  el.innerHTML = `<span class="toast-icon">${TOAST_ICONS[type] || ICONS.info}</span><span class="toast-msg">${esc(message)}</span><button type="button" class="toast-close" aria-label="关闭提示">${ICONS.x}</button>`;
  while (toastRoot.children.length >= 4) toastRoot.firstElementChild.remove();
  toastRoot.appendChild(el);
  requestAnimationFrame(() => el.classList.add('show'));

  let timer = null;
  const remove = () => {
    if (!el.isConnected) return;
    el.classList.remove('show');
    setTimeout(() => el.remove(), 220);
  };
  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(remove, duration);
  };
  arm();
  el.querySelector('.toast-close').addEventListener('click', () => {
    clearTimeout(timer);
    remove();
  });
  el.addEventListener('mouseenter', () => clearTimeout(timer));
  el.addEventListener('mouseleave', arm);
}

function showLoginError(message) {
  loginError.textContent = message;
  loginError.hidden = false;
}

function hideLoginError() {
  loginError.hidden = true;
  loginError.textContent = '';
}

function setBtnBusy(btn, busy, busyText) {
  if (!btn) return;
  if (busy) {
    if (btn.dataset.idleHtml === undefined) btn.dataset.idleHtml = btn.innerHTML;
    btn.disabled = true;
    btn.textContent = busyText || '处理中…';
  } else {
    btn.disabled = false;
    if (btn.dataset.idleHtml !== undefined) {
      btn.innerHTML = btn.dataset.idleHtml;
      delete btn.dataset.idleHtml;
    }
  }
}

function showFormError(box, message) {
  if (!box) {
    toast(message, 'error');
    return;
  }
  box.textContent = message;
  box.hidden = false;
}

/* --------------------------------------------------------------------------
   弹窗基础设施
   -------------------------------------------------------------------------- */

const modalStack = [];
let modalSeq = 0;

function updateScrollLock() {
  document.body.classList.toggle('no-scroll', modalStack.length > 0 || !!state.activeTaskId);
}

function openModal({ title, body, footer = '', size = 'md', onMount, onClose, dismissOnOverlay = true }) {
  const id = `modal-title-${++modalSeq}`;
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.innerHTML = `<div class="modal modal-${size}" role="dialog" aria-modal="true" aria-labelledby="${id}">
      <div class="modal-head">
        <h2 id="${id}">${esc(title)}</h2>
        <button type="button" class="icon-btn" data-modal-close aria-label="关闭弹窗">${ICONS.x}</button>
      </div>
      <div class="modal-body">${body}</div>
      ${footer ? `<div class="modal-foot">${footer}</div>` : ''}
    </div>`;

  const entry = { overlay, onClose };
  const close = () => closeModal(overlay);
  overlay.addEventListener('mousedown', (e) => {
    if (e.target === overlay && dismissOnOverlay) close();
  });
  overlay.querySelector('[data-modal-close]').addEventListener('click', close);

  modalStack.push(entry);
  modalRoot.appendChild(overlay);
  updateScrollLock();
  requestAnimationFrame(() => overlay.classList.add('show'));

  if (onMount) onMount(overlay, close, entry);

  const first = overlay.querySelector('[data-autofocus]')
    || overlay.querySelector('.modal-body input:not([type="radio"]):not([type="hidden"]), .modal-body textarea, .modal-body select');
  if (first) {
    setTimeout(() => {
      if (overlay.isConnected) first.focus({ preventScroll: true });
    }, 50);
  }
  return entry;
}

function closeModal(overlay) {
  let index = modalStack.length - 1;
  if (overlay) index = modalStack.findIndex((m) => m.overlay === overlay);
  if (index < 0) return;
  const [entry] = modalStack.splice(index, 1);
  if (entry.onClose) {
    try {
      entry.onClose();
    } catch {
      /* ignore */
    }
  }
  entry.overlay.classList.remove('show');
  updateScrollLock();
  setTimeout(() => entry.overlay.remove(), 190);
}

function closeAllModals() {
  while (modalStack.length) {
    const entry = modalStack.pop();
    if (entry.onClose) {
      try {
        entry.onClose();
      } catch {
        /* ignore */
      }
    }
    entry.overlay.remove();
  }
  updateScrollLock();
}

function openConfirm({ title, body, confirmText = '确认', cancelText = '取消', confirmClass = 'btn-primary', size = 'sm', onConfirm }) {
  openModal({
    title,
    size,
    body: `<div class="confirm-text">${body}</div><div class="form-error" hidden></div>`,
    footer: `<button type="button" class="btn btn-outline" data-cancel data-autofocus>${esc(cancelText)}</button><button type="button" class="btn ${confirmClass}" data-confirm>${esc(confirmText)}</button>`,
    onMount(overlay, close) {
      const errBox = overlay.querySelector('.form-error');
      const confirmBtn = overlay.querySelector('[data-confirm]');
      overlay.querySelector('[data-cancel]').addEventListener('click', close);
      confirmBtn.addEventListener('click', async () => {
        if (confirmBtn.disabled) return;
        errBox.hidden = true;
        setBtnBusy(confirmBtn, true, '处理中…');
        try {
          await onConfirm();
          close();
        } catch (err) {
          if (err.status === 401) {
            close();
            return;
          }
          setBtnBusy(confirmBtn, false);
          errBox.textContent = err.message || '操作失败，请稍后重试';
          errBox.hidden = false;
        }
      });
    },
  });
}

function openNotice({ title, body, buttonText = '知道了', buttonClass = 'btn-primary' }) {
  openModal({
    title,
    size: 'sm',
    body: `<div class="confirm-text">${body}</div>`,
    footer: `<button type="button" class="btn ${buttonClass}" data-ok data-autofocus>${esc(buttonText)}</button>`,
    onMount(overlay, close) {
      overlay.querySelector('[data-ok]').addEventListener('click', close);
    },
  });
}

/* --------------------------------------------------------------------------
   登录、退出与应用初始化
   -------------------------------------------------------------------------- */

function showLoginView() {
  appView.hidden = true;
  loginView.hidden = false;
  hideLoginError();
  loginPassword.value = '';
  setTimeout(() => {
    if (!loginView.hidden) loginUsername.focus();
  }, 30);
}

function clearAppState() {
  stopPolling();
  closeAllModals();
  state.activeTaskId = null;
  drawerRoot.innerHTML = '';
  state.me = null;
  state.users = [];
  state.tasks = [];
  state.reminderSnapshot = null;
  state.activeTab = 'all';
  state.query = '';
  state.loadFailed = false;
  state.loadError = '';
  state.reqSeq += 1;
  searchInput.value = '';
  updateScrollLock();
}

function handleSessionExpired() {
  const hadSession = !!state.me;
  state.token = '';
  storageRemove('duban_token');
  clearAppState();
  showLoginView();
  if (hadSession) toast('登录已过期，请重新登录', 'info');
}

async function handleLogout() {
  const token = state.token;
  try {
    await fetch('/api/logout', {
      method: 'POST',
      headers: token ? { 'X-Auth-Token': token } : {},
    });
  } catch {
    /* 即使服务不可达也清理本地状态 */
  }
  state.token = '';
  storageRemove('duban_token');
  clearAppState();
  showLoginView();
}

function applyUserHeader() {
  const me = state.me;
  if (!me) return;
  userName.textContent = me.name;
  userRole.textContent = ROLE_LABEL[me.role] || me.role;
  userRole.classList.toggle('executor', me.role === 'executor');
  userAvatar.textContent = Array.from(me.name || '')[0] || '—';
  btnUsers.hidden = me.role !== 'assigner';
  btnNewTask.hidden = me.role !== 'assigner';
  if (me.role === 'assigner') {
    pageTitle.textContent = '督办任务';
    pageSubtitle.textContent = '创建、分派并跟踪督办事项；截止前 3 天自动提醒，逾期后持续催办。';
  } else {
    pageTitle.textContent = '我的督办任务';
    pageSubtitle.textContent = '查看分派给您的任务，及时提交反馈并标记完成。';
  }
}

async function handleLoginSubmit(e) {
  e.preventDefault();
  if (loginBtn.disabled) return;
  hideLoginError();
  const username = loginUsername.value.trim();
  const password = loginPassword.value;
  if (!username || !password) {
    showLoginError('请输入账号和密码');
    (username ? loginPassword : loginUsername).focus();
    return;
  }
  setBtnBusy(loginBtn, true, '登录中…');
  try {
    const data = await api('/api/login', {
      method: 'POST',
      body: { username, password },
      auth: false,
    });
    state.token = data.token;
    storageSet('duban_token', data.token);
    loginPassword.value = '';
    await enterApp(data.user);
  } catch (err) {
    showLoginError(err.message || '登录失败，请稍后重试');
  } finally {
    setBtnBusy(loginBtn, false);
  }
}

async function enterApp(user) {
  state.me = user;
  state.activeTab = 'all';
  state.query = '';
  state.activeTaskId = null;
  state.loadFailed = false;
  state.tasks = [];
  state.users = [];
  state.reminderSnapshot = null;
  searchInput.value = '';
  applyUserHeader();
  loginView.hidden = true;
  appView.hidden = false;
  await loadInitialData();
  startPolling();
}

async function loadUsers() {
  if (!state.me || state.me.role !== 'assigner') {
    state.users = [];
    return;
  }
  const data = await api('/api/users');
  state.users = sortUsers(data.users || []);
}

async function loadInitialData() {
  if (state.me.role === 'assigner') {
    try {
      await loadUsers();
    } catch (err) {
      if (err.status === 401) return;
      toast(err.message, 'error', 5000);
    }
  }
  await refreshTasks({ notify: false });
}

function startPolling() {
  stopPolling();
  state.pollTimer = window.setInterval(() => {
    if (document.hidden || !state.me) return;
    refreshTasks({ notify: true, silent: true });
  }, POLL_MS);
}

function stopPolling() {
  if (state.pollTimer) {
    clearInterval(state.pollTimer);
    state.pollTimer = null;
  }
}

function snapshotOf(tasks) {
  return new Map(tasks.map((t) => [t.id, t.reminderCount || 0]));
}

async function refreshTasks({ notify = false, silent = false } = {}) {
  if (!state.me) return;
  const seq = ++state.reqSeq;
  try {
    const data = await api('/api/tasks');
    if (!state.me || seq !== state.reqSeq) return;
    applyTasks(data.tasks || [], { notify });
  } catch (err) {
    if (!state.me || seq !== state.reqSeq) return;
    if (!silent && err.status !== 401) toast(err.message, 'error', 5000);
    if (state.tasks.length === 0 && err.status !== 401) {
      state.loadFailed = true;
      state.loadError = err.message;
      renderList();
    }
  }
}

function applyTasks(tasks, { notify }) {
  if (notify && state.reminderSnapshot) {
    const events = [];
    for (const t of tasks) {
      const before = state.reminderSnapshot.get(t.id);
      if (before !== undefined && (t.reminderCount || 0) > before) events.push(t);
    }
    if (events.length === 1) {
      const t = events[0];
      const last = t.reminders && t.reminders[t.reminders.length - 1];
      toast(`「${t.title}」收到第 ${t.reminderCount} 次提醒${last ? `（${last.levelLabel}）` : ''}`, 'alert', 6500);
    } else if (events.length > 1) {
      toast(`${events.length} 项任务收到新的提醒批注`, 'alert', 6500);
    }
  }
  state.tasks = tasks;
  state.reminderSnapshot = snapshotOf(tasks);
  state.loadFailed = false;
  state.loadError = '';
  renderAll();
}

/* --------------------------------------------------------------------------
   渲染：标签页、示例提示、任务列表
   -------------------------------------------------------------------------- */

function renderAll() {
  renderTabs();
  renderDemoBanner();
  renderList();
  if (state.activeTaskId) {
    const task = state.tasks.find((t) => t.id === state.activeTaskId);
    if (task) updateDrawer(task);
    else closeDrawer();
  }
}

function tabCounts() {
  const counts = { all: state.tasks.length, normal: 0, window: 0, overdue: 0, done: 0 };
  for (const t of state.tasks) counts[taskView(t).tab] += 1;
  return counts;
}

function renderTabs() {
  const counts = tabCounts();
  tabsEl.innerHTML = TAB_DEFS.map(({ key, label }) => {
    const count = counts[key] || 0;
    let cls = 'tab';
    if ((key === 'window' || key === 'overdue') && count > 0) cls += ' tab-alert';
    if (key === 'done' && count > 0) cls += ' tab-done';
    if (state.activeTab === key) cls += ' active';
    return `<button type="button" class="${cls}" data-tab="${key}" role="tab" aria-selected="${state.activeTab === key}">${label}<span class="tab-count">${count}</span></button>`;
  }).join('');
}

function renderDemoBanner() {
  const demoCount = state.tasks.filter((t) => t.demo).length;
  if (state.me && state.me.role === 'assigner' && demoCount > 0) {
    demoBanner.hidden = false;
    demoBanner.innerHTML = `<span>当前包含 <strong>${demoCount}</strong> 条示例任务，便于快速了解提醒与标色效果；不影响您自行创建的任务。</span><button type="button" class="btn" data-demo-remove>移除示例任务</button>`;
  } else {
    demoBanner.hidden = true;
    demoBanner.innerHTML = '';
  }
}

function filteredTasks() {
  const q = state.query.trim().toLowerCase();
  const order = { overdue: 0, window: 1, normal: 2, done: 3 };
  const list = state.tasks.filter((t) => {
    const view = taskView(t);
    if (state.activeTab !== 'all' && view.tab !== state.activeTab) return false;
    if (!q) return true;
    return [t.title, t.description, t.timeNote, t.assigneeName, t.creatorName]
      .some((v) => String(v || '').toLowerCase().includes(q));
  });
  return list.sort((a, b) => {
    const va = taskView(a);
    const vb = taskView(b);
    if (va.key !== vb.key) return order[va.key] - order[vb.key];
    if (va.key === 'done') {
      return Date.parse(b.completedAt || b.dueAt) - Date.parse(a.completedAt || a.dueAt);
    }
    return Date.parse(a.dueAt) - Date.parse(b.dueAt);
  });
}

function taskCardHtml(task) {
  const view = taskView(task);
  const open = task.status === 'open';
  const alert = view.key === 'window' || view.key === 'overdue';

  const noteHtml = task.timeNote
    ? `<div class="task-note">${ICONS.flag}<span>时间要求：${esc(task.timeNote)}</span></div>`
    : '';

  let preview = '';
  if (open) {
    if (task.reminders && task.reminders.length) {
      const last = task.reminders[task.reminders.length - 1];
      const level = last.level || toneLevelFor(last.count);
      preview = `<div class="reminder-preview tone-${level}">
          <span class="tone-badge tone-${level}">${esc(last.levelLabel || TONE_LABELS[level])}</span>
          <span class="reminder-text">${esc(last.message)}</span>
          <span class="reminder-count">第 ${last.count} 次</span>
        </div>`;
    }
  } else {
    const completionFb = [...(task.feedbacks || [])].reverse().find((f) => f.kind === 'completion');
    const fbText = completionFb ? `完成反馈：${completionFb.content}` : '未填写完成反馈';
    preview = `<div class="done-preview">${ICONS.checkCircle}<span class="done-text">由 ${esc(task.completedByName || '执行人员')} 于 ${fmtDateTime(task.completedAt)} 完成 · ${esc(fbText)}</span></div>`;
  }

  let actions = '';
  if (task.canManage) {
    actions = open
      ? `<button type="button" class="btn btn-sm btn-outline" data-act="edit">${ICONS.edit}编辑</button>
         <button type="button" class="btn btn-sm btn-urgent" data-act="remind">${ICONS.bell}催办</button>`
      : `<button type="button" class="btn btn-sm btn-outline" data-act="view">查看</button>
         <button type="button" class="btn btn-sm btn-outline" data-act="edit">${ICONS.edit}编辑</button>`;
  } else {
    actions = open
      ? `<button type="button" class="btn btn-sm btn-outline" data-act="feedback">${ICONS.note}提交反馈</button>
         <button type="button" class="btn btn-sm btn-success" data-act="complete">${ICONS.check}标记完成</button>`
      : `<button type="button" class="btn btn-sm btn-outline" data-act="view">查看</button>`;
  }

  return `<article class="task-card state-${view.cls}" data-id="${esc(task.id)}" tabindex="0" aria-label="任务：${esc(task.title)}">
      <div class="task-main">
        <div class="task-tags">
          <span class="status-pill st-${view.cls}">${esc(view.label)}</span>
          <span class="imp imp-${task.importance}">重要性 ${IMP_LABEL[task.importance] || ''}</span>
        </div>
        <h3 class="task-title">${esc(task.title)}</h3>
        ${task.description ? `<p class="task-desc">${esc(task.description)}</p>` : ''}
        <div class="task-meta">
          <span class="meta-item strong">${ICONS.user}${esc(task.assigneeName)}</span>
          <span class="meta-item ${alert ? 'due-alert' : ''}">${ICONS.clock}截止 ${fmtDateTime(task.dueAt)}</span>
          <span class="meta-item ${open && task.reminderCount > 0 ? 'remind-strong' : ''}">${ICONS.bell}提醒 ${task.reminderCount} 次</span>
        </div>
        ${noteHtml}
        ${preview}
      </div>
      <div class="task-actions">${actions}</div>
    </article>`;
}

function emptyStateHtml({ icon, title, text, buttons = '' }) {
  return `<div class="empty-state">
      <div class="empty-icon">${icon}</div>
      <h3>${esc(title)}</h3>
      <p>${esc(text)}</p>
      ${buttons}
    </div>`;
}

function renderList() {
  if (state.loadFailed) {
    taskList.innerHTML = emptyStateHtml({
      icon: ICONS.alert,
      title: '任务加载失败',
      text: state.loadError || '暂时无法获取任务列表，请检查服务是否正常运行。',
      buttons: `<button type="button" class="btn btn-primary" data-empty-action="reload">重新加载</button>`,
    });
    return;
  }

  const list = filteredTasks();
  if (!list.length) {
    if (state.tasks.length === 0) {
      if (state.me.role === 'assigner') {
        taskList.innerHTML = emptyStateHtml({
          icon: ICONS.clipboard,
          title: '还没有督办任务',
          text: '新建第一条督办事项，填写截止时间、执行人员和重要性。未完成任务在截止前 3 天会自动进入提醒窗口并标红。',
          buttons: `<button type="button" class="btn btn-primary" data-empty-action="new">${ICONS.plus}新建督办</button>`,
        });
      } else {
        taskList.innerHTML = emptyStateHtml({
          icon: ICONS.checkCircle,
          title: '暂时没有分派给您的任务',
          text: '有新的督办事项分派给您时，会显示在这里，并在截止前 3 天开始提醒。',
          buttons: `<button type="button" class="btn btn-outline" data-empty-action="refresh">刷新列表</button>`,
        });
      }
      return;
    }
    if (state.query.trim()) {
      taskList.innerHTML = emptyStateHtml({
        icon: ICONS.clipboard,
        title: '没有找到匹配的任务',
        text: `没有符合“${state.query.trim()}”的任务，请更换关键词或查看全部任务。`,
        buttons: `<button type="button" class="btn btn-outline" data-empty-action="reset-filters">查看全部任务</button>`,
      });
      return;
    }
    const tabDef = TAB_DEFS.find((t) => t.key === state.activeTab);
    taskList.innerHTML = emptyStateHtml({
      icon: ICONS.clipboard,
      title: `“${tabDef ? tabDef.label : ''}”分类下暂无任务`,
      text: '可以切换到其他分类查看，或新建一条督办事项。',
      buttons: `<button type="button" class="btn btn-outline" data-empty-action="reset-filters">查看全部任务</button>`,
    });
    return;
  }

  taskList.innerHTML = list.map(taskCardHtml).join('');
}

/* --------------------------------------------------------------------------
   任务详情抽屉
   -------------------------------------------------------------------------- */

function reminderItemHtml(r) {
  const level = r.level || toneLevelFor(r.count);
  const manual = r.source === 'manual';
  return `<div class="reminder-item tone-${level}">
      <div class="reminder-rail"><span class="reminder-seq">${r.count}</span></div>
      <div class="reminder-content">
        <div class="reminder-head">
          <span class="tone-badge tone-${level}">${esc(r.levelLabel || TONE_LABELS[level])}</span>
          <span class="source-badge ${manual ? 'manual' : ''}">${manual ? '手动催办' : '自动提醒'}</span>
          ${manual && r.by ? `<span class="reminder-by">由 ${esc(r.by)} 催办</span>` : ''}
          <span class="reminder-time">${fmtDateTime(r.at)}</span>
        </div>
        <p class="reminder-msg">${esc(r.message)}</p>
      </div>
    </div>`;
}

function feedbackItemHtml(f) {
  const isCompletion = f.kind === 'completion';
  return `<div class="feedback-item">
      <div class="feedback-head">
        <span class="feedback-by">${esc(f.byName)}</span>
        <span class="feedback-kind ${isCompletion ? 'completion' : ''}">${isCompletion ? '完成反馈' : '进展反馈'}</span>
        <span class="feedback-time">${fmtDateTime(f.at)}</span>
      </div>
      <p class="feedback-content">${esc(f.content)}</p>
    </div>`;
}

function drawerFooterHtml(task) {
  if (task.canManage) {
    const open = task.status === 'open';
    return `<button type="button" class="btn btn-ghost btn-ghost-danger" data-action="delete">${ICONS.trash}删除</button>
      <span class="foot-spacer"></span>
      <button type="button" class="btn btn-outline" data-action="edit">${ICONS.edit}编辑任务</button>
      ${open ? `<button type="button" class="btn btn-urgent" data-action="remind">${ICONS.bell}催办</button>` : ''}`;
  }
  if (task.status === 'open') {
    return `<span class="drawer-foot-note">${ICONS.info}完成后任务将标绿并停止提醒</span>
      <button type="button" class="btn btn-outline" data-action="feedback">${ICONS.note}提交反馈</button>
      <button type="button" class="btn btn-success" data-action="complete">${ICONS.check}标记完成</button>`;
  }
  return `<span class="drawer-foot-note">${ICONS.checkCircle}任务已完成，提醒已停止</span>`;
}

function drawerBodyHtml(task) {
  const view = taskView(task);
  const open = task.status === 'open';
  const alert = view.key === 'window' || view.key === 'overdue';
  const reminders = [...(task.reminders || [])].reverse();
  const feedbacks = [...(task.feedbacks || [])].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));

  const nextAt = task.nextAutoAt ? Date.parse(task.nextAutoAt) : NaN;
  const nextAutoText = open
    ? (!Number.isFinite(nextAt) ? '—' : (nextAt <= Date.now() ? '即将自动提醒' : fmtDateTime(task.nextAutoAt)))
    : '';

  const infoHtml = `
    <div class="info-grid">
      <div class="info-item">
        <div class="info-label">执行人员</div>
        <div class="info-value">${esc(task.assigneeName)}</div>
      </div>
      <div class="info-item">
        <div class="info-label">截止时间</div>
        <div class="info-value ${alert ? 'alert-text' : ''}">${fmtDateTime(task.dueAt)}</div>
      </div>
      <div class="info-item">
        <div class="info-label">重要性</div>
        <div class="info-value"><span class="imp imp-${task.importance}">${IMP_LABEL[task.importance] || ''}</span></div>
      </div>
      <div class="info-item">
        <div class="info-label">提醒次数</div>
        <div class="info-value ${task.reminderCount > 0 && open ? 'alert-text' : ''}">${task.reminderCount} 次${open && task.reminderCount >= 4 ? '（严肃催办）' : ''}</div>
      </div>
      <div class="info-item">
        <div class="info-label">创建人</div>
        <div class="info-value">${esc(task.creatorName)}</div>
      </div>
      <div class="info-item">
        <div class="info-label">创建时间</div>
        <div class="info-value">${fmtDateTime(task.createdAt)}</div>
      </div>
      ${task.timeNote ? `<div class="info-item span-2">
        <div class="info-label">时间要求说明</div>
        <div class="info-value">${esc(task.timeNote)}</div>
      </div>` : ''}
      ${open ? `<div class="info-item span-2">
        <div class="info-label">下次自动提醒</div>
        <div class="info-value ${Number.isFinite(nextAt) && nextAt <= Date.now() ? 'upcoming' : ''}">${esc(nextAutoText)}</div>
      </div>` : `<div class="info-item">
        <div class="info-label">完成人</div>
        <div class="info-value done-text">${esc(task.completedByName || '—')}</div>
      </div>
      <div class="info-item">
        <div class="info-label">完成时间</div>
        <div class="info-value done-text">${fmtDateTime(task.completedAt)}</div>
      </div>`}
    </div>`;

  const descHtml = `<p class="desc-block ${task.description ? '' : 'desc-empty'}">${esc(task.description || '未填写任务说明')}</p>`;

  const remindersHtml = reminders.length
    ? `<p class="section-hint">最近一次提醒在最上方。提醒次数越多，批注语气自动加重：温和提示 → 明确提醒 → 严肃提醒 → 严肃催办。</p>
       <div class="reminder-list">${reminders.map(reminderItemHtml).join('')}</div>`
    : `<p class="empty-hint">尚未触发提醒。未完成任务在截止前 3 天内会自动进入提醒窗口并标红；逾期后每天继续提醒，直到任务完成。</p>`;

  const doneBox = !open
    ? `<div class="done-box">
        <div class="done-box-head">${ICONS.checkCircle}任务已完成</div>
        <div class="done-box-meta">由 ${esc(task.completedByName || '执行人员')} 于 ${fmtDateTime(task.completedAt)} 标记完成，系统已停止提醒。</div>
      </div>`
    : '';

  const feedbacksHtml = feedbacks.length
    ? `<div class="feedback-list">${feedbacks.map(feedbackItemHtml).join('')}</div>`
    : `<p class="empty-hint">${open ? '暂无反馈记录。执行人员可随时提交进展反馈。' : '完成时未填写附加反馈。'}</p>`;

  return `<div class="drawer-head">
      <div class="drawer-head-main">
        <div class="drawer-tags">
          <span class="status-pill st-${view.cls}">${esc(view.label)}</span>
          <span class="imp imp-${task.importance}">重要性 ${IMP_LABEL[task.importance] || ''}</span>
        </div>
        <h2>${esc(task.title)}</h2>
      </div>
      <button type="button" class="icon-btn" data-action="close" aria-label="关闭详情">${ICONS.x}</button>
    </div>
    <div class="drawer-body">
      ${infoHtml}
      <section class="drawer-section">
        <h3 class="section-title">任务说明</h3>
        ${descHtml}
      </section>
      <section class="drawer-section">
        <h3 class="section-title">提醒记录 <span class="count-chip">${task.reminderCount} 次</span></h3>
        ${remindersHtml}
      </section>
      <section class="drawer-section">
        <h3 class="section-title">反馈与完成记录</h3>
        ${doneBox}
        ${feedbacksHtml}
      </section>
    </div>
    <div class="drawer-foot">${drawerFooterHtml(task)}</div>`;
}

function openDrawer(id) {
  const task = state.tasks.find((t) => t.id === id);
  if (!task) return;
  state.activeTaskId = id;
  const html = drawerBodyHtml(task);
  state.drawerKey = `${Math.floor(Date.now() / 60000)}|${html}`;
  drawerRoot.innerHTML = `<div class="overlay" data-drawer-overlay><aside class="drawer" role="dialog" aria-modal="true" aria-label="任务详情">${html}</aside></div>`;
  updateScrollLock();
  const closeBtn = drawerRoot.querySelector('[data-action="close"]');
  if (closeBtn) closeBtn.focus({ preventScroll: true });
}

function updateDrawer(task) {
  const drawer = drawerRoot.querySelector('.drawer');
  if (!drawer) {
    openDrawer(task.id);
    return;
  }
  const html = drawerBodyHtml(task);
  const key = `${Math.floor(Date.now() / 60000)}|${html}`;
  if (key === state.drawerKey) return;
  state.drawerKey = key;
  const oldBody = drawer.querySelector('.drawer-body');
  const scrollTop = oldBody ? oldBody.scrollTop : 0;
  drawer.innerHTML = html;
  const newBody = drawer.querySelector('.drawer-body');
  if (newBody) newBody.scrollTop = scrollTop;
}

function closeDrawer() {
  const id = state.activeTaskId;
  state.activeTaskId = null;
  state.drawerKey = '';
  drawerRoot.innerHTML = '';
  updateScrollLock();
  if (id) {
    const card = taskList.querySelector(`.task-card[data-id="${id}"]`);
    if (card) card.focus({ preventScroll: true });
  }
}

/* --------------------------------------------------------------------------
   任务操作：新建 / 编辑 / 催办 / 反馈 / 完成 / 删除
   -------------------------------------------------------------------------- */

function openTaskForm(existing = null) {
  if (!state.me || state.me.role !== 'assigner') return;
  const isEdit = !!existing;
  if (isEdit && !existing.canManage) {
    toast('仅任务创建者或管理员可编辑该任务', 'info');
    return;
  }
  const executors = state.users.filter(
    (u) => u.role === 'executor' || (isEdit && u.id === existing.assigneeId)
  );
  if (!isEdit && executors.length === 0) {
    openNotice({
      title: '暂无可分派的执行人员',
      body: '请先在“人员管理”中添加执行人员，再新建督办任务。',
    });
    return;
  }
  if (isEdit && executors.length === 0) {
    openNotice({
      title: '暂无可选执行人员',
      body: '人员列表中已没有可用的执行人员，请先在“人员管理”中添加人员。',
    });
    return;
  }

  const initialDueLocal = toLocalInput(isEdit ? new Date(existing.dueAt) : defaultDueDate());
  const importance = isEdit ? existing.importance : 'medium';
  const assigneeOptions = executors.map((u) => {
    const selected = isEdit && u.id === existing.assigneeId ? ' selected' : '';
    const suffix = u.role !== 'executor' ? '（已非执行人员）' : '';
    return `<option value="${esc(u.id)}"${selected}>${esc(u.name)}${suffix}</option>`;
  }).join('');

  const body = `
    <form id="taskForm" class="form-stack" novalidate>
      <div class="field">
        <label for="tfTitle">督办事项<span class="req">*</span></label>
        <input id="tfTitle" name="title" maxlength="${MAX_TITLE}" autocomplete="off" placeholder="一句话写清楚要办的事项" value="${esc(isEdit ? existing.title : '')}">
      </div>
      <div class="form-grid">
        <div class="field">
          <label for="tfAssignee">执行人员<span class="req">*</span></label>
          <select id="tfAssignee" name="assigneeId">${assigneeOptions}</select>
        </div>
        <div class="field">
          <label for="tfDue">截止时间<span class="req">*</span></label>
          <input id="tfDue" name="dueAt" type="datetime-local" step="60" value="${initialDueLocal}">
        </div>
      </div>
      <div class="field">
        <span class="field-label" id="tfImpLabel">重要性</span>
        <div class="segmented" role="radiogroup" aria-labelledby="tfImpLabel">
          ${['high', 'medium', 'low'].map((level) => `<label>
            <input type="radio" name="importance" value="${level}"${importance === level ? ' checked' : ''}>
            <span class="seg-text">${IMP_LABEL[level]}</span>
          </label>`).join('')}
        </div>
      </div>
      <div class="field">
        <label for="tfTimeNote">时间要求说明<span class="optional">选填</span></label>
        <input id="tfTimeNote" name="timeNote" maxlength="100" autocomplete="off" placeholder="如：每周五下班前报送阶段进展，或阶段性节点要求" value="${esc(isEdit ? existing.timeNote : '')}">
      </div>
      <div class="field">
        <label for="tfDesc">任务说明<span class="optional">选填</span></label>
        <textarea id="tfDesc" name="description" rows="4" maxlength="2000" placeholder="说明任务内容、完成标准和需交付的成果">${esc(isEdit ? existing.description : '')}</textarea>
      </div>
      <p class="form-hint">未完成任务在截止时间前 3 天进入提醒窗口并自动标红；逾期后每天继续提醒，直到标记完成。</p>
      <div class="form-error" hidden></div>
    </form>`;

  const footer = `<button type="button" class="btn btn-outline" data-cancel>取消</button>
    <button type="submit" form="taskForm" class="btn btn-primary" data-submit>${isEdit ? '保存修改' : '创建任务'}</button>`;

  openModal({
    title: isEdit ? '编辑督办任务' : '新建督办',
    size: 'md',
    body,
    footer,
    dismissOnOverlay: false,
    onMount(overlay, close) {
      const form = overlay.querySelector('#taskForm');
      const titleEl = overlay.querySelector('#tfTitle');
      const assigneeEl = overlay.querySelector('#tfAssignee');
      const dueEl = overlay.querySelector('#tfDue');
      const timeNoteEl = overlay.querySelector('#tfTimeNote');
      const descEl = overlay.querySelector('#tfDesc');
      const errBox = overlay.querySelector('.form-error');
      const submitBtn = overlay.querySelector('[data-submit]');

      overlay.querySelector('[data-cancel]').addEventListener('click', close);

      form.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && e.target.tagName === 'INPUT' && e.target.type !== 'radio') {
          e.preventDefault();
          if (!submitBtn.disabled) submitBtn.click();
        }
      });

      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (submitBtn.disabled) return;
        errBox.hidden = true;

        const title = titleEl.value.trim();
        if (!title) {
          showFormError(errBox, '请填写督办事项');
          titleEl.focus();
          return;
        }
        if (!assigneeEl.value) {
          showFormError(errBox, '请选择执行人员');
          assigneeEl.focus();
          return;
        }

        const payload = {
          title,
          assigneeId: assigneeEl.value,
          importance: (form.querySelector('input[name="importance"]:checked') || {}).value || 'medium',
          timeNote: timeNoteEl.value,
          description: descEl.value,
        };

        const dueRaw = dueEl.value;
        const dueChanged = !isEdit || dueRaw !== initialDueLocal;
        if (dueChanged) {
          if (!dueRaw) {
            showFormError(errBox, '请选择截止时间');
            dueEl.focus();
            return;
          }
          const dueDate = new Date(dueRaw);
          if (Number.isNaN(dueDate.getTime())) {
            showFormError(errBox, '截止时间格式不正确');
            dueEl.focus();
            return;
          }
          if (dueDate.getTime() <= Date.now()) {
            showFormError(errBox, '截止时间必须晚于当前时间');
            dueEl.focus();
            return;
          }
          payload.dueAt = dueDate.toISOString();
        }

        setBtnBusy(submitBtn, true, isEdit ? '保存中…' : '创建中…');
        let data;
        try {
          data = await api(isEdit ? `/api/tasks/${existing.id}` : '/api/tasks', {
            method: isEdit ? 'PATCH' : 'POST',
            body: payload,
          });
        } catch (err) {
          setBtnBusy(submitBtn, false);
          if (err.status === 401) return;
          showFormError(errBox, err.message || '保存失败，请稍后重试');
          return;
        }
        setBtnBusy(submitBtn, false);
        close();

        const task = data.task;
        if (!isEdit) {
          state.activeTab = 'all';
          state.query = '';
          searchInput.value = '';
          toast(task && task.reminderCount > 0 ? '督办任务已创建，已进入提醒窗口并自动提醒' : '督办任务已创建', 'success');
        } else {
          const addedReminder = task && task.reminderCount > (existing.reminderCount || 0);
          toast(addedReminder ? '任务已更新，并已触发新的提醒批注' : '任务已更新', 'success');
        }
        await refreshTasks({ notify: false, silent: true });
      });
    },
  });
}

function askRemind(task) {
  if (!task.canManage) return;
  if (task.status !== 'open') {
    toast('任务已完成，无需催办', 'info');
    return;
  }
  const nextCount = (task.reminderCount || 0) + 1;
  const nextLevel = toneLevelFor(nextCount);
  openConfirm({
    title: '催办任务',
    confirmText: '确认催办',
    confirmClass: 'btn-urgent',
    body: `将向 <strong>${esc(task.assigneeName)}</strong> 发送关于「${esc(task.title)}」的第 <strong>${nextCount}</strong> 次提醒。
      <div class="callout"><span class="tone-badge tone-${nextLevel}">${TONE_LABELS[nextLevel]}</span><span>提醒次数越多，批注语气自动加重。本次批注不会改变任务状态或截止时间。</span></div>`,
    async onConfirm() {
      let data;
      try {
        data = await api(`/api/tasks/${task.id}/remind`, { method: 'POST' });
      } catch (err) {
        refreshTasks({ notify: false, silent: true });
        throw err;
      }
      const r = data.reminder || {};
      toast(`已催办：第 ${r.count || nextCount} 次提醒（${r.levelLabel || TONE_LABELS[nextLevel]}）`, 'success');
      await refreshTasks({ notify: false, silent: true });
    },
  });
}

function openFeedbackModal(task) {
  if (!state.me || state.me.role !== 'executor' || task.assigneeId !== state.me.id) return;
  if (task.status !== 'open') {
    toast('任务已完成，不能再提交新的反馈', 'info');
    return;
  }
  openModal({
    title: '提交进展反馈',
    size: 'md',
    dismissOnOverlay: false,
    body: `<div class="readonly-box">${esc(task.title)}</div>
      <div class="field">
        <label for="fbContent">反馈内容<span class="req">*</span></label>
        <textarea id="fbContent" rows="5" maxlength="1000" placeholder="请填写当前进展、已采取的措施、存在问题或下一步计划"></textarea>
        <p class="form-hint">反馈会即时出现在任务详情中，安排人员可以查看。</p>
      </div>
      <div class="form-error" hidden></div>`,
    footer: `<button type="button" class="btn btn-outline" data-cancel>取消</button><button type="button" class="btn btn-primary" data-submit>提交反馈</button>`,
    onMount(overlay, close) {
      const input = overlay.querySelector('#fbContent');
      const errBox = overlay.querySelector('.form-error');
      const submitBtn = overlay.querySelector('[data-submit]');
      overlay.querySelector('[data-cancel]').addEventListener('click', close);

      const submit = async () => {
        if (submitBtn.disabled) return;
        errBox.hidden = true;
        const content = input.value.trim();
        if (!content) {
          showFormError(errBox, '请填写反馈内容');
          input.focus();
          return;
        }
        setBtnBusy(submitBtn, true, '提交中…');
        try {
          await api(`/api/tasks/${task.id}/feedback`, { method: 'POST', body: { content } });
        } catch (err) {
          setBtnBusy(submitBtn, false);
          if (err.status === 401) return;
          showFormError(errBox, err.message || '提交失败，请稍后重试');
          return;
        }
        setBtnBusy(submitBtn, false);
        close();
        toast('反馈已提交', 'success');
        await refreshTasks({ notify: false, silent: true });
      };

      submitBtn.addEventListener('click', submit);
      input.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
          e.preventDefault();
          submit();
        }
      });
    },
  });
}

function openCompleteModal(task) {
  if (!state.me || state.me.role !== 'executor' || task.assigneeId !== state.me.id) return;
  if (task.status !== 'open') {
    toast('任务已完成，请勿重复操作', 'info');
    return;
  }
  openModal({
    title: '标记任务完成',
    size: 'md',
    dismissOnOverlay: false,
    body: `<div class="readonly-box">${esc(task.title)}</div>
      <div class="field">
        <label for="doneFeedback">完成反馈<span class="optional">选填</span></label>
        <textarea id="doneFeedback" rows="4" maxlength="1000" placeholder="可填写办理结果、完成情况或需要说明的事项"></textarea>
        <p class="form-hint">填写后会作为“完成反馈”记入反馈与完成记录。</p>
      </div>
      <div class="callout green"><span>标记完成后，任务将变为绿色“已完成”状态，并停止所有自动提醒；该操作不可撤销。</span></div>
      <div class="form-error" hidden></div>`,
    footer: `<button type="button" class="btn btn-outline" data-cancel>取消</button><button type="button" class="btn btn-success" data-submit>${ICONS.check}确认完成</button>`,
    onMount(overlay, close) {
      const input = overlay.querySelector('#doneFeedback');
      const errBox = overlay.querySelector('.form-error');
      const submitBtn = overlay.querySelector('[data-submit]');
      overlay.querySelector('[data-cancel]').addEventListener('click', close);

      submitBtn.addEventListener('click', async () => {
        if (submitBtn.disabled) return;
        errBox.hidden = true;
        setBtnBusy(submitBtn, true, '处理中…');
        try {
          await api(`/api/tasks/${task.id}/complete`, {
            method: 'POST',
            body: { feedback: input.value.trim() },
          });
        } catch (err) {
          setBtnBusy(submitBtn, false);
          if (err.status === 401) return;
          showFormError(errBox, err.message || '操作失败，请稍后重试');
          refreshTasks({ notify: false, silent: true });
          return;
        }
        setBtnBusy(submitBtn, false);
        close();
        toast('任务已完成，提醒已停止', 'success');
        await refreshTasks({ notify: false, silent: true });
      });
    },
  });
}

function askDeleteTask(task) {
  if (!task.canManage) return;
  openConfirm({
    title: '删除督办任务',
    confirmText: '确认删除',
    confirmClass: 'btn-danger',
    body: `确定删除督办任务「<strong>${esc(task.title)}</strong>」吗？
      <div class="callout warn"><span>删除后无法恢复，该任务的所有提醒批注、反馈和完成记录也会一并删除。</span></div>`,
    async onConfirm() {
      await api(`/api/tasks/${task.id}`, { method: 'DELETE' });
      if (state.activeTaskId === task.id) closeDrawer();
      toast('任务已删除', 'success');
      await refreshTasks({ notify: false, silent: true });
    },
  });
}

function askRemoveDemo() {
  if (!state.me || state.me.role !== 'assigner') return;
  const demoCount = state.tasks.filter((t) => t.demo).length;
  if (!demoCount) return;
  openConfirm({
    title: '移除示例任务',
    confirmText: '移除示例',
    confirmClass: 'btn-danger',
    body: `将删除当前全部 <strong>${demoCount}</strong> 条示例任务，以及它们的提醒与反馈记录。
      <div class="callout"><span>仅移除带“示例”标记的任务，不影响您自行创建和办理的督办事项。</span></div>`,
    async onConfirm() {
      const data = await api('/api/demo/remove', { method: 'POST' });
      toast(`已移除 ${data.removed || demoCount} 条示例任务`, 'success');
      await refreshTasks({ notify: false, silent: true });
    },
  });
}

function handleTaskAction(action, task) {
  if (action === 'edit') openTaskForm(task);
  else if (action === 'remind') askRemind(task);
  else if (action === 'feedback') openFeedbackModal(task);
  else if (action === 'complete') openCompleteModal(task);
  else if (action === 'delete') askDeleteTask(task);
  else if (action === 'view') openDrawer(task.id);
}

/* --------------------------------------------------------------------------
   人员管理 / 修改密码
   -------------------------------------------------------------------------- */

function peopleListHtml() {
  if (!state.users.length) return '<p class="empty-hint">暂无人员。</p>';
  return `<div class="people-list">${state.users.map((u) => `
    <div class="person-row ${u.role === 'assigner' ? 'assigner' : ''}">
      <span class="person-avatar">${esc(Array.from(u.name || '')[0] || '—')}</span>
      <div class="person-info">
        <div class="person-name-line">
          <span class="person-name">${esc(u.name)}</span>
          ${u.id === state.me.id ? '<span class="person-you">当前账号</span>' : ''}
        </div>
        <div class="person-meta"><span class="role-pill ${u.role === 'executor' ? 'executor' : ''}">${ROLE_LABEL[u.role] || u.role}</span>账号：${esc(u.username)}</div>
      </div>
      ${u.id !== state.me.id && state.me.username === 'sun' ? `<button type="button" class="btn btn-sm btn-outline" data-reset-id="${esc(u.id)}">重置密码</button>
        <button type="button" class="btn btn-sm btn-ghost btn-ghost-danger" data-delete-id="${esc(u.id)}">删除</button>` : ''}
      ${u.id !== state.me.id && state.me.username !== 'sun' ? `<button type="button" class="btn btn-sm btn-outline" data-reset-id="${esc(u.id)}">重置密码</button>` : ''}
    </div>`).join('')}</div>`;
}

async function openPeopleModal() {
  if (!state.me || state.me.role !== 'assigner') return;
  try {
    await loadUsers();
  } catch (err) {
    if (err.status !== 401) toast(err.message, 'error', 5000);
    return;
  }

  openModal({
    title: '人员管理',
    size: 'lg',
    body: `<div class="section-subtitle">人员列表</div>
      <div class="people-list-wrap">${peopleListHtml()}</div>
      <div class="section-subtitle">添加人员</div>
      <form id="addPersonForm" class="add-person-form" novalidate>
        <div class="form-grid">
          <div class="field">
            <label for="npName">姓名<span class="req">*</span></label>
            <input id="npName" maxlength="20" autocomplete="off" placeholder="真实姓名">
          </div>
          <div class="field">
            <label for="npRole">角色</label>
            <select id="npRole">
              <option value="executor">执行人员</option>
              <option value="assigner">安排人员</option>
            </select>
          </div>
        </div>
        <div class="form-grid">
          <div class="field">
            <label for="npUsername">登录账号<span class="req">*</span></label>
            <input id="npUsername" maxlength="20" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="3-20 位字母、数字或下划线">
          </div>
          <div class="field">
            <label for="npPassword">初始密码<span class="req">*</span></label>
            <input id="npPassword" type="password" maxlength="64" autocomplete="new-password" placeholder="6-64 位">
          </div>
        </div>
        <p class="form-hint">安排人员可创建、编辑、分派、催办和删除任务；执行人员只能查看并办理分派给自己的任务。</p>
        <div class="form-error" hidden></div>
        <div><button type="submit" class="btn btn-primary" data-add-submit>${ICONS.plus}添加人员</button></div>
      </form>`,
    footer: '<button type="button" class="btn btn-outline" data-close>关闭</button>',
    dismissOnOverlay: false,
    onMount(overlay, close) {
      const listWrap = overlay.querySelector('.people-list-wrap');
      const form = overlay.querySelector('#addPersonForm');
      const nameEl = overlay.querySelector('#npName');
      const roleEl = overlay.querySelector('#npRole');
      const usernameEl = overlay.querySelector('#npUsername');
      const passwordEl = overlay.querySelector('#npPassword');
      const errBox = overlay.querySelector('.form-error');
      const submitBtn = overlay.querySelector('[data-add-submit]');

      overlay.querySelector('[data-close]').addEventListener('click', close);

      overlay.addEventListener('click', (e) => {
        const resetBtn = e.target.closest('[data-reset-id]');
        if (resetBtn) {
          const target = state.users.find((u) => u.id === resetBtn.dataset.resetId);
          if (target) openResetPasswordModal(target);
          return;
        }
        const delBtn = e.target.closest('[data-delete-id]');
        if (delBtn) {
          const target = state.users.find((u) => u.id === delBtn.dataset.deleteId);
          if (target) askDeleteUser(target, () => { listWrap.innerHTML = peopleListHtml(); });
        }
      });

      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (submitBtn.disabled) return;
        errBox.hidden = true;

        const name = nameEl.value.trim();
        const username = usernameEl.value.trim().toLowerCase();
        const password = passwordEl.value;
        const role = roleEl.value;

        if (!name) {
          showFormError(errBox, '请填写姓名');
          nameEl.focus();
          return;
        }
        if (!/^[a-z0-9_]{3,20}$/.test(username)) {
          showFormError(errBox, '登录账号需为 3-20 位字母、数字或下划线');
          usernameEl.focus();
          return;
        }
        if (password.length < 6 || password.length > 64) {
          showFormError(errBox, '初始密码长度需为 6-64 位');
          passwordEl.focus();
          return;
        }

        setBtnBusy(submitBtn, true, '添加中…');
        let data;
        try {
          data = await api('/api/users', {
            method: 'POST',
            body: { name, username, password, role },
          });
        } catch (err) {
          setBtnBusy(submitBtn, false);
          if (err.status === 401) return;
          showFormError(errBox, err.message || '添加失败，请稍后重试');
          return;
        }
        setBtnBusy(submitBtn, false);

        state.users.push(data.user);
        sortUsers(state.users);
        listWrap.innerHTML = peopleListHtml();
        form.reset();
        toast(`已添加人员：${data.user.name}（${ROLE_LABEL[data.user.role] || data.user.role}）`, 'success');
        nameEl.focus();
      });
    },
  });
}

function askDeleteUser(target, onDone) {
  if (!state.me || state.me.username !== 'sun') {
    toast('仅管理员可删除人员', 'info');
    return;
  }
  if (target.username === 'sun') {
    toast('管理员账号不能删除', 'info');
    return;
  }
  openConfirm({
    title: '删除人员',
    confirmText: '确认删除',
    confirmClass: 'btn-danger',
    body: `确定删除人员「<strong>${esc(target.name)}</strong>」（账号：${esc(target.username)}）吗？
      <div class="callout warn"><span>删除后该账号无法登录；若其名下有未完成任务，请先在任务详情里改派执行人员；已完成任务的历史记录会保留，执行人显示为“未知人员”。</span></div>`,
    async onConfirm() {
      try {
        await api(`/api/users/${target.id}`, { method: 'DELETE' });
      } catch (err) {
        if (err.status === 401) return;
        toast(err.message || '删除失败，请稍后重试', 'error', 5000);
        throw err;
      }
      state.users = state.users.filter((u) => u.id !== target.id);
      sortUsers(state.users);
      toast(`已删除人员：${target.name}`, 'success');
      if (typeof onDone === 'function') onDone();
    },
  });
}

function openResetPasswordModal(target) {
  if (!state.me || state.me.role !== 'assigner') return;
  openModal({
    title: `重置密码 · ${target.name}`,
    size: 'sm',
    dismissOnOverlay: false,
    body: `<div class="readonly-box">${esc(target.name)}（账号：${esc(target.username)}）</div>
      <div class="field">
        <label for="rpPassword">新密码<span class="req">*</span></label>
        <input id="rpPassword" type="password" maxlength="64" autocomplete="new-password" placeholder="6-64 位">
        <p class="form-hint">重置后请将新密码告知本人，并提醒其登录后及时修改。</p>
      </div>
      <div class="form-error" hidden></div>`,
    footer: '<button type="button" class="btn btn-outline" data-cancel>取消</button><button type="button" class="btn btn-primary" data-submit>确认重置</button>',
    onMount(overlay, close) {
      const input = overlay.querySelector('#rpPassword');
      const errBox = overlay.querySelector('.form-error');
      const submitBtn = overlay.querySelector('[data-submit]');
      overlay.querySelector('[data-cancel]').addEventListener('click', close);

      submitBtn.addEventListener('click', async () => {
        if (submitBtn.disabled) return;
        errBox.hidden = true;
        const password = input.value;
        if (password.length < 6 || password.length > 64) {
          showFormError(errBox, '新密码长度需为 6-64 位');
          input.focus();
          return;
        }
        setBtnBusy(submitBtn, true, '重置中…');
        try {
          await api(`/api/users/${target.id}`, { method: 'PATCH', body: { password } });
        } catch (err) {
          setBtnBusy(submitBtn, false);
          if (err.status === 401) return;
          showFormError(errBox, err.message || '重置失败，请稍后重试');
          return;
        }
        setBtnBusy(submitBtn, false);
        close();
        toast(`已重置 ${target.name} 的密码`, 'success');
      });
    },
  });
}

function openChangePasswordModal() {
  if (!state.me) return;
  openModal({
    title: '修改密码',
    size: 'sm',
    dismissOnOverlay: false,
    body: `<div class="form-stack">
        <div class="field">
          <label for="cpOld">原密码<span class="req">*</span></label>
          <input id="cpOld" type="password" maxlength="64" autocomplete="current-password" placeholder="请输入当前密码">
        </div>
        <div class="field">
          <label for="cpNew">新密码<span class="req">*</span></label>
          <input id="cpNew" type="password" maxlength="64" autocomplete="new-password" placeholder="6-64 位">
        </div>
        <div class="field">
          <label for="cpConfirm">确认新密码<span class="req">*</span></label>
          <input id="cpConfirm" type="password" maxlength="64" autocomplete="new-password" placeholder="请再次输入新密码">
        </div>
        <p class="form-hint">修改后，其他设备上的登录会失效，需要重新登录。</p>
        <div class="form-error" hidden></div>
      </div>`,
    footer: '<button type="button" class="btn btn-outline" data-cancel>取消</button><button type="button" class="btn btn-primary" data-submit>保存新密码</button>',
    onMount(overlay, close) {
      const oldEl = overlay.querySelector('#cpOld');
      const newEl = overlay.querySelector('#cpNew');
      const confirmEl = overlay.querySelector('#cpConfirm');
      const errBox = overlay.querySelector('.form-error');
      const submitBtn = overlay.querySelector('[data-submit]');
      overlay.querySelector('[data-cancel]').addEventListener('click', close);

      submitBtn.addEventListener('click', async () => {
        if (submitBtn.disabled) return;
        errBox.hidden = true;
        const oldPassword = oldEl.value;
        const newPassword = newEl.value;
        if (!oldPassword) {
          showFormError(errBox, '请输入原密码');
          oldEl.focus();
          return;
        }
        if (newPassword.length < 6 || newPassword.length > 64) {
          showFormError(errBox, '新密码长度需为 6-64 位');
          newEl.focus();
          return;
        }
        if (newPassword !== confirmEl.value) {
          showFormError(errBox, '两次输入的新密码不一致');
          confirmEl.focus();
          return;
        }
        if (newPassword === oldPassword) {
          showFormError(errBox, '新密码不能与原密码相同');
          newEl.focus();
          return;
        }
        setBtnBusy(submitBtn, true, '保存中…');
        try {
          await api('/api/me/password', { method: 'POST', body: { oldPassword, newPassword } });
        } catch (err) {
          setBtnBusy(submitBtn, false);
          if (err.status === 401) return;
          showFormError(errBox, err.message || '修改失败，请稍后重试');
          return;
        }
        setBtnBusy(submitBtn, false);
        close();
        toast('密码已修改', 'success');
      });
    },
  });
}

/* --------------------------------------------------------------------------
   事件绑定
   -------------------------------------------------------------------------- */

function handleTaskListClick(e) {
  const emptyBtn = e.target.closest('[data-empty-action]');
  if (emptyBtn) {
    const action = emptyBtn.dataset.emptyAction;
    if (action === 'new') openTaskForm(null);
    else if (action === 'reset-filters') {
      state.activeTab = 'all';
      state.query = '';
      searchInput.value = '';
      renderTabs();
      renderList();
    } else {
      refreshTasks({ notify: false });
    }
    return;
  }

  const card = e.target.closest('.task-card');
  if (!card) return;
  const task = state.tasks.find((t) => t.id === card.dataset.id);
  if (!task) return;
  const actionBtn = e.target.closest('button[data-act]');
  if (actionBtn) {
    e.stopPropagation();
    handleTaskAction(actionBtn.dataset.act, task);
    return;
  }
  openDrawer(task.id);
}

function bindEvents() {
  loginForm.addEventListener('submit', handleLoginSubmit);
  loginUsername.addEventListener('input', hideLoginError);
  loginPassword.addEventListener('input', hideLoginError);

  btnUsers.addEventListener('click', openPeopleModal);
  btnPassword.addEventListener('click', openChangePasswordModal);
  btnLogout.addEventListener('click', handleLogout);
  btnNewTask.addEventListener('click', () => openTaskForm(null));

  searchInput.addEventListener('input', () => {
    state.query = searchInput.value;
    renderList();
  });

  tabsEl.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-tab]');
    if (!btn) return;
    state.activeTab = btn.dataset.tab;
    renderTabs();
    renderList();
  });

  demoBanner.addEventListener('click', (e) => {
    if (e.target.closest('[data-demo-remove]')) askRemoveDemo();
  });

  taskList.addEventListener('click', handleTaskListClick);
  taskList.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const card = e.target.closest('.task-card');
    if (!card || e.target !== card) return;
    e.preventDefault();
    openDrawer(card.dataset.id);
  });

  drawerRoot.addEventListener('click', (e) => {
    if (e.target.matches('[data-drawer-overlay]')) {
      closeDrawer();
      return;
    }
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    if (btn.dataset.action === 'close') {
      closeDrawer();
      return;
    }
    const task = state.tasks.find((t) => t.id === state.activeTaskId);
    if (!task) return;
    handleTaskAction(btn.dataset.action, task);
  });

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (modalStack.length) {
      e.preventDefault();
      closeModal(modalStack[modalStack.length - 1].overlay);
    } else if (state.activeTaskId) {
      e.preventDefault();
      closeDrawer();
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && state.me) refreshTasks({ notify: true, silent: true });
  });
}

/* --------------------------------------------------------------------------
   启动
   -------------------------------------------------------------------------- */

async function init() {
  bindEvents();
  if (state.token) {
    try {
      const data = await api('/api/me');
      await enterApp(data.user);
      return;
    } catch (err) {
      if (err.status !== 401) {
        state.token = '';
        storageRemove('duban_token');
        toast(err.message || '自动登录失败，请重新登录', 'error', 5000);
      }
    }
  }
  showLoginView();
}

init();
