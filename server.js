'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const {
  HOUR,
  DAY,
  REMIND_BEFORE_MS,
  toneLevel,
  toneLabelForCount,
  formatDue,
  describeTimeState,
  buildReminderMessage,
  autoStageIndexAt,
  nextAutoAtFor,
} = require('./lib/reminders');

const PORT = Number(process.env.PORT) || 3210;
const HOST = process.env.HOST || '0.0.0.0';
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');
const PUBLIC_DIR = path.join(__dirname, 'public');

const TICK_MS = 15 * 1000;
const SESSION_TTL = 7 * DAY;
const MAX_BODY = 1024 * 1024;
const MAX_TITLE = 80;
const MAX_DESC = 2000;
const MAX_NOTE = 100;
const MAX_FEEDBACK = 1000;

const ROLES = ['assigner', 'executor'];
const IMPORTANCE = ['high', 'medium', 'low'];
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

/* ------------------------------------------------------------------ */
/* 基础工具                                                            */
/* ------------------------------------------------------------------ */

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

const iso = (ms) => new Date(ms).toISOString();

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const derived = crypto.scryptSync(password, salt, 32).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

function verifyPassword(password, stored) {
  try {
    const [scheme, salt, hash] = String(stored).split('$');
    if (scheme !== 'scrypt' || !salt || !hash) return false;
    const derived = crypto.scryptSync(password, salt, 32);
    const expected = Buffer.from(hash, 'hex');
    return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

function normalizeTask(task) {
  if (!Array.isArray(task.reminders)) task.reminders = [];
  if (!Array.isArray(task.feedbacks)) task.feedbacks = [];
  if (!Number.isInteger(task.autoStageIndex)) task.autoStageIndex = -1;
  if (typeof task.timeNote !== 'string') task.timeNote = '';
  if (typeof task.description !== 'string') task.description = '';
  return task;
}

/* ------------------------------------------------------------------ */
/* 数据：JSON 文件持久化                                               */
/* ------------------------------------------------------------------ */

function writeDbData(data) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const json = JSON.stringify(data, null, 2);
  const tmp = `${DB_FILE}.tmp`;
  try {
    fs.writeFileSync(tmp, json, 'utf8');
    fs.renameSync(tmp, DB_FILE);
  } catch {
    // Windows 下偶发重命名被占用时退化为直接写入
    fs.writeFileSync(DB_FILE, json, 'utf8');
  }
}

function seedDb() {
  const now = Date.now();
  const makeUser = (name, username, role) => ({
    id: crypto.randomUUID(),
    name,
    username,
    role,
    passwordHash: hashPassword('123456'),
    createdAt: iso(now),
  });

  const zhang = makeUser('张建国', 'zhang', 'assigner');
  const li = makeUser('李强', 'li', 'executor');
  const wang = makeUser('王芳', 'wang', 'executor');
  const zhao = makeUser('赵敏', 'zhao', 'executor');
  const users = [zhang, li, wang, zhao];
  const tasks = [];

  const makeTask = ({ title, description, timeNote, importance, assignee, dueMs, createdAtMs }) => {
    const task = normalizeTask({
      id: crypto.randomUUID(),
      title,
      description,
      timeNote,
      importance,
      assigneeId: assignee.id,
      createdBy: zhang.id,
      dueAt: iso(dueMs),
      createdAt: iso(createdAtMs),
      status: 'open',
      completedAt: null,
      completedBy: null,
      feedbacks: [],
      reminders: [],
      autoStageIndex: -1,
      demo: true,
    });
    tasks.push(task);
    return task;
  };

  const seedReminder = (task, assignee, atMs, source, actorName) => {
    const count = task.reminders.length + 1;
    const level = toneLevel(count);
    const dueMs = Date.parse(task.dueAt);
    task.reminders.push({
      id: crypto.randomUUID(),
      at: iso(atMs),
      count,
      level,
      levelLabel: toneLabelForCount(count),
      source,
      by: source === 'manual' ? actorName : '系统自动',
      message: buildReminderMessage(level, {
        assigneeName: assignee.name,
        title: task.title,
        dueText: formatDue(task.dueAt),
        timeState: describeTimeState(dueMs, atMs),
      }),
    });
  };

  // 示例 1：已逾期 2 天多，已多次提醒，语气升级到“严肃催办”
  const t1Due = now - 2 * DAY - 4 * HOUR;
  const t1 = makeTask({
    title: '岁末安全隐患排查整改',
    description:
      '对阳极组装车间吊具、钢丝绳、配电箱及消防通道开展专项排查，形成隐患清单，明确责任人和整改时限，逐项闭环销号。',
    timeNote: '每日班前会通报整改进度',
    importance: 'high',
    assignee: li,
    dueMs: t1Due,
    createdAtMs: now - 8 * DAY,
  });
  seedReminder(t1, li, t1Due - 3 * DAY, 'auto');
  seedReminder(t1, li, t1Due - DAY, 'auto');
  seedReminder(t1, li, t1Due - 3 * HOUR, 'manual', zhang.name);
  seedReminder(t1, li, t1Due + DAY, 'auto');
  t1.autoStageIndex = autoStageIndexAt(t1Due, now);

  // 示例 2：已进入截止前 3 天提醒窗口
  const t2Due = now + 1 * DAY + 12 * HOUR;
  const t2 = makeTask({
    title: '党支部标准化建设资料归档',
    description:
      '按照支部标准化规范化建设要求，整理本年度“三会一课”、主题党日、党员教育管理等资料，分类装订并建立目录索引。',
    timeNote: '本周内完成归档并备查',
    importance: 'medium',
    assignee: wang,
    dueMs: t2Due,
    createdAtMs: now - 2 * DAY,
  });
  seedReminder(t2, wang, t2Due - 3 * DAY, 'auto');
  t2.autoStageIndex = autoStageIndexAt(t2Due, now);

  // 示例 3：正常推进，尚未进入提醒窗口
  makeTask({
    title: '冬季设备防冻保温检查',
    description:
      '对分厂所辖设备、管路、阀门及室外仪表防冻保温措施进行逐项检查，发现问题登记造册并及时报修。',
    timeNote: '下周三前完成首轮检查',
    importance: 'medium',
    assignee: zhao,
    dueMs: now + 6 * DAY,
    createdAtMs: now - DAY,
  });

  // 示例 4：已完成并留下完成记录与反馈
  const t4Due = now + 2 * DAY;
  const t4Created = now - 4 * DAY;
  const t4Done = now - DAY;
  const t4 = makeTask({
    title: '月度安全生产例会纪要报送',
    description:
      '整理本月安全生产例会会议纪要，明确议定事项、责任人和完成时限，经审核后报送分厂。',
    timeNote: '会后 3 个工作日内报送',
    importance: 'low',
    assignee: li,
    dueMs: t4Due,
    createdAtMs: t4Created,
  });
  t4.status = 'done';
  t4.completedAt = iso(t4Done);
  t4.completedBy = li.id;
  t4.feedbacks.push({
    id: crypto.randomUUID(),
    at: iso(t4Done),
    byId: li.id,
    byName: li.name,
    kind: 'completion',
    content: '会议纪要已完成整理并经审核，已按时间要求报送分厂。',
  });

  return {
    meta: { version: 1, createdAt: iso(now), hasDemo: true },
    users,
    tasks,
  };
}

function loadDb() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(DB_FILE)) {
    const seeded = seedDb();
    seeded.sessions = [];
    writeDbData(seeded);
    return seeded;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    if (!parsed || !Array.isArray(parsed.users) || !Array.isArray(parsed.tasks)) {
      throw new Error('invalid schema');
    }
    parsed.tasks.forEach(normalizeTask);
    if (!parsed.meta) parsed.meta = { version: 1 };
    if (!Array.isArray(parsed.sessions)) parsed.sessions = [];
    return parsed;
  } catch {
    const backup = `${DB_FILE}.corrupt-${Date.now()}`;
    try {
      fs.renameSync(DB_FILE, backup);
    } catch {
      /* ignore */
    }
    console.error(`[warn] 数据文件无法读取，已备份到 ${backup} 并重新初始化。`);
    const seeded = seedDb();
    writeDbData(seeded);
    return seeded;
  }
}

