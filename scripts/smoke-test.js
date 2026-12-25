'use strict';

/**
 * 冒烟测试：提醒规则单元校验 + 真实服务接口/权限/流程校验。
 * 运行：npm test
 * 使用临时数据目录和随机端口，不会影响正式数据。
 */

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');

const R = require('../lib/reminders');

const DAY = R.DAY;
let passed = 0;
let serverChild = null;
let serverLogs = '';
let baseUrl = '';
let tmpDir = '';

function pass(name) {
  passed += 1;
  console.log(`  ok - ${name}`);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function section(title) {
  console.log(`\n${title}`);
}

/* ------------------------------------------------------------------ */
/* 单元测试：提醒规则                                                  */
/* ------------------------------------------------------------------ */

function unitTests() {
  section('提醒规则（lib/reminders.js）');

  const due = Date.UTC(2026, 11, 24, 10, 0, 0);
  const req = (s) => ({ assigneeName: '李强', title: '岁末安全隐患排查', dueText: '2026年12月24日 18:00', timeState: s });

  assert.deepEqual([1, 2, 3, 4, 5, 6, 7].map(R.toneLevel), [1, 2, 3, 4, 4, 4, 4]);
  pass('提醒语气等级：1 温和、2 明确、3 严肃、4 起严肃催办并保持');

  assert.deepEqual([1, 2, 3, 4, 5].map(R.toneLabelForCount), ['温和提示', '明确提醒', '严肃提醒', '严肃催办', '严肃催办']);
  pass('语气标签随次数递增');

  assert.ok(R.buildReminderMessage(1, req('距截止还有 2 天')).includes('【温和提示】'));
  assert.ok(R.buildReminderMessage(2, req('距截止不足 1 天')).includes('【明确提醒】'));
  assert.ok(R.buildReminderMessage(3, req('已逾期 1 天')).includes('【严肃提醒】'));
  const l4 = R.buildReminderMessage(4, req('已逾期 2 天'));
  assert.ok(l4.includes('【严肃催办】') && l4.includes('重点督办') && l4.includes('李强'));
  pass('批注文案由温和提示逐步加重到严肃催办');

  assert.equal(R.autoStageIndexAt(due, due - 3 * DAY - 1), -1);
  assert.equal(R.autoStageIndexAt(due, due - 3 * DAY), 0);
  assert.equal(R.autoStageIndexAt(due, due - DAY - 1), 0);
  assert.equal(R.autoStageIndexAt(due, due - DAY), 1);
  assert.equal(R.autoStageIndexAt(due, due - 1), 1);
  assert.equal(R.autoStageIndexAt(due, due), 2);
  assert.equal(R.autoStageIndexAt(due, due + DAY - 1), 2);
  assert.equal(R.autoStageIndexAt(due, due + DAY), 3);
  assert.equal(R.autoStageIndexAt(due, due + 2.5 * DAY), 4);
  pass('自动提醒时点：截止前 3 天进入窗口，前 1 天、到期、逾期后每日');

  assert.equal(R.nextAutoAtFor(due, -1), due - 3 * DAY);
  assert.equal(R.nextAutoAtFor(due, 0), due - DAY);
  assert.equal(R.nextAutoAtFor(due, 1), due);
  assert.equal(R.nextAutoAtFor(due, 2), due + DAY);
  assert.equal(R.nextAutoAtFor(due, 4), due + 3 * DAY);
  pass('下一次自动提醒时间计算正确');

  assert.equal(R.describeTimeState(due, due - 2 * DAY), '距截止还有 2 天');
  assert.equal(R.describeTimeState(due, due - 5 * 3600 * 1000), '距截止约 5 小时');
  assert.equal(R.describeTimeState(due, due + 30 * 60 * 1000), '已超过截止时间');
  assert.equal(R.describeTimeState(due, due + 2 * DAY + 1000), '已逾期 2 天');
  pass('批注中的时间状态描述正确');
}

/* ------------------------------------------------------------------ */
/* API 冒烟测试                                                        */
/* ------------------------------------------------------------------ */

async function call(method, apiPath, { token, body } = {}) {
  const opts = { method, headers: {} };
  if (token) opts.headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  const res = await fetch(baseUrl + apiPath, opts);
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: res.status, data, headers: res.headers, text };
}

async function login(username, password) {
  const res = await call('POST', '/api/login', { body: { username, password } });
  assert.equal(res.status, 200, `登录失败 ${username}：${res.text}`);
  return res.data;
}

