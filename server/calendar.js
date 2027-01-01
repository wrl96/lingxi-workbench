"use strict";
const { randomBytes, createHash } = require("node:crypto");
const DB = require("./db");
const { db } = DB;
const { check, checkRevision, touch, notify } = require("./workflow");
const Agenda = require("../js/agenda");

function save(user, body, current) {
  if (current) {
    check(current.userId === user.id && DB.projectOpen(current.projectId), "仅日程发起人可以编辑", 403);
    checkRevision(current, body);
  }
  check(!body.projectId, "日程仅关联提醒人员");
  const title = body.title ?? current?.title;
  const date = body.date ?? current?.date;
  check(typeof title === "string" && title.trim() && title.trim().length <= 120, "日程标题须为 1–120 位");
  check(typeof date === "string" && /^[1-9]\d{3}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date)) &&
    new Date(date).toISOString().startsWith(date), "请选择有效的日程日期");
  const selected = body.participantIds ?? current?.participantIds ?? [];
  check(Array.isArray(selected) && selected.every(id => {
    const person = DB.findUser(id);
    return person && (!person.disabled || current?.participantIds?.includes(id));
  }), "请选择有效的提醒人员");
  const participantIds = [...new Set(selected)].filter(id => id !== user.id);
  check(!current?.projectId || !participantIds.length, "历史项目日程保留原项目范围");
  const previous = current?.participantIds || [];
  const event = current || { id: DB.uid("e_"), userId: user.id, projectId: null, createdAt: DB.now() };
  if (event.date !== date) delete event.remindedDate;
  Object.assign(event, { title: title.trim(), date, participantIds, updatedAt: DB.now(),
    desc: String(body.desc ?? current?.desc ?? "").trim().slice(0, 2000) });
  touch(event);
  if (!current) db.events.push(event);
  for (const id of participantIds) {
    const label = previous.includes(id) ? "日程已更新" : "新日程提醒";
    notify(id, label, `${user.displayName} · ${date} · ${event.title}`, "#/calendar/" + date);
  }
  for (const id of previous) {
    if (!participantIds.includes(id)) notify(id, "日程变更", "你已不再接收该日程提醒", "#/calendar");
  }
  if (date === today() && morningReached()) event.remindedDate = date;
  return event;
}

function remove(user, event, body) {
  check((user.id === event.userId || user.role === "owner") && DB.projectOpen(event.projectId), "仅发起人或超级管理员可以删除日程", 403);
  checkRevision(event, body);
  db.events = db.events.filter(e => e.id !== event.id);
  const recipients = new Set([event.userId, ...(event.participantIds || [])]);
  recipients.delete(user.id);
  for (const id of recipients) notify(id, "日程已取消", event.date + " · " + event.title, "#/calendar/" + event.date);
}

const dateFormat = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" });
const today = (at = new Date()) => dateFormat.format(at);
const hourFormat = new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", hour: "numeric", hourCycle: "h23" });
const morningReached = (at = new Date()) => parseInt(hourFormat.format(at), 10) >= 9;
async function remind(at = new Date()) {
  if (!morningReached(at)) return;
  const date = today(at);
  const due = e => !e.projectId && e.date === date && e.remindedDate !== date;
  if (!db.events.some(due)) return;
  await DB.write(() => {
    for (const event of db.events.filter(due)) {
      for (const id of new Set([event.userId, ...(event.participantIds || [])])) {
        notify(id, "今日日程", event.title, "#/calendar/" + date);
      }
      event.remindedDate = date;
    }
  });
}
function startReminders() {
  const run = () => remind().catch(e => console.error("日程提醒失败", e.code || e.name));
  run();
  setInterval(run, 60_000).unref();
}

const digest = value => createHash("sha256").update(value).digest("hex");
function issue(user) {
  const key = randomBytes(32).toString("base64url");
  user.calendarKey = digest(key);
  return { path: "/api/calendar/feed/" + key + ".ics" };
}
function text(value) {
  return value.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "")
    .replace(/[\\;,]/g, "\\$&").replace(/\r\n?|\n/g, "\\n");
}
function fold(line) {
  let out = "", bytes = 0;
  for (const ch of line) {
    const width = Buffer.byteLength(ch);
    if (bytes + width > 75) { out += "\r\n "; bytes = 1; }
    out += ch;
    bytes += width;
  }
  return out;
}
function feed(key) {
  const hash = digest(key);
  const user = db.users.find(u => !u.disabled && u.calendarKey === hash);
  check(user, "订阅链接无效", 404);
  const viewer = DB.reader(user);
  const ids = new Set(DB.visibleProjectIds(viewer));
  const entries = Agenda.entries({ projects: db.projects.filter(p => ids.has(p.id)),
    tasks: DB.visibleTasks(viewer), events: DB.visibleItems(viewer, "events") });
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Lingxi//Workbench//ZH",
    "CALSCALE:GREGORIAN", "X-WR-CALNAME:灵犀工作台"];
  const stamp = new Date().toISOString().replace(/[-:]/g, "").slice(0, 15) + "Z";
  for (const item of entries) {
    if (!Number.isFinite(Date.parse(item.date))) continue;
    lines.push("BEGIN:VEVENT", "UID:" + digest(item.key) + "@lingxi", "DTSTAMP:" + stamp,
      "DTSTART;VALUE=DATE:" + item.date.replaceAll("-", ""),
      "SUMMARY:" + (item.done ? "✓ " : "") + text(item.title), "TRANSP:TRANSPARENT", "END:VEVENT");
  }
  return lines.concat("END:VCALENDAR", "").map(fold).join("\r\n");
}
module.exports = { save, remove, issue, feed, remind, startReminders };