let db = loadDb();

function saveDb() {
  writeDbData(db);
}

/* ------------------------------------------------------------------ */
/* 会话与权限                                                          */
/* ------------------------------------------------------------------ */

// 会话持久化在数据文件中：云端重启或多实例转发时登录态不丢失
function pruneSessions(now = Date.now()) {
  if (!Array.isArray(db.sessions)) db.sessions = [];
  db.sessions = db.sessions.filter((s) => s && s.expiresAt > now);
}

function findSession(token) {
  if (!Array.isArray(db.sessions)) db.sessions = [];
  return db.sessions.find((s) => s.token === token) || null;
}

function dropSessionsOf(userId, keepToken = null) {
  db.sessions = (db.sessions || []).filter((s) => s.userId !== userId || s.token === keepToken);
}

function getBearerToken(req) {
  const header = req.headers.authorization || '';
  const match = /^Bearer\s+([a-f0-9]{64})$/i.exec(header);
  if (match) return match[1];
  const alt = req.headers['x-auth-token'];
  if (typeof alt === 'string' && /^[a-f0-9]{64}$/i.test(alt.trim())) return alt.trim();
  return null;
}

const LOGIN_MAX_FAILS = 5;
const LOGIN_LOCK_MS = 10 * 60 * 1000;
const loginFailures = new Map(); // username -> { count, lockedUntil, lastAt }