async function apiTests() {
  /* ---------- 静态资源与安全头 ---------- */
  section('静态资源与安全头');
  {
    const home = await call('GET', '/');
    assert.equal(home.status, 200);
    assert.ok(home.text.includes('督办任务'));
    assert.ok(String(home.headers.get('content-security-policy') || '').includes("default-src 'self'"));
    pass('首页可访问并带 CSP 安全头');

    const js = await call('GET', '/app.js');
    assert.equal(js.status, 200);
    pass('前端脚本可访问');

    const evil = await call('GET', '/..%2fserver.js');
    assert.ok(evil.status === 403 || evil.status === 404);
    pass('静态目录禁止路径穿越');
  }

  /* ---------- 登录与示例数据 ---------- */
  section('登录、权限范围与示例数据');
  assert.equal((await call('GET', '/api/tasks')).status, 401);
  assert.equal((await call('GET', '/api/users')).status, 401);
  pass('未登录访问接口返回 401');

  const badLogin = await call('POST', '/api/login', { body: { username: 'zhang', password: 'wrong-pass' } });
  assert.equal(badLogin.status, 401);
  pass('密码错误无法登录');

  const zhang = await login('zhang', '123456');
  const li = await login('li', '123456');
  const wang = await login('wang', '123456');
  const zhao = await login('zhao', '123456');
  assert.equal(zhang.user.role, 'assigner');
  assert.equal(li.user.role, 'executor');
  assert.equal(zhang.user.passwordHash, undefined);
  pass('演示账号登录成功，返回信息不含密码哈希');

  const allTasks = (await call('GET', '/api/tasks', { token: zhang.token })).data.tasks;
  assert.equal(allTasks.length, 4);
  const t1 = allTasks.find((t) => t.title === '岁末安全隐患排查整改');
  const t2 = allTasks.find((t) => t.title === '党支部标准化建设资料归档');
  const t3 = allTasks.find((t) => t.title === '冬季设备防冻保温检查');
  const t4 = allTasks.find((t) => t.title === '月度安全生产例会纪要报送');
  assert.ok(t1 && t2 && t3 && t4);
  assert.ok(allTasks.every((t) => t.demo === true));
  pass('安排人员可查看全部 4 条示例任务');

  assert.equal(t1.alert, true);
  assert.equal(t1.overdue, true);
  assert.equal(t1.reminderCount, 4);
  assert.deepEqual(t1.reminders.map((r) => r.levelLabel), ['温和提示', '明确提醒', '严肃提醒', '严肃催办']);
  assert.deepEqual(t1.reminders.map((r) => r.source), ['auto', 'auto', 'manual', 'auto']);
  assert.ok(t1.reminders[2].by === '张建国');
  assert.equal(t1.reminders[0].level, 1);
  assert.equal(t1.reminders[3].level, 4);
  assert.ok(t1.reminders.every((r) => typeof r.message === 'string' && r.message.includes('【')));
  assert.ok(Date.parse(t1.nextAutoAt) > Date.now());
  pass('逾期示例任务：标红、已提醒 4 次、批注语气逐级加重');

  assert.equal(t2.alert, true);
  assert.equal(t2.overdue, false);
  assert.equal(t2.reminderCount, 1);
  assert.equal(t2.reminders[0].levelLabel, '温和提示');
  pass('截止前 3 天内示例任务进入提醒窗口并自动提醒一次');

  assert.equal(t3.alert, false);
  assert.equal(t3.overdue, false);
  assert.equal(t3.reminderCount, 0);
  pass('未进入提醒窗口的任务保持正常状态且不提醒');

  assert.equal(t4.status, 'done');
  assert.equal(t4.alert, false);
  assert.equal(t4.overdue, false);
  assert.equal(t4.nextAutoAt, null);
  assert.equal(t4.completedByName, '李强');
  assert.ok(t4.feedbacks.some((f) => f.kind === 'completion' && f.content.includes('会议纪要')));
  pass('已完成示例任务：状态为已完成、停止提醒、保留完成记录与反馈');

  const liTasks = (await call('GET', '/api/tasks', { token: li.token })).data.tasks;
  assert.deepEqual(liTasks.map((t) => t.title).sort(), ['岁末安全隐患排查整改', '月度安全生产例会纪要报送'].sort());
  assert.ok(liTasks.every((t) => t.assigneeId === li.user.id));
  const wangTasks = (await call('GET', '/api/tasks', { token: wang.token })).data.tasks;
  assert.deepEqual(wangTasks.map((t) => t.title), ['党支部标准化建设资料归档']);
  const zhaoTasks = (await call('GET', '/api/tasks', { token: zhao.token })).data.tasks;
  assert.deepEqual(zhaoTasks.map((t) => t.title), ['冬季设备防冻保温检查']);
  pass('执行人员只能看到分派给自己的任务');

  /* ---------- 越权校验 ---------- */
  section('权限边界');
  const liSeeOther = await call('GET', `/api/tasks/${t2.id}`, { token: li.token });
  assert.equal(liSeeOther.status, 403);
  assert.equal((await call('PATCH', `/api/tasks/${t2.id}`, { token: li.token, body: { title: '越权修改' } })).status, 403);
  assert.equal((await call('DELETE', `/api/tasks/${t2.id}`, { token: li.token })).status, 403);
  assert.equal((await call('POST', `/api/tasks/${t2.id}/remind`, { token: li.token })).status, 403);
  assert.equal((await call('POST', `/api/tasks/${t2.id}/complete`, { token: li.token, body: {} })).status, 403);
  assert.equal((await call('POST', `/api/tasks/${t2.id}/feedback`, { token: li.token, body: { content: '越权反馈' } })).status, 403);
  pass('执行人员不能查看、修改、删除、催办、完成或反馈他人任务');

  assert.equal((await call('POST', `/api/tasks/${t3.id}/feedback`, { token: zhang.token, body: { content: '安排人员反馈' } })).status, 403);
  assert.equal((await call('POST', `/api/tasks/${t3.id}/complete`, { token: zhang.token, body: {} })).status, 403);
  pass('安排人员不能代替执行人员提交反馈或标记完成');

  assert.equal((await call('GET', '/api/users', { token: li.token })).status, 403);
  assert.equal((await call('POST', '/api/users', { token: li.token, body: { name: '越权', username: 'hacker', password: 'abcdef', role: 'executor' } })).status, 403);
  assert.equal((await call('POST', '/api/demo/remove', { token: li.token })).status, 403);
  pass('只有安排人员可以管理人员和移除示例任务');

  /* ---------- 输入校验 ---------- */
  section('录入校验');
  const futureIso = new Date(Date.now() + 10 * DAY).toISOString();
  const pastIso = new Date(Date.now() - 3600 * 1000).toISOString();
  const baseTask = { title: '校验任务', description: '', timeNote: '', importance: 'medium', assigneeId: zhao.user.id, dueAt: futureIso };
  assert.equal((await call('POST', '/api/tasks', { token: zhang.token, body: { ...baseTask, dueAt: pastIso } })).status, 400);
  assert.equal((await call('POST', '/api/tasks', { token: zhang.token, body: { ...baseTask, title: '   ' } })).status, 400);
  assert.equal((await call('POST', '/api/tasks', { token: zhang.token, body: { ...baseTask, importance: 'urgent' } })).status, 400);
  assert.equal((await call('POST', '/api/tasks', { token: zhang.token, body: { ...baseTask, assigneeId: zhang.user.id } })).status, 400);
  assert.equal((await call('POST', '/api/tasks', { token: zhang.token, body: { ...baseTask, assigneeId: 'not-exist' } })).status, 400);
  assert.equal((await call('POST', '/api/tasks', { token: li.token, body: baseTask })).status, 403);
  pass('必填项、截止时间、重要性、执行人员校验与创建权限均生效');

  /* ---------- 创建与自动提醒 ---------- */
  section('新建任务与自动提醒');
  const dueA = new Date(Date.now() + 2 * DAY - 3600 * 1000).toISOString();
  const createA = await call('POST', '/api/tasks', {
    token: zhang.token,
    body: {
      title: '测试：进入提醒窗口',
      description: '自动化测试任务，验证自动提醒与语气升级。',
      timeNote: '两日内完成',
      importance: 'high',
      assigneeId: zhao.user.id,
      dueAt: dueA,
    },
  });
  assert.equal(createA.status, 201, createA.text);
  const taskA = createA.data.task;
  assert.equal(taskA.status, 'open');
  assert.equal(taskA.alert, true);
  assert.equal(taskA.reminderCount, 1);
  assert.equal(taskA.reminders[0].source, 'auto');
  assert.equal(taskA.reminders[0].level, 1);
  assert.equal(taskA.reminders[0].levelLabel, '温和提示');
  assert.ok(taskA.reminders[0].message.includes('赵敏'));
  assert.equal(taskA.demo, false);
  pass('新建任务若落在截止前 3 天内，创建即标红并自动生成第 1 次温和提醒');

  const dueB = new Date(Date.now() + 10 * DAY).toISOString();
  const createB = await call('POST', '/api/tasks', {
    token: zhang.token,
    body: {
      title: '测试：编辑前的事项',
      description: '用于验证编辑、重新分派与删除。',
      timeNote: '十个工作日内',
      importance: 'low',
      assigneeId: wang.user.id,
      dueAt: dueB,
    },
  });
  assert.equal(createB.status, 201, createB.text);
  const taskB = createB.data.task;
  assert.equal(taskB.alert, false);
  assert.equal(taskB.reminderCount, 0);
  assert.ok(Math.abs(Date.parse(taskB.nextAutoAt) - (Date.parse(dueB) - 3 * DAY)) < 1500);
  pass('新建远期任务保持正常状态，下次自动提醒为截止前 3 天');

  /* ---------- 手动催办与语气升级 ---------- */
  section('手动催办与批注语气升级');
  let lastReminder = null;
  for (const [count, label, level] of [[2, '明确提醒', 2], [3, '严肃提醒', 3], [4, '严肃催办', 4]]) {
    const res = await call('POST', `/api/tasks/${taskA.id}/remind`, { token: zhang.token });
    assert.equal(res.status, 200, res.text);
    lastReminder = res.data.reminder;
    assert.equal(lastReminder.count, count);
    assert.equal(lastReminder.level, level);
    assert.equal(lastReminder.levelLabel, label);
    assert.equal(lastReminder.source, 'manual');
    assert.equal(lastReminder.by, '张建国');
    assert.ok(lastReminder.message.includes(`【${label}】`));
  }
  const taskAAfterRemind = (await call('GET', `/api/tasks/${taskA.id}`, { token: zhao.token })).data.task;
  assert.equal(taskAAfterRemind.reminderCount, 4);
  assert.equal(taskAAfterRemind.reminders.length, 4);
  assert.equal(taskAAfterRemind.reminders[0].levelLabel, '温和提示');
  assert.equal(taskAAfterRemind.reminders[3].levelLabel, '严肃催办');
  pass('手动催办计入提醒次数，批注语气按次数从温和提示升级到严肃催办');

  const remindByZhao = await call('POST', `/api/tasks/${taskA.id}/remind`, { token: zhao.token });
  assert.equal(remindByZhao.status, 403);
  pass('执行人员不能催办');

  /* ---------- 执行人员反馈与完成 ---------- */
  section('执行人员反馈、标记完成与完成记录');
  const fb1 = await call('POST', `/api/tasks/${taskA.id}/feedback`, {
    token: zhao.token,
    body: { content: '已完成现场核查，正在整理整改台账。' },
  });
  assert.equal(fb1.status, 200, fb1.text);
  assert.equal(fb1.data.task.status, 'open');
  assert.equal(fb1.data.task.feedbacks.length, 1);
  assert.equal(fb1.data.task.feedbacks[0].kind, 'progress');
  assert.equal(fb1.data.task.feedbacks[0].byName, '赵敏');
  pass('执行人员可提交进展反馈，安排人员可见');

  const emptyFb = await call('POST', `/api/tasks/${taskA.id}/feedback`, { token: zhao.token, body: { content: '   ' } });
  assert.equal(emptyFb.status, 400);
  pass('空反馈被拒绝');

  const comp = await call('POST', `/api/tasks/${taskA.id}/complete`, {
    token: zhao.token,
    body: { feedback: '全部整改完成并已复查销号。' },
  });
  assert.equal(comp.status, 200, comp.text);
  const doneTask = comp.data.task;
  assert.equal(doneTask.status, 'done');
  assert.equal(doneTask.alert, false);
  assert.equal(doneTask.overdue, false);
  assert.equal(doneTask.nextAutoAt, null);
  assert.equal(doneTask.completedBy, zhao.user.id);
  assert.equal(doneTask.completedByName, '赵敏');
  assert.ok(doneTask.completedAt);
  assert.equal(doneTask.feedbacks.length, 2);
  assert.equal(doneTask.feedbacks[1].kind, 'completion');
  assert.equal(doneTask.feedbacks[1].content, '全部整改完成并已复查销号。');
  pass('标记完成后任务转为已完成、停止提醒并记录完成人与完成反馈');

  assert.equal((await call('POST', `/api/tasks/${taskA.id}/complete`, { token: zhao.token, body: {} })).status, 409);
  assert.equal((await call('POST', `/api/tasks/${taskA.id}/feedback`, { token: zhao.token, body: { content: '补充' } })).status, 409);
  assert.equal((await call('POST', `/api/tasks/${taskA.id}/remind`, { token: zhang.token })).status, 409);
  pass('已完成任务不可重复完成、继续反馈或催办');

  const zhaoFinal = (await call('GET', `/api/tasks/${taskA.id}`, { token: zhao.token })).data.task;
  assert.equal(zhaoFinal.status, 'done');
  assert.equal(zhaoFinal.reminderCount, 4);
  assert.equal(zhaoFinal.feedbacks.length, 2);
  pass('完成后任务保留全部提醒批注、反馈与完成记录，供双方查看');

  /* ---------- 编辑、重新分派、删除 ---------- */
  section('编辑、重新分派与删除');
  const newDueB = new Date(Date.now() + 15 * DAY).toISOString();
  const editB = await call('PATCH', `/api/tasks/${taskB.id}`, {
    token: zhang.token,
    body: {
      title: '测试：编辑后的事项',
      description: '更新后的任务说明。',
      timeNote: '两周内报送',
      importance: 'medium',
      assigneeId: wang.user.id,
      dueAt: newDueB,
    },
  });
  assert.equal(editB.status, 200, editB.text);
  assert.equal(editB.data.task.title, '测试：编辑后的事项');
  assert.equal(editB.data.task.importance, 'medium');
  assert.equal(editB.data.task.timeNote, '两周内报送');
  assert.equal(editB.data.task.description, '更新后的任务说明。');
  assert.ok(Math.abs(Date.parse(editB.data.task.dueAt) - Date.parse(newDueB)) < 1000);
  pass('安排人员可编辑事项、说明、时间要求、重要性和截止时间');

  const editPast = await call('PATCH', `/api/tasks/${taskB.id}`, { token: zhang.token, body: { dueAt: pastIso } });
  assert.equal(editPast.status, 400);
  const editByLi = await call('PATCH', `/api/tasks/${taskB.id}`, { token: li.token, body: { title: '执行人员修改' } });
  assert.equal(editByLi.status, 403);
  pass('改期不能改到过去，执行人员不能编辑');

  /* ---------- 人员管理与账号安全 ---------- */
  section('人员管理与账号安全');
  const createdUser = await call('POST', '/api/users', {
    token: zhang.token,
    body: { name: '测试执行', username: 'test_exec', password: 'abcdef', role: 'executor' },
  });
  assert.equal(createdUser.status, 201, createdUser.text);
  const newUser = createdUser.data.user;
  assert.equal(newUser.role, 'executor');
  assert.equal(newUser.passwordHash, undefined);
  pass('安排人员可添加执行人员，响应不含密码哈希');

  assert.equal((await call('POST', '/api/users', { token: zhang.token, body: { name: '重复', username: 'test_exec', password: 'abcdef', role: 'executor' } })).status, 409);
  assert.equal((await call('POST', '/api/users', { token: zhang.token, body: { name: '短账号', username: 'ab', password: 'abcdef', role: 'executor' } })).status, 400);
  assert.equal((await call('POST', '/api/users', { token: zhang.token, body: { name: '短密码', username: 'short_pw', password: '123', role: 'executor' } })).status, 400);
  assert.equal((await call('POST', '/api/users', { token: zhang.token, body: { name: '错角色', username: 'bad_role', password: 'abcdef', role: 'admin' } })).status, 400);
  pass('重复账号、非法账号、弱密码、非法角色均被拒绝');

  const usersList = (await call('GET', '/api/users', { token: zhang.token })).data.users;
  assert.equal(usersList.length, 5);
  assert.ok(usersList.every((u) => u.passwordHash === undefined && u.id && u.username));
  pass('人员列表不泄露密码哈希');

  const reassignB = await call('PATCH', `/api/tasks/${taskB.id}`, { token: zhang.token, body: { assigneeId: newUser.id } });
  assert.equal(reassignB.status, 200, reassignB.text);
  assert.equal(reassignB.data.task.assigneeName, '测试执行');
  pass('安排人员可将任务重新分派给其他执行人员');

  const newUserLogin = await login('test_exec', 'abcdef');
  const newUserTasks = (await call('GET', '/api/tasks', { token: newUserLogin.token })).data.tasks;
  assert.deepEqual(newUserTasks.map((t) => t.id), [taskB.id]);
  assert.equal((await call('GET', `/api/tasks/${taskB.id}`, { token: wang.token })).status, 403);
  pass('重新分派后新执行人员可见该任务，原执行人员不再可见');

  const secondSession = await login('test_exec', 'abcdef');
  const wrongOld = await call('POST', '/api/me/password', { token: newUserLogin.token, body: { oldPassword: 'wrong', newPassword: 'ghijkl' } });
  assert.equal(wrongOld.status, 400);
  const changed = await call('POST', '/api/me/password', { token: newUserLogin.token, body: { oldPassword: 'abcdef', newPassword: 'ghijkl' } });
  assert.equal(changed.status, 200, changed.text);
  assert.equal((await call('GET', '/api/me', { token: newUserLogin.token })).status, 200);
  assert.equal((await call('GET', '/api/me', { token: secondSession.token })).status, 401);
  assert.equal((await call('POST', '/api/login', { body: { username: 'test_exec', password: 'abcdef' } })).status, 401);
  const thirdSession = await call('POST', '/api/login', { body: { username: 'test_exec', password: 'ghijkl' } });
  assert.equal(thirdSession.status, 200);
  pass('修改密码需校验原密码，并会注销其他会话');

  const reset = await call('PATCH', `/api/users/${newUser.id}`, { token: zhang.token, body: { password: 'reset123' } });
  assert.equal(reset.status, 200, reset.text);
  assert.equal((await call('POST', '/api/login', { body: { username: 'test_exec', password: 'ghijkl' } })).status, 401);
  const resetLogin = await call('POST', '/api/login', { body: { username: 'test_exec', password: 'reset123' } });
  assert.equal(resetLogin.status, 200);
  assert.equal((await call('PATCH', `/api/users/${newUser.id}`, { token: zhang.token, body: { password: '123' } })).status, 400);
  pass('安排人员可重置执行人员密码，弱密码被拒绝');

  assert.equal((await call('PATCH', `/api/users/${zhang.user.id}`, { token: zhang.token, body: { role: 'executor' } })).status, 400);
  assert.equal((await call('PATCH', `/api/users/${li.user.id}`, { token: zhang.token, body: { role: 'assigner' } })).status, 409);
  pass('不能修改自己的角色，也不能把仍有未完成任务的人员改为安排人员');

  /* ---------- 移除示例任务与删除 ---------- */
  section('移除示例任务与删除任务');
  const resetToken = resetLogin.data.token;
  const beforeRemove = (await call('GET', '/api/tasks', { token: zhang.token })).data.tasks;
  assert.equal(beforeRemove.filter((t) => t.demo).length, 4);
  const removeDemo = await call('POST', '/api/demo/remove', { token: zhang.token });
  assert.equal(removeDemo.status, 200, removeDemo.text);
  assert.equal(removeDemo.data.removed, 4);
  const afterRemove = (await call('GET', '/api/tasks', { token: zhang.token })).data.tasks;
  assert.equal(afterRemove.length, 2);
  assert.ok(afterRemove.every((t) => t.demo === false));
  assert.equal((await call('GET', '/api/tasks', { token: li.token })).data.tasks.length, 0);
  assert.equal((await call('GET', '/api/tasks', { token: zhao.token })).data.tasks.length, 1);
  pass('移除示例任务只删除示例数据，不影响自行创建的任务');

  const delByExecutor = await call('DELETE', `/api/tasks/${taskA.id}`, { token: zhao.token });
  assert.equal(delByExecutor.status, 403);
  const delB = await call('DELETE', `/api/tasks/${taskB.id}`, { token: zhang.token });
  assert.equal(delB.status, 200, delB.text);
  assert.equal((await call('GET', `/api/tasks/${taskB.id}`, { token: zhang.token })).status, 404);
  assert.equal((await call('GET', '/api/tasks', { token: resetToken })).data.tasks.length, 0);
  pass('安排人员可删除任务，执行人员不能删除');

  /* ---------- 登出 ---------- */
  section('退出登录');
  assert.equal((await call('POST', '/api/logout', { token: li.token })).status, 200);
  assert.equal((await call('GET', '/api/me', { token: li.token })).status, 401);
  pass('退出登录后令牌立即失效');

  /* ---------- 登录失败锁定 ---------- */
  section('登录失败锁定');
  for (let i = 0; i < 4; i += 1) {
    const r = await call('POST', '/api/login', { body: { username: 'wang', password: 'wrong-pass' } });
    assert.equal(r.status, 401);
  }
  const fifth = await call('POST', '/api/login', { body: { username: 'wang', password: 'wrong-pass' } });
  assert.equal(fifth.status, 401);
  pass('连续失败 5 次触发锁定');

  const locked = await call('POST', '/api/login', { body: { username: 'wang', password: '123456' } });
  assert.equal(locked.status, 429);
  pass('锁定期间输入正确密码仍被拒绝（429）');

  const other = await call('POST', '/api/login', { body: { username: 'li', password: '123456' } });
  assert.equal(other.status, 200);
  const otherFail = await call('POST', '/api/login', { body: { username: 'li', password: 'wrong-pass' } });
  assert.equal(otherFail.status, 401);
  assert.ok(!/已锁定/.test(otherFail.data.error), '首次失败不应直接锁定');
  assert.ok(/再失败 4 次/.test(otherFail.data.error), '应提示剩余可尝试次数');
  pass('锁定仅针对失败账号，不影响其他账号登录');

  /* ---------- 安排人员任务可见范围（仅创建者或管理员） ---------- */
  section('安排人员任务可见范围');
  {
    // 由 zhang 创建一个任务，分派给 li
    const visTask = (await call('POST', '/api/tasks', {
      token: zhang.token,
      body: { title: '张建国安排的任务', description: '可见范围测试', timeNote: '', importance: 'medium', assigneeId: li.user.id, dueAt: new Date(Date.now() + 8 * DAY).toISOString() },
    })).data.task;

    // 新增第二个安排人员 boss2（非 sun，非创建者）
    await call('POST', '/api/users', { token: zhang.token, body: { name: '副处长', username: 'boss2', password: 'abcdef', role: 'assigner' } });
    const boss2 = await login('boss2', 'abcdef');

    // boss2 列表里不应出现 zhang 创建的任务
    const boss2List = (await call('GET', '/api/tasks', { token: boss2.token })).data.tasks;
    assert.ok(!boss2List.some((t) => t.id === visTask.id), 'boss2 不应看到 zhang 创建的任务');
    pass('非创建者安排人员列表中看不到他人创建的任务');

    // boss2 直接访问该任务详情、编辑、删除、催办均被拒
    assert.equal((await call('GET', `/api/tasks/${visTask.id}`, { token: boss2.token })).status, 403);
    assert.equal((await call('PATCH', `/api/tasks/${visTask.id}`, { token: boss2.token, body: { title: '越权改' } })).status, 403);
    assert.equal((await call('DELETE', `/api/tasks/${visTask.id}`, { token: boss2.token })).status, 403);
    assert.equal((await call('POST', `/api/tasks/${visTask.id}/remind`, { token: boss2.token })).status, 403);
    pass('非创建者安排人员不能查看、编辑、删除、催办他人任务');

    // boss2 自己创建的任务，zhang（非 sun、非创建者）也看不到
    const boss2Task = (await call('POST', '/api/tasks', {
      token: boss2.token,
      body: { title: '副处长安排的任务', description: '反向可见范围', timeNote: '', importance: 'low', assigneeId: li.user.id, dueAt: new Date(Date.now() + 6 * DAY).toISOString() },
    })).data.task;
    const zhangList = (await call('GET', '/api/tasks', { token: zhang.token })).data.tasks;
    assert.ok(!zhangList.some((t) => t.id === boss2Task.id), 'zhang 不应看到 boss2 创建的任务');
    assert.ok(zhangList.some((t) => t.id === visTask.id), 'zhang 能看到自己创建的任务');
    pass('安排人员只能看到自己创建的任务，互相隔离');

    // 新增 sun 账号（管理员），应能看到全部任务
    await call('POST', '/api/users', { token: zhang.token, body: { name: '孙先生', username: 'sun', password: 'sun123', role: 'assigner' } });
    const sun = await login('sun', 'sun123');
    const sunList = (await call('GET', '/api/tasks', { token: sun.token })).data.tasks;
    assert.ok(sunList.some((t) => t.id === visTask.id), '管理员应能看到 zhang 创建的任务');
    assert.ok(sunList.some((t) => t.id === boss2Task.id), '管理员应能看到 boss2 创建的任务');
    const sunSeeVis = (await call('GET', `/api/tasks/${visTask.id}`, { token: sun.token })).data.task;
    assert.equal(sunSeeVis.canManage, true);
    pass('sun 账号为管理员，可见全部任务并具有管理权限');
  }

  /* ---------- 删除人员（仅管理员 sun 可删除） ---------- */
  section('删除人员');
  {
    // 准备一个无未完成任务的执行人员
    const free = (await call('POST', '/api/users', { token: zhang.token, body: { name: '临时工', username: 'temp_del', password: 'abcdef', role: 'executor' } })).data.user;

    // 非管理员安排人员不能删除
    const otherAssigner = (await call('POST', '/api/users', { token: zhang.token, body: { name: '另一安排人', username: 'other_asg', password: 'abcdef', role: 'assigner' } })).data.user;
    const otherLogin = await login('other_asg', 'abcdef');
    assert.equal((await call('DELETE', `/api/users/${free.id}`, { token: zhang.token })).status, 403);
    assert.equal((await call('DELETE', `/api/users/${free.id}`, { token: otherLogin.token })).status, 403);
    pass('非管理员安排人员不能删除人员（仅 sun 可删除）');

    // sun 用户对象与登录
    const sun = await login('sun', 'sun123');
    const sunUser = (await call('GET', '/api/users', { token: sun.token })).data.users.find((u) => u.username === 'sun');

    // 管理员不能删除自己
    assert.equal((await call('DELETE', `/api/users/${sunUser.id}`, { token: sun.token })).status, 400);
    pass('管理员不能删除自己');

    // 管理员账号不能删除
    assert.equal((await call('DELETE', `/api/users/${sunUser.id}`, { token: sun.token })).status, 400);
    pass('管理员账号（sun）不能被删除');

    // 有未完成任务的执行人员不能删
    const busyExecutor = li.user; // li 名下有未完成任务
    assert.equal((await call('DELETE', `/api/users/${busyExecutor.id}`, { token: sun.token })).status, 409);
    pass('有未完成任务的执行人员不能删除');

    // 无未完成任务的执行人员可删除（由管理员操作）
    const delRes = await call('DELETE', `/api/users/${free.id}`, { token: sun.token });
    assert.equal(delRes.status, 200);
    // 删除后该账号无法登录
    assert.equal((await call('POST', '/api/login', { body: { username: 'temp_del', password: 'abcdef' } })).status, 401);
    // 删除后人员列表不再包含
    const usersAfter = (await call('GET', '/api/users', { token: sun.token })).data.users;
    assert.ok(!usersAfter.some((u) => u.id === free.id));
    pass('管理员可删除无未完成任务的执行人员，删除后无法登录且从列表移除');
  }
}

