"use strict";

// Both endpoints are planned days. Parse ISO dates as UTC day numbers so that
// a 23- or 25-hour day cannot move a task across a board threshold.
function taskSchedule(task, today) {
  const day = date => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return NaN;
    const ms = Date.parse(date);
    return Number.isFinite(ms) && new Date(ms).toISOString().startsWith(date) ? ms / 86400000 : NaN;
  };
  const start = day(task.startDate);
  const end = day(task.dueDate);
  const current = day(today);
  const total = end - start + 1;
  const scheduled = total > 0 && Number.isFinite(current);
  const elapsed = scheduled ? Math.max(0, Math.min(total, current - start)) : null;
  const percent = scheduled ? Math.floor(100 * elapsed / total) : null;
  const result = (index, label) => ({ index, label, percent, elapsed, total: scheduled ? total : null });
  if (task.colId === "col_done") return result(6, "已完成");
  if (task.colId === "col_review") return result(5, "待验收");
  if (!scheduled) return result(7, "未排期");
  if (current > end) return result(4, `逾期 ${current - end} 天`);
  const index = percent < 30 ? 0 : percent < 60 ? 1 : percent < 90 ? 2 : 3;
  return result(index, current < start ? "未到开始日" : `时间进度 ${percent}%`);
}

if (typeof module !== "undefined") module.exports = taskSchedule;