function loginLockRemaining(username) {
  const rec = loginFailures.get(username);
  if (!rec) return 0;
  const now = Date.now();
  if (rec.lockedUntil) {
    if (rec.lockedUntil > now) return rec.lockedUntil - now;
    loginFailures.delete(username);
  }
  return 0;
}

function recordLoginFailure(username) {
  const now = Date.now();
  const rec = loginFailures.get(username) || { count: 0, lockedUntil: 0, lastAt: now };
  if (rec.lockedUntil && rec.lockedUntil <= now) {
    rec.count = 0;
    rec.lockedUntil = 0;
  }
  rec.count += 1;
  rec.lastAt = now;
  if (rec.count >= LOGIN_MAX_FAILS) rec.lockedUntil = now + LOGIN_LOCK_MS;
  loginFailures.set(username, rec);
  if (loginFailures.size > 500) {
    for (const [key, item] of loginFailures) {
      if (item.lockedUntil <= now && now - item.lastAt > LOGIN_LOCK_MS) loginFailures.delete(key);
    }
  }
  return LOGIN_MAX_FAILS - rec.count;
}

function authenticate(req) {
  const token = getBearerToken(req);
  if (!token) return null;
  const session = findSession(token);
  if (!session) return null;
  if (session.expiresAt < Date.now()) {
    db.sessions = db.sessions.filter((s) => s.token !== token);
    saveDb();
    return null;
  }
  const user = db.users.find((u) => u.id === session.userId);
  if (!user) {
    db.sessions = db.sessions.filter((s) => s.token !== token);
    saveDb();
    return null;
  }
  session.expiresAt = Date.now() + SESSION_TTL;
  return { user, token };
}

function requireAssigner(user) {
  if (user.role !== 'assigner') throw httpError(403, '仅安排人员可执行此操作');
}

// 仅孙（sun）账号为管理员，可查看与管理全部任务
function isAdmin(user) {
  return !!(user && user.username === 'sun');
}

// 任务可见范围：管理员全部；其他安排人员仅自己创建/安排的；执行人员仅分派给自己的
function canAccessTask(user, task) {
  if (!user || !task) return false;
  if (isAdmin(user)) return true;
  if (user.role === 'assigner') return task.createdBy === user.id;
  if (user.role === 'executor') return task.assigneeId === user.id;
  return false;
}

// 任务管理权限（编辑/删除/催办）：管理员或创建该任务的安排人员
function canManageTask(user, task) {
  if (!user || !task) return false;
  if (isAdmin(user)) return true;
  if (user.role !== 'assigner') return false;
  return task.createdBy === user.id;
}

function requireManageable(user, task) {
  requireAssigner(user);
  if (!canManageTask(user, task)) throw httpError(403, '无权管理该任务：仅任务创建者或管理员可操作');
}

function publicUser(user) {
  return {
    id: user.id,
    name: user.name,
    username: user.username,
    role: user.role,
    createdAt: user.createdAt,
  };
}

/* ------------------------------------------------------------------ */
/* 提醒引擎                                                            */
/* ------------------------------------------------------------------ */

function addReminder(task, source, actor, now) {
  const assignee = db.users.find((u) => u.id === task.assigneeId);
  const assigneeName = assignee ? assignee.name : '执行人员';
  const count = task.reminders.length + 1;
  const level = toneLevel(count);
  const dueMs = Date.parse(task.dueAt);
  const reminder = {
    id: crypto.randomUUID(),
    at: iso(now),
    count,
    level,
    levelLabel: toneLabelForCount(count),
    source,
    by: source === 'manual' && actor ? actor.name : '系统自动',
    message: buildReminderMessage(level, {
      assigneeName,
      title: task.title,
      dueText: formatDue(task.dueAt),
      timeState: describeTimeState(dueMs, now),
    }),
  };
  task.reminders.push(reminder);
  return reminder;
}

