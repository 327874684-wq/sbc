'use strict';

/**
 * 督办提醒的纯规则函数：自动提醒时点、提醒语气分级、批注文案。
 * 所有时间均以毫秒时间戳计算，存储使用 ISO 字符串。
 */

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const REMIND_BEFORE_MS = 3 * DAY;

const TONE_LABELS = {
  1: '温和提示',
  2: '明确提醒',
  3: '严肃提醒',
  4: '严肃催办',
};

/** 提醒语气等级：随提醒次数逐步加重，第 4 次起保持“严肃催办”。 */
function toneLevel(count) {
  if (count <= 1) return 1;
  if (count === 2) return 2;
  if (count === 3) return 3;
  return 4;
}

function toneLabelForCount(count) {
  return TONE_LABELS[toneLevel(count)];
}

const DUE_FORMATTER = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** 将截止时间格式化为北京时间文案，用于提醒批注。 */
function formatDue(iso) {
  const parts = Object.fromEntries(
    DUE_FORMATTER.formatToParts(new Date(iso)).map((p) => [p.type, p.value])
  );
  return `${parts.year}年${parts.month}月${parts.day}日 ${parts.hour}:${parts.minute}`;
}

/** 描述某个时刻相对截止时间的状态。 */
function describeTimeState(dueMs, atMs) {
  if (atMs >= dueMs) {
    const diff = atMs - dueMs;
    const days = Math.floor(diff / DAY);
    if (days >= 1) return `已逾期 ${days} 天`;
    return '已超过截止时间';
  }
  const remain = dueMs - atMs;
  if (remain < DAY) {
    const hours = Math.max(1, Math.ceil(remain / HOUR));
    return `距截止约 ${hours} 小时`;
  }
  return `距截止还有 ${Math.ceil(remain / DAY)} 天`;
}

/** 生成提醒批注正文，level 为语气等级（1-4）。 */
function buildReminderMessage(level, { assigneeName, title, dueText, timeState }) {
  switch (level) {
    case 1:
      return `【温和提示】${assigneeName}，请留意「${title}」的截止时间为 ${dueText}，${timeState}，请合理安排进度。`;
    case 2:
      return `【明确提醒】${assigneeName}，「${title}」${timeState}（截止时间：${dueText}），请尽快推进，完成后及时提交反馈。`;
    case 3:
      return `【严肃提醒】${assigneeName}，「${title}」${timeState}（截止时间：${dueText}）。已多次提醒，请立即加快办理，不得拖延。`;
    default:
      return `【严肃催办】${assigneeName}，「${title}」${timeState}（截止时间：${dueText}）。此事项已转入重点督办，请立即办理并反馈进展，直至任务完成。`;
  }
}

/**
 * 自动提醒阶段：
 *   -1 尚未进入提醒窗口（截止前 3 天）
 *    0 已进入提醒窗口（截止前 3 天 ~ 前 1 天）
 *    1 距截止不足 1 天
 *    2 已到截止时间
 *   3+ 逾期后每天一个阶段
 */
function autoStageIndexAt(dueMs, nowMs) {
  if (nowMs < dueMs - 3 * DAY) return -1;
  if (nowMs < dueMs - DAY) return 0;
  if (nowMs < dueMs) return 1;
  return 2 + Math.floor((nowMs - dueMs) / DAY);
}

/** 当前自动提醒阶段之后的下一个触发时刻。 */
function nextAutoAtFor(dueMs, stageIndex) {
  const nextStage = (Number.isInteger(stageIndex) ? stageIndex : -1) + 1;
  if (nextStage === 0) return dueMs - 3 * DAY;
  if (nextStage === 1) return dueMs - DAY;
  if (nextStage === 2) return dueMs;
  return dueMs + (nextStage - 2) * DAY;
}

module.exports = {
  MINUTE,
  HOUR,
  DAY,
  REMIND_BEFORE_MS,
  TONE_LABELS,
  toneLevel,
  toneLabelForCount,
  formatDue,
  describeTimeState,
  buildReminderMessage,
  autoStageIndexAt,
  nextAutoAtFor,
};