/* ------------------------------------------------------------------ */
/* 运行与清理                                                          */
/* ------------------------------------------------------------------ */

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function waitForServer(child) {
  for (let i = 0; i < 100; i += 1) {
    if (child.exitCode !== null) throw new Error(`服务提前退出：\n${serverLogs}`);
    try {
      const res = await fetch(`${baseUrl}/`);
      if (res.status === 200) return;
    } catch {
      /* 尚未启动完成 */
    }
    await sleep(100);
  }
  throw new Error(`服务启动超时：\n${serverLogs}`);
}

async function stopServer() {
  if (!serverChild || serverChild.exitCode !== null) return;
  serverChild.kill('SIGTERM');
  await Promise.race([once(serverChild, 'exit'), sleep(2000)]);
  if (serverChild.exitCode === null) serverChild.kill('SIGKILL');
}

function startServer(port) {
  serverLogs = '';
  serverChild = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: tmpDir },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  serverChild.stdout.on('data', (d) => { serverLogs += d.toString(); });
  serverChild.stderr.on('data', (d) => { serverLogs += d.toString(); });
  return waitForServer(serverChild);
}

async function sessionRestartTest(port) {
  section('会话持久化（服务重启）');
  const loginRes = await call('POST', '/api/login', { body: { username: 'li', password: '123456' } });
  assert.equal(loginRes.status, 200, `登录失败：${loginRes.text}`);
  const token = loginRes.data.token;
  await stopServer();
  await startServer(port);
  const me = await call('GET', '/api/me', { token });
  assert.equal(me.status, 200, `重启后令牌失效：${me.text}`);
  pass('服务重启后原登录态仍有效');
  assert.equal((await call('POST', '/api/logout', { token })).status, 200);
  assert.equal((await call('GET', '/api/me', { token })).status, 401);
  pass('重启后登出同样清除会话');
}

async function main() {
  unitTests();

  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'duban-smoke-'));
  const port = await getFreePort();
  baseUrl = `http://127.0.0.1:${port}`;

  try {
    await startServer(port);
    await apiTests();
    await sessionRestartTest(port);
    console.log(`\n全部通过：${passed} 项检查`);
  } catch (err) {
    console.error('\n测试失败：', err && err.stack ? err.stack : err);
    if (serverLogs) console.error('\n--- 服务日志 ---\n' + serverLogs);
    process.exitCode = 1;
  } finally {
    await stopServer();
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}

main();