/**
 * 自动提醒：进入窗口（截止前 3 天）提醒一次，截止前 1 天再提醒，
 * 到期时提醒，逾期后每天提醒一次，直至完成。
 * 每个检查周期最多补发一条，避免服务重启后集中刷屏。
 */
function runAutoReminders(now = Date.now()) {
  let changed = false;
  for (const task of db.tasks) {
    if (task.status !== 'open') continue;
    const dueMs = Date.parse(task.dueAt);
    const reached = autoStageIndexAt(dueMs, now);
    const current = Number.isInteger(task.autoStageIndex) ? task.autoStageIndex : -1;
    if (reached > current) {
      task.autoStageIndex = reached;
      addReminder(task, 'auto', null, now);
      changed = true;
    }
  }
  if (changed) saveDb();
  return changed;
}

function publicTask(task, user) {
  const now = Date.now();
  const dueMs = Date.parse(task.dueAt);
  const done = task.status === 'done';
  const assignee = db.users.find((u) => u.id === task.assigneeId);
  const creator = db.users.find((u) => u.id === task.createdBy);
  const completer = task.completedBy ? db.users.find((u) => u.id === task.completedBy) : null;
  const stageIndex = Number.isInteger(task.autoStageIndex) ? task.autoStageIndex : -1;
  return {
    id: task.id,
    title: task.title,
    description: task.description || '',
    timeNote: task.timeNote || '',
    importance: task.importance,
    assigneeId: task.assigneeId,
    assigneeName: assignee ? assignee.name : '未知人员',
    createdBy: task.createdBy,
    creatorName: creator ? creator.name : '未知人员',
    dueAt: task.dueAt,
    createdAt: task.createdAt,
    status: task.status,
    completedAt: task.completedAt || null,
    completedBy: task.completedBy || null,
    completedByName: completer ? completer.name : null,
    feedbacks: task.feedbacks,
    reminders: task.reminders,
    reminderCount: task.reminders.length,
    alert: !done && now >= dueMs - REMIND_BEFORE_MS,
    overdue: !done && now >= dueMs,
    nextAutoAt: done ? null : iso(nextAutoAtFor(dueMs, stageIndex)),
    demo: !!task.demo,
    canView: canAccessTask(user, task),
    canManage: canManageTask(user, task),
  };
}

/* ------------------------------------------------------------------ */
/* 输入校验                                                            */
/* ------------------------------------------------------------------ */

function cleanTitle(value) {
  if (typeof value !== 'string') throw httpError(400, '请填写督办事项');
  const title = value.replace(/\s+/g, ' ').trim();
  if (!title) throw httpError(400, '请填写督办事项');
  if (title.length > MAX_TITLE) throw httpError(400, `督办事项不能超过 ${MAX_TITLE} 个字`);
  return title;
}

function cleanDescription(value) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw httpError(400, '任务说明格式不正确');
  const text = value.trim();
  if (text.length > MAX_DESC) throw httpError(400, `任务说明不能超过 ${MAX_DESC} 个字`);
  return text;
}

function cleanTimeNote(value) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw httpError(400, '时间要求说明格式不正确');
  const text = value.replace(/\s+/g, ' ').trim();
  if (text.length > MAX_NOTE) throw httpError(400, `时间要求说明不能超过 ${MAX_NOTE} 个字`);
  return text;
}

function cleanImportance(value) {
  const v = value === undefined ? 'medium' : value;
  if (!IMPORTANCE.includes(v)) throw httpError(400, '重要性只能是高、中、低');
  return v;
}

function cleanDueAt(value, existingDueAt = null) {
  if (typeof value !== 'string' || !value.trim()) throw httpError(400, '请选择截止时间');
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) throw httpError(400, '截止时间格式不正确');
  const existingMs = existingDueAt ? Date.parse(existingDueAt) : null;
  if (existingMs === null || ms !== existingMs) {
    if (ms <= Date.now()) throw httpError(400, '截止时间必须晚于当前时间');
  }
  return iso(ms);
}

function cleanAssignee(value, existingAssigneeId = null) {
  if (typeof value !== 'string' || !value.trim()) throw httpError(400, '请选择执行人员');
  const assignee = db.users.find((u) => u.id === value);
  if (!assignee) throw httpError(400, '所选执行人员不存在');
  if (assignee.role !== 'executor' && value !== existingAssigneeId) {
    throw httpError(400, '所选人员不是执行人员');
  }
  return assignee;
}

function cleanName(value) {
  if (typeof value !== 'string') throw httpError(400, '请填写姓名');
  const name = value.replace(/\s+/g, ' ').trim();
  if (!name) throw httpError(400, '请填写姓名');
  if (name.length > 20) throw httpError(400, '姓名不能超过 20 个字');
  return name;
}

function cleanUsername(value) {
  if (typeof value !== 'string') throw httpError(400, '请填写登录账号');
  const username = value.trim().toLowerCase();
  if (!/^[a-z0-9_]{3,20}$/.test(username)) {
    throw httpError(400, '账号需为 3-20 位字母、数字或下划线');
  }
  return username;
}

function cleanPassword(value) {
  if (typeof value !== 'string') throw httpError(400, '请填写密码');
  if (value.length < 6 || value.length > 64) throw httpError(400, '密码长度需为 6-64 位');
  return value;
}

function cleanRole(value) {
  if (!ROLES.includes(value)) throw httpError(400, '角色只能是安排人员或执行人员');
  return value;
}

/* ------------------------------------------------------------------ */
/* HTTP 基础                                                           */
/* ------------------------------------------------------------------ */

function setSecurityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
  );
}

function sendJson(res, status, data) {
  const payload = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function sendError(res, status, message) {
  sendJson(res, status, { error: message });
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let aborted = false;
    const chunks = [];
    req.on('data', (chunk) => {
      if (aborted) return;
      size += chunk.length;
      if (size > MAX_BODY) {
        aborted = true;
        reject(httpError(413, '请求内容过大'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (aborted) return;
      if (!chunks.length) return resolve({});
      const contentType = String(req.headers['content-type'] || '').toLowerCase();
      if (!contentType.includes('application/json')) {
        return reject(httpError(415, '请求格式不正确，请使用 JSON'));
      }
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return reject(httpError(400, '请求内容格式不正确'));
        }
        resolve(parsed);
      } catch {
        reject(httpError(400, '请求内容不是有效的 JSON'));
      }
    });
    req.on('error', () => reject(httpError(400, '请求读取失败')));
  });
}

/* ------------------------------------------------------------------ */
/* API 处理                                                            */
/* ------------------------------------------------------------------ */

async function handleLogin(req, res) {
  const body = await readJson(req);
  const username = typeof body.username === 'string' ? body.username.trim().toLowerCase() : '';
  const password = typeof body.password === 'string' ? body.password : '';
  if (!username || !password) throw httpError(400, '请输入账号和密码');
  if (username.length > 40 || password.length > 128) throw httpError(400, '账号或密码不正确');
  const lockedMs = loginLockRemaining(username);
  if (lockedMs > 0) {
    throw httpError(429, `登录失败次数过多，请 ${Math.ceil(lockedMs / 60000)} 分钟后再试`);
  }
  const user = db.users.find((u) => u.username === username);
  if (!user || !verifyPassword(password, user.passwordHash)) {
    const left = recordLoginFailure(username);
    const lockMin = Math.round(LOGIN_LOCK_MS / 60000);
    throw httpError(401, left > 0 ? `账号或密码不正确，再失败 ${left} 次将锁定 ${lockMin} 分钟` : `登录失败次数过多，已锁定 ${lockMin} 分钟`);
  }
  loginFailures.delete(username);
  const token = crypto.randomBytes(32).toString('hex');
  const now = Date.now();
  pruneSessions(now);
  db.sessions.push({ token, userId: user.id, createdAt: now, expiresAt: now + SESSION_TTL });
  if (db.sessions.length > 500) db.sessions = db.sessions.slice(-500);
  saveDb();
  sendJson(res, 200, { token, user: publicUser(user) });
}

async function handleChangePassword(req, res, auth) {
  const body = await readJson(req);
  const oldPassword = typeof body.oldPassword === 'string' ? body.oldPassword : '';
  const newPassword = cleanPassword(body.newPassword);
  if (!verifyPassword(oldPassword, auth.user.passwordHash)) throw httpError(400, '原密码不正确');
  if (oldPassword === newPassword) throw httpError(400, '新密码不能与原密码相同');
  auth.user.passwordHash = hashPassword(newPassword);
  dropSessionsOf(auth.user.id, auth.token);
  saveDb();
  sendJson(res, 200, { ok: true });
}

async function handleUsers(req, res, auth, pathname) {
  requireAssigner(auth.user);

  if (req.method === 'GET' && pathname === '/api/users') {
    const sorted = [...db.users].sort((a, b) => {
      if (a.role !== b.role) return a.role === 'assigner' ? -1 : 1;
      return a.createdAt.localeCompare(b.createdAt);
    });
    return sendJson(res, 200, { users: sorted.map(publicUser) });
  }

  if (req.method === 'POST' && pathname === '/api/users') {
    const body = await readJson(req);
    const name = cleanName(body.name);
    const username = cleanUsername(body.username);
    const password = cleanPassword(body.password);
    const role = cleanRole(body.role === undefined ? 'executor' : body.role);
    if (db.users.some((u) => u.username === username)) throw httpError(409, '该登录账号已被使用');
    const user = {
      id: crypto.randomUUID(),
      name,
      username,
      role,
      passwordHash: hashPassword(password),
      createdAt: iso(Date.now()),
    };
    db.users.push(user);
    saveDb();
    return sendJson(res, 201, { user: publicUser(user) });
  }

  const match = /^\/api\/users\/([^/]+)$/.exec(pathname);
  if (req.method === 'PATCH' && match) {
    const target = db.users.find((u) => u.id === match[1]);
    if (!target) throw httpError(404, '人员不存在');
    const body = await readJson(req);

    if (body.name !== undefined) target.name = cleanName(body.name);
    if (body.password !== undefined) {
      target.passwordHash = hashPassword(cleanPassword(body.password));
      dropSessionsOf(target.id);
    }
    if (body.role !== undefined) {
      const role = cleanRole(body.role);
      if (target.id === auth.user.id && role !== target.role) {
        throw httpError(400, '不能修改自己的角色');
      }
      if (role !== target.role) {
        if (target.role === 'executor' && role === 'assigner') {
          const hasOpen = db.tasks.some((t) => t.assigneeId === target.id && t.status === 'open');
          if (hasOpen) throw httpError(409, '该人员仍有未完成任务，请先调整执行人员');
        }
        target.role = role;
      }
    }
    saveDb();
    return sendJson(res, 200, { user: publicUser(target) });
  }

  if (req.method === 'DELETE' && match) {
    if (!isAdmin(auth.user)) throw httpError(403, '仅管理员可删除人员');
    const target = db.users.find((u) => u.id === match[1]);
    if (!target) throw httpError(404, '人员不存在');
    if (target.id === auth.user.id) throw httpError(400, '不能删除自己');
    if (isAdmin(target)) throw httpError(400, '管理员账号不能删除');
    // 执行人员若有未完成任务，要求先改派
    const hasOpen = db.tasks.some((t) => t.assigneeId === target.id && t.status === 'open');
    if (hasOpen) throw httpError(409, '该人员仍有未完成任务，请先在任务详情里改派执行人员，再删除');
    db.users = db.users.filter((u) => u.id !== target.id);
    dropSessionsOf(target.id);
    saveDb();
    return sendJson(res, 200, { ok: true });
  }

  return sendError(res, 404, '接口不存在');
}

async function handleTasks(req, res, auth, pathname) {
  const user = auth.user;

  if (req.method === 'GET' && pathname === '/api/tasks') {
    runAutoReminders();
    const list = db.tasks.filter((t) => canAccessTask(user, t));
    return sendJson(res, 200, { tasks: list.map((t) => publicTask(t, user)), serverTime: iso(Date.now()) });
  }

  if (req.method === 'POST' && pathname === '/api/tasks') {
    requireAssigner(user);
    const body = await readJson(req);
    const now = Date.now();
    const title = cleanTitle(body.title);
    const description = cleanDescription(body.description);
    const timeNote = cleanTimeNote(body.timeNote);
    const importance = cleanImportance(body.importance);
    const assignee = cleanAssignee(body.assigneeId);
    const dueAt = cleanDueAt(body.dueAt);
    const task = normalizeTask({
      id: crypto.randomUUID(),
      title,
      description,
      timeNote,
      importance,
      assigneeId: assignee.id,
      createdBy: user.id,
      dueAt,
      createdAt: iso(now),
      status: 'open',
      completedAt: null,
      completedBy: null,
      feedbacks: [],
      reminders: [],
      autoStageIndex: -1,
      demo: false,
    });
    db.tasks.push(task);
    runAutoReminders(now);
    saveDb();
    return sendJson(res, 201, { task: publicTask(task, user) });
  }

  const idMatch = /^\/api\/tasks\/([^/]+)$/.exec(pathname);
  if (idMatch) {
    const task = db.tasks.find((t) => t.id === idMatch[1]);
    if (!task) throw httpError(404, '任务不存在');
    if (!canAccessTask(user, task)) throw httpError(403, '无权查看该任务');

    if (req.method === 'GET') {
      runAutoReminders();
      return sendJson(res, 200, { task: publicTask(task, user) });
    }

    if (req.method === 'PATCH') {
      requireManageable(user, task);
      const body = await readJson(req);
      const nextTitle = body.title !== undefined ? cleanTitle(body.title) : task.title;
      const nextDescription =
        body.description !== undefined ? cleanDescription(body.description) : task.description;
      const nextTimeNote =
        body.timeNote !== undefined ? cleanTimeNote(body.timeNote) : task.timeNote;
      const nextImportance =
        body.importance !== undefined ? cleanImportance(body.importance) : task.importance;
      const nextAssignee =
        body.assigneeId !== undefined
          ? cleanAssignee(body.assigneeId, task.assigneeId)
          : db.users.find((u) => u.id === task.assigneeId);
      const nextDueAt =
        body.dueAt !== undefined ? cleanDueAt(body.dueAt, task.dueAt) : task.dueAt;

      const dueChanged = Date.parse(nextDueAt) !== Date.parse(task.dueAt);
      const assigneeChanged = !!nextAssignee && nextAssignee.id !== task.assigneeId;
      if (!nextAssignee) throw httpError(400, '所选执行人员不存在');

      task.title = nextTitle;
      task.description = nextDescription;
      task.timeNote = nextTimeNote;
      task.importance = nextImportance;
      task.assigneeId = nextAssignee.id;
      task.dueAt = nextDueAt;
      if ((dueChanged || assigneeChanged) && task.status === 'open') {
        task.autoStageIndex = -1;
      }
      runAutoReminders();
      saveDb();
      return sendJson(res, 200, { task: publicTask(task, user) });
    }

    if (req.method === 'DELETE') {
      requireManageable(user, task);
      const index = db.tasks.findIndex((t) => t.id === task.id);
      db.tasks.splice(index, 1);
      saveDb();
      return sendJson(res, 200, { ok: true });
    }

    return sendError(res, 405, '不支持的请求方法');
  }

  const actionMatch = /^\/api\/tasks\/([^/]+)\/(remind|feedback|complete)$/.exec(pathname);
  if (actionMatch && req.method === 'POST') {
    const task = db.tasks.find((t) => t.id === actionMatch[1]);
    if (!task) throw httpError(404, '任务不存在');
    const action = actionMatch[2];

    if (action === 'remind') {
      requireManageable(user, task);
      if (task.status === 'done') throw httpError(409, '任务已完成，无需催办');
      runAutoReminders();
      const reminder = addReminder(task, 'manual', user, Date.now());
      saveDb();
      return sendJson(res, 200, { reminder, task: publicTask(task, user) });
    }

    if (action === 'feedback') {
      if (user.role !== 'executor') throw httpError(403, '仅执行人员可提交反馈');
      if (task.assigneeId !== user.id) throw httpError(403, '只能反馈分派给自己的任务');
      if (task.status === 'done') throw httpError(409, '任务已完成，不能再提交新的反馈');
      const body = await readJson(req);
      if (typeof body.content !== 'string' || !body.content.trim()) {
        throw httpError(400, '请填写反馈内容');
      }
      const content = body.content.trim();
      if (content.length > MAX_FEEDBACK) throw httpError(400, `反馈内容不能超过 ${MAX_FEEDBACK} 个字`);
      task.feedbacks.push({
        id: crypto.randomUUID(),
        at: iso(Date.now()),
        byId: user.id,
        byName: user.name,
        kind: 'progress',
        content,
      });
      saveDb();
      return sendJson(res, 200, { task: publicTask(task, user) });
    }

    // action === 'complete'
    if (user.role !== 'executor') throw httpError(403, '仅执行人员可标记完成');
    if (task.assigneeId !== user.id) throw httpError(403, '只能完成分派给自己的任务');
    if (task.status === 'done') throw httpError(409, '该任务已完成，请勿重复操作');
    const body = await readJson(req);
    let content = '';
    if (body.feedback !== undefined && body.feedback !== null) {
      if (typeof body.feedback !== 'string') throw httpError(400, '完成反馈格式不正确');
      content = body.feedback.trim();
      if (content.length > MAX_FEEDBACK) throw httpError(400, `完成反馈不能超过 ${MAX_FEEDBACK} 个字`);
    }
    const now = Date.now();
    if (content) {
      task.feedbacks.push({
        id: crypto.randomUUID(),
        at: iso(now),
        byId: user.id,
        byName: user.name,
        kind: 'completion',
        content,
      });
    }
    task.status = 'done';
    task.completedAt = iso(now);
    task.completedBy = user.id;
    saveDb();
    return sendJson(res, 200, { task: publicTask(task, user) });
  }

  return sendError(res, 404, '接口不存在');
}

async function handleApi(req, res, url) {
  const { pathname } = url;
  const method = req.method;

  if (method === 'POST' && pathname === '/api/login') {
    return handleLogin(req, res);
  }

  const auth = authenticate(req);
  if (!auth) {
    const sent = !!(req.headers.authorization || req.headers['x-auth-token']);
    throw httpError(401, sent ? '登录状态已失效，请重新登录' : '未收到登录凭证，请重新登录');
  }

  if (method === 'GET' && pathname === '/api/me') {
    return sendJson(res, 200, { user: publicUser(auth.user) });
  }
  if (method === 'POST' && pathname === '/api/logout') {
    db.sessions = db.sessions.filter((s) => s.token !== auth.token);
    saveDb();
    return sendJson(res, 200, { ok: true });
  }
  if (method === 'POST' && pathname === '/api/me/password') {
    return handleChangePassword(req, res, auth);
  }
  if (pathname === '/api/users' || pathname.startsWith('/api/users/')) {
    return handleUsers(req, res, auth, pathname);
  }
  if (method === 'POST' && pathname === '/api/demo/remove') {
    requireAssigner(auth.user);
    const before = db.tasks.length;
    db.tasks = db.tasks.filter((t) => !t.demo);
    const removed = before - db.tasks.length;
    if (db.meta) db.meta.hasDemo = false;
    saveDb();
    return sendJson(res, 200, { removed });
  }
  if (pathname === '/api/tasks' || pathname.startsWith('/api/tasks/')) {
    return handleTasks(req, res, auth, pathname);
  }

  return sendError(res, 404, '接口不存在');
}

/* ------------------------------------------------------------------ */
/* 静态文件                                                            */
/* ------------------------------------------------------------------ */

function serveStatic(req, res, pathname) {
  let rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  try {
    rel = decodeURIComponent(rel);
  } catch {
    return sendError(res, 400, '路径无效');
  }
  const filePath = path.resolve(PUBLIC_DIR, rel);
  if (filePath !== PUBLIC_DIR && !filePath.startsWith(PUBLIC_DIR + path.sep)) {
    return sendError(res, 403, '禁止访问');
  }
  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) return sendError(res, 404, '资源不存在');
    const ext = path.extname(filePath).toLowerCase();
    const noStore = ext === '.html' || ext === '.js' || ext === '.css';
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': noStore ? 'no-store' : 'no-cache',
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(filePath).on('error', () => res.end()).pipe(res);
  });
}

/* ------------------------------------------------------------------ */
/* 服务启动                                                            */
/* ------------------------------------------------------------------ */

const server = http.createServer(async (req, res) => {
  setSecurityHeaders(res);
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/api/')) {
      await handleApi(req, res, url);
      return;
    }
    if (req.method === 'GET' || req.method === 'HEAD') {
      serveStatic(req, res, url.pathname);
      return;
    }
    sendError(res, 405, '不支持的请求方法');
  } catch (err) {
    if (res.headersSent) {
      try {
        res.end();
      } catch {
        /* ignore */
      }
      return;
    }
    const status = err.status || 500;
    if (status >= 500) console.error('[error]', err);
    sendError(res, status, status >= 500 ? '服务器内部错误，请稍后重试' : err.message);
  }
});

runAutoReminders();
const ticker = setInterval(() => {
  try {
    runAutoReminders();
  } catch (err) {
    console.error('自动提醒检查失败：', err.message);
  }
}, TICK_MS);

server.listen(PORT, HOST, () => {
  const shownHost = HOST === '0.0.0.0' || HOST === '::' ? '127.0.0.1' : HOST;
  console.log(`督办任务应用已启动：http://${shownHost}:${PORT}`);
  console.log(`数据文件：${DB_FILE}`);
  if (HOST === '127.0.0.1') {
    console.log('当前仅本机可访问；如需局域网内同事使用，请以 HOST=0.0.0.0 启动。');
  }
});

function shutdown() {
  clearInterval(ticker);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1000).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
