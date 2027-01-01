/* ============================================================
   灵犀工作台 · 服务端入口（node:http）
   提供：REST API（多用户 + 权限）+ 静态文件托管 + 文件上传下载
   启动：npm start  →  http://127.0.0.1:3000
   ============================================================ */
"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");
const DB = require("./db");
const Agent = require("./agent");
const Calendar = require("./calendar");
const Mail = require("./mail");

const PORT = process.env.PORT || 3000;
const HOST = process.env.HOST || "127.0.0.1";
const ROOT = process.env.PUBLIC_DIR || path.join(__dirname, "..");
const FILE_DIR = path.join(DB.dataDir, "files");
const CommentAttachments = require("../js/attachments");

const db = DB.db;
const Workflow = require("./workflow");
const { createHash } = require("node:crypto");
const { check, notify } = Workflow;
const directoryEntry = u => ({ id: u.id, displayName: u.displayName, ...(u.disabled ? { disabled: true } : {}) });
const taskFor = (user, id) => {
  const task = DB.editOne("tasks", id);
  check(DB.canReadTask(user, task), "任务不存在或无权访问", 403);
  return task;
};

// Remember only the request digest and record ID. Never replay a cached response
// after membership changes. The receipt commits in the same transaction as the write.
function createOnce(user, scope, body, create, lookup) {
  if (body.requestId === undefined) return create();
  check(typeof body.requestId === "string" && /^[\w-]{8,80}$/.test(body.requestId), "请求编号无效");
  const key = [user.id, scope, body.requestId].join(":");
  const digest = createHash("sha256").update(JSON.stringify(body)).digest("hex");
  const now = DB.now();
  const recent = (db.meta.recentCreates || []).filter(entry => now - entry.time < 86400000);
  const previous = recent.find(entry => entry.key === key);
  if (previous) {
    check(previous.digest === digest, "该请求已保存，请刷新核对后再编辑", 409);
    const item = lookup(previous.id);
    check(item, "记录已删除或不再可见，请刷新", 409);
    return item;
  }
  const item = create();
  recent.push({ key, digest, time: now, id: item.id });
  db.meta.recentCreates = recent.slice(-256);
  return item;
}

/* ================= 基础工具 ================= */
function json(res, code, data) {
  if (res.buffered) {
    if (code >= 400) throw Object.assign(new Error(data.error), { status: code });
    res.result = data;
    return;
  }
  res.writeHead(code, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(data));
}
function ok(res, data) { json(res, 200, data); }
function fail(res, code, msg) { json(res, code, { error: msg }); }

function readBody(req, limit = 30 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const tooLarge = () => reject(Object.assign(new Error("上传内容超过大小限制"), { status: 413 }));
    if (Number(req.headers["content-length"]) > limit) {
      req.resume();
      return tooLarge();
    }
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      if (size > limit) return;
      size += c.length;
      if (size > limit) { chunks.length = 0; return tooLarge(); }
      chunks.push(c);
    });
    req.on("end", () => { if (size <= limit) resolve(Buffer.concat(chunks)); });
    req.on("error", reject);
  });
}

function publicUser(u) {
  return { id: u.id, username: u.username, displayName: u.displayName, role: u.role, email: u.email || "",
    createdAt: u.createdAt, disabled: !!u.disabled, revision: u.revision ?? 0 };
}

/* 认证中间件 */
function auth(req, res) {
  const h = req.headers.authorization || "";
  const token = h.startsWith("Bearer ") ? h.slice(7) : null;
  const payload = token ? DB.verifyToken(token) : null;
  if (!payload || !payload.uid) { fail(res, 401, "未登录或登录已过期"); return null; }
  const user = DB.findUser(payload.uid);
  if (!user || user.disabled || (payload.version || 0) !== (user.sessionVersion || 0) || user.revoked?.[payload.jti]) {
    fail(res, 401, "登录已失效"); return null;
  }
  req.session = payload;
  return user;
}

function delCascade(projectId) {
  const ids = new Set(db.tasks.filter(t => t.projectId === projectId).map(t => t.id));
  db.timeLogs = db.timeLogs.filter(log => !ids.has(log.taskId));
  removeComments(c => ids.has(c.taskId));
  for (const file of db.files.filter(f => f.projectId === projectId)) removeFile(file.id);
  ["tasks", "clients", "files", "ideas", "milestones", "events", "canvas", "retros"].forEach((c) => {
    db[c] = db[c].filter((x) => x.projectId !== projectId);
  });
  db.projectMembers = db.projectMembers.filter((m) => m.projectId !== projectId);
}

/* ================= 路由表 ================= */
const routes = [];

function on(method, pattern, handler) {
  const keys = [];
  const rx = new RegExp("^" + pattern.replace(/:[^/]+/g, (m) => { keys.push(m.slice(1)); return "([^/]+)"; }) + "$");
  routes.push({ method, pattern, rx, keys, handler });
}

/* ---------- 认证 ---------- */
function checkPhone(value, current) {
  check(typeof value === "string" && /^1[3-9][0-9]{9}$/.test(value), "请输入 11 位手机号码");
  const existing = DB.findUserByName(value);
  check(!existing || existing === current, "手机号已注册", 409);
  return value;
}
function checkPassword(value) {
  check(typeof value === "string" && value.trim() && value.length >= 8 && value.length <= 256, "密码须为 8–256 位，不能全为空格");
}
function invalidateAccess(user) {
  user.sessionVersion = (user.sessionVersion || 0) + 1;
  user.revoked = {};
  delete user.calendarKey;
}
async function replacePassword(user, password) {
  checkPassword(password);
  const salt = DB.makeSalt();
  user.passwordHash = await DB.hashPassword(password, salt);
  user.salt = salt;
  invalidateAccess(user);
}
async function createAccount(body) {
  const { username, password, displayName } = body || {};
  const un = checkPhone(username);
  checkPassword(password);
  const salt = DB.makeSalt();
  const user = {
    id: DB.uid("u_"), username: un,
    passwordHash: await DB.hashPassword(password, salt), salt,
    displayName: String(displayName || "").trim().slice(0, 24) || "用户" + un.slice(-4),
    role: db.users.length === 0 ? "owner" : "member", // 首个注册者成为管理员
    createdAt: DB.now(),
  };
  db.users.push(user);
  return user;
}

on("POST", "/api/auth/register", async (req, res, body) => {
  const user = await createAccount(body);
  ok(res, { token: DB.signToken({ uid: user.id, version: user.sessionVersion || 0 }), user: publicUser(user) });
});

on("POST", "/api/auth/login", async (req, res, body) => {
  const { username, password } = body || {};
  const user = DB.findUserByName(String(username || ""));
  if (!user || user.disabled || !(await DB.verifyPassword(user, String(password || ""))))
    return fail(res, 401, "用户名或密码错误");
  ok(res, { token: DB.signToken({ uid: user.id, version: user.sessionVersion || 0 }), user: publicUser(user) });
});

on("POST", "/api/auth/logout", (req, res, body, user) => {
  const { jti, exp } = req.session;
  if (jti) {
    user.revoked = Object.fromEntries(Object.entries(user.revoked || {}).filter(([, until]) => until > DB.now()));
    user.revoked[jti] = exp;
  } else {
    // Tokens issued before per-session IDs cannot be distinguished.
    user.sessionVersion = (user.sessionVersion || 0) + 1;
  }
  ok(res, { ok: true });
});

on("GET", "/api/me", (req, res, _b, user) => ok(res, publicUser(user)));

on("POST", "/api/profile/password", async (req, res, { currentPassword, newPassword }, user) => {
  checkLoginRate("password:" + user.id);
  check(typeof currentPassword === "string" && currentPassword.length > 0 && currentPassword.length <= 256, "请输入当前密码");
  check(typeof newPassword === "string" && newPassword.trim() && newPassword.length >= 8 && newPassword.length <= 256,
    "新密码须为 8–256 位，不能全为空格");
  check(newPassword !== currentPassword, "新密码不能和当前密码相同");
  check(await DB.verifyPassword(user, currentPassword), "当前密码不正确");
  await replacePassword(user, newPassword);
  Workflow.touch(user);
  ok(res, { ok: true });
});

/* 更新个人资料 */
on("POST", "/api/profile", async (req, res, body, user) => {
  if (body.displayName !== undefined) user.displayName = String(body.displayName).trim().slice(0, 24) || user.displayName;
  if (body.email) check(/^[^\s<>@,;]+@[^\s<>@,;]+$/.test(body.email), "邮箱格式错误");
  if (body.email !== undefined) user.email = String(body.email).trim().slice(0, 120);
  Workflow.touch(user);
  ok(res, publicUser(user));
});

/* 导入个人数据（合并：目标/笔记/客户/个人任务/个人时间日志/个人事件） */
on("POST", "/api/import", async (req, res, body, user) => {
  const d = body && body.data ? body.data : {};
  let count = 0;
  const pick = (arr) => Array.isArray(arr) ? arr : [];
  pick(d.goals).forEach((g) => { if (g && g.title) { db.goals.push({ id: DB.uid("g_"), title: String(g.title).slice(0, 120), desc: String(g.desc || ""), color: g.color || "#4f6bff", dueDate: g.dueDate || "", krs: g.krs || [], userId: user.id, createdAt: DB.now(), updatedAt: DB.now() }); count++; } });
  pick(d.notes).forEach((n) => { if (n && n.title) { db.notes.push({ id: DB.uid("n_"), title: String(n.title).slice(0, 120), category: n.category || "随笔", content: String(n.content || ""), pinned: !!n.pinned, userId: user.id, createdAt: DB.now(), updatedAt: DB.now() }); count++; } });
  pick(d.clients).forEach((c) => { if (c && c.title) { db.clients.push({ id: DB.uid("c_"), title: String(c.title).slice(0, 120), org: String(c.org || ""), projectId: null, email: String(c.email || ""), phone: String(c.phone || ""), desc: String(c.desc || ""), userId: user.id, createdAt: DB.now() }); count++; } });
  for (const t of pick(d.tasks)) {
    if (!t?.title || t.projectId) continue;
    Workflow.saveTask(user, { ...t, projectId: null, assigneeId: user.id, collaboratorIds: [], ccIds: [], dependencies: [], milestoneId: null });
    count++;
  }
  pick(d.timeLogs).forEach((l) => { if (l && l.minutes) { db.timeLogs.push({ id: DB.uid("l_"), taskId: null, minutes: Math.round(l.minutes), date: l.date || DB.dayStr(), note: String(l.note || "").slice(0, 200), userId: user.id, createdAt: DB.now() }); count++; } });
  for (const e of pick(d.events)) {
    if (!e?.title || !e.date) continue;
    Calendar.save(user, { title: e.title, date: e.date, desc: e.desc });
    count++;
  }
  ok(res, { ok: true, count });
});

/* ---------- 引导数据（一次拉取可见数据） ---------- */
function projectsFor(user) {
  const ids = new Set(DB.visibleProjectIds(user));
  return db.projects.filter(p => ids.has(p.id)).map(p => Workflow.presentProject(user, p));
}

on("GET", "/api/bootstrap", (req, res, _b, user) => {
  const projects = projectsFor(user);
  const pids = new Set(projects.map(p => p.id));
  const directory = new Map(db.users.map(u => [u.id, directoryEntry(u)]));
  const members = db.projectMembers.filter(m => pids.has(m.projectId)).map(m =>
    ({ ...m, isCc: Workflow.isCopy(m), user: directory.get(m.userId) || null }));
  ok(res, {
    user: publicUser(user),
    allUsers: [...directory.values()],
    columns: db.columns,
    projects,
    tasks: DB.visibleTasks(user).map(t => Workflow.present(user, t)),
    timeLogs: DB.visibleItems(user, "timeLogs"),
    goals: DB.visibleItems(user, "goals"),
    notes: DB.visibleItems(user, "notes"),
    clients: DB.visibleItems(user, "clients"),
    ideas: DB.visibleItems(user, "ideas"),
    canvas: DB.visibleItems(user, "canvas"),
    milestones: DB.visibleItems(user, "milestones"),
    events: DB.visibleItems(user, "events"),
    comments: DB.visibleItems(user, "comments").map(c => ({ ...c, user: directory.get(c.userId) || {} })),
    files: DB.visibleItems(user, "files").map((f) => ({ id: f.id, projectId: f.projectId, name: f.name, size: f.size, mime: f.mime, uploadedBy: f.uploadedBy, createdAt: f.createdAt })),
    retros: DB.visibleItems(user, "retros"),
    mailEnabled: !!(db.mailConfig && db.mailConfig.enabled),
    notifications: db.notifications.filter(n => n.userId === user.id).slice(-50).reverse(),
    members,
    isAdmin: user.role === "owner",
  });
});

/* ---------- 项目 ---------- */
on("GET", "/api/projects", (req, res, _b, user) => ok(res, projectsFor(user)));

on("POST", "/api/projects", async (req, res, body, user) => {
  ok(res, createOnce(user, "project", body, () => Workflow.saveProject(user, body),
    id => projectsFor(user).find(p => p.id === id)));
});
on("PUT", "/api/projects/:id", (req, res, body, user, [id]) => {
  const project = db.projects.find(p => p.id === id);
  check(project, "项目不存在", 404);
  ok(res, Workflow.saveProject(user, body, project));
});
on("POST", "/api/projects/:id/transition", (req, res, body, user, [id]) => {
  const project = DB.editOne("projects", id);
  ok(res, Workflow.transitionProject(user, project, body));
});

on("DELETE", "/api/projects/:id", async (req, res, body, user, m) => {
  const p = db.projects.find((x) => x.id === m[0]);
  if (!p) return fail(res, 404, "项目不存在");
  check(Workflow.presentProject(user, p).permissions.remove, "当前身份或项目状态不允许删除", 403);
  Workflow.checkRevision(p, body);
  db.projects = db.projects.filter((x) => x.id !== p.id);
  delCascade(p.id);
  ok(res, { ok: true });
});

/* ---------- 项目成员 ---------- */
on("GET", "/api/projects/:id/members", (req, res, _b, user, m) => {
  const p = db.projects.find((x) => x.id === m[0]);
  if (!p) return fail(res, 404, "项目不存在");
  if (!DB.canReadProject(user, p.id)) return fail(res, 403, "无权访问");
  const list = db.projectMembers.filter((x) => x.projectId === p.id).map((x) => {
    const u = DB.findUser(x.userId);
    return { projectId: x.projectId, userId: x.userId, role: x.role, isCc: Workflow.isCopy(x), user: u ? directoryEntry(u) : null };
  });
  ok(res, list);
});

on("POST", "/api/projects/:id/members", async (req, res, body, user, m) => {
  const p = db.projects.find((x) => x.id === m[0]);
  if (!p) return fail(res, 404, "项目不存在");
  Workflow.requireProjectEdit(user, p, body);
  const { userId, role } = body;
  check(["editor", "viewer", "owner"].includes(role), "角色无效");
  const roster = Workflow.projectRoster(p.id);
  const editors = roster.memberIds.filter(id => id !== userId);
  const copies = roster.ccIds.filter(id => id !== userId);
  if (role === "editor") editors.push(userId);
  if (role === "viewer") copies.push(userId);
  if (role === "owner") editors.push(p.ownerId);
  Workflow.updateMembers(p, role === "owner" ? userId : p.ownerId, editors, copies);
  ok(res, { ok: true });
});
on("DELETE", "/api/projects/:id/members/:userId", (req, res, body, user, [id, member]) => {
  const p = db.projects.find(x => x.id === id);
  Workflow.requireProjectEdit(user, p, body);
  check(member !== p.ownerId, "请先转移项目负责人");
  const roster = Workflow.projectRoster(id);
  Workflow.updateMembers(p, p.ownerId, roster.memberIds.filter(x => x !== member), roster.ccIds.filter(x => x !== member));
  ok(res, { ok: true });
});

/* ---------- 看板列（全局；管理员可改） ---------- */
on("GET", "/api/columns", (req, res) => ok(res, db.columns));
on("POST", "/api/columns", async (req, res, body, user) => {
  if (user.role !== "owner") return fail(res, 403, "仅管理员可改列");
  if (!body.name) return fail(res, 400, "列名称必填");
  db.columns.push({ id: DB.uid("col_"), name: String(body.name).trim().slice(0, 12), color: body.color || "#4f6bff", order: db.columns.length });
  ok(res, db.columns);
});
on("PUT", "/api/columns/:id", async (req, res, body, user, m) => {
  if (user.role !== "owner") return fail(res, 403, "仅管理员可改列");
  const c = db.columns.find((x) => x.id === m[0]);
  if (!c) return fail(res, 404, "列不存在");
  if (body.name) c.name = String(body.name).trim().slice(0, 12);
  if (body.color) c.color = body.color;
  if (body.order !== undefined) c.order = +body.order;
  ok(res, db.columns);
});
on("DELETE", "/api/columns/:id", async (req, res, _b, user, m) => {
  if (user.role !== "owner") return fail(res, 403, "仅管理员可改列");
  check(!["col_doing", "col_done", "col_todo", "col_review"].includes(m[0]), "系统状态不能删除");
  check(db.columns.some(c => c.id === m[0]), "列不存在", 404);
  if (db.columns.length <= 1) return fail(res, 400, "至少保留一列");
  const target = db.columns[0].id;
  db.tasks.forEach(t => {
    if (!t.projectId && t.colId === m[0]) { t.colId = target; Workflow.touch(t); }
  });
  db.columns = db.columns.filter((x) => x.id !== m[0]).map((x, i) => Object.assign({}, x, { order: i }));
  ok(res, db.columns);
});

/* ---------- 任务 ---------- */
on("GET", "/api/tasks", (req, res, _b, user) => {
  let tasks = DB.visibleTasks(user);
  const url = new URL(req.url, "http://x");
  const pid = url.searchParams.get("projectId");
  if (pid) tasks = tasks.filter((t) => t.projectId === pid);
  ok(res, tasks.map(t => Workflow.present(user, t)));
});

on("POST", "/api/tasks", (req, res, body, user) => {
  const task = createOnce(user, "task", body, () => Workflow.saveTask(user, body), id => taskFor(user, id));
  ok(res, Workflow.present(user, task));
});
on("PUT", "/api/tasks/:id", (req, res, body, user, [id]) => {
  const task = Workflow.saveTask(user, body, taskFor(user, id));
  ok(res, Workflow.present(user, task));
});
on("POST", "/api/tasks/:id/transition", (req, res, body, user, [id]) => {
  const task = Workflow.transition(user, taskFor(user, id), body);
  ok(res, Workflow.present(user, task));
});
function checkLinkedTasks(tasks) {
  check(tasks.every(t => !t.projectId || Workflow.isActive(t)),
    "有关联任务已提交、已验收或项目已锁定，暂时无法删除", 409);
}
on("DELETE", "/api/tasks/:id", (req, res, body, user, [id]) => {
  const t = taskFor(user, id);
  check(Workflow.permissions(user, t).remove, "没有权限", 403);
  Workflow.checkRevision(t, body);
  const linked = db.tasks.filter(x => x.dependencies?.includes(t.id));
  checkLinkedTasks(linked);
  db.tasks = db.tasks.filter((x) => x.id !== t.id);
  linked.forEach(x => {
    x.dependencies = x.dependencies.filter(d => d !== t.id);
    Workflow.touch(x);
  });
  db.timeLogs = db.timeLogs.filter((l) => l.taskId !== t.id);
  removeComments(c => c.taskId === t.id);
  ok(res, { ok: true });
});

/* ---------- 时间日志 ---------- */
on("GET", "/api/timeLogs", (req, res, _b, user) => ok(res, DB.visibleItems(user, "timeLogs")));
on("POST", "/api/timeLogs", async (req, res, body, user) => {
  const minutes = Math.round(+(body.minutes || 0));
  if (!minutes || minutes < 1) return fail(res, 400, "时长无效");
  const taskId = body.taskId || null;
  const t = taskId ? db.tasks.find((x) => x.id === taskId) : null;
  if (taskId && !t) return fail(res, 404, "任务不存在");
  if (t && !Workflow.permissions(user, t).comment) return fail(res, 403, "没有权限");
  const log = { id: DB.uid("l_"), taskId, minutes, date: body.date || DB.dayStr(), note: String(body.note || "").slice(0, 200), userId: user.id, createdAt: DB.now() };
  db.timeLogs.push(log);
  ok(res, log);
});
on("DELETE", "/api/timeLogs/:id", async (req, res, _b, user, m) => {
  const l = db.timeLogs.find((x) => x.id === m[0]);
  if (!l) return fail(res, 404, "记录不存在");
  const t = l.taskId ? db.tasks.find((x) => x.id === l.taskId) : null;
  check(DB.projectOpen(t?.projectId) && (l.userId === user.id || (t && DB.isProjectAdmin(user, t.projectId))), "没有权限", 403);
  db.timeLogs = db.timeLogs.filter((x) => x.id !== l.id);
  ok(res, { ok: true });
});

function updateDetails(user, item, body) {
  if (body.projectId !== undefined && (body.projectId || null) !== (item.projectId || null)) {
    check(Object.hasOwn(item, "projectId") && item.userId === user.id, "只有创建者可以转移项目资源", 403);
    if (body.projectId) check(DB.canWriteProject(user, body.projectId), "无权转移到目标项目", 403);
  }
  for (const [key, value] of Object.entries(body)) {
    if (!["id", "userId", "createdAt", "votes"].includes(key)) item[key] = value;
  }
}

/* ---------- 个人资源（目标/笔记） ---------- */
["goals", "notes"].forEach((col) => {
  on("GET", "/api/" + col, (req, res, _b, user) => ok(res, DB.visibleItems(user, col)));
  on("POST", "/api/" + col, async (req, res, body, user) => {
    if (!body.title) return fail(res, 400, "标题必填");
    const item = Object.assign({
      id: DB.uid(col === "goals" ? "g_" : "n_"), title: String(body.title).trim().slice(0, 120),
      desc: String(body.desc || ""), color: body.color || "#4f6bff", dueDate: body.dueDate || "",
      krs: body.krs || [], userId: user.id, createdAt: DB.now(), updatedAt: DB.now(),
    }, col === "notes" ? { category: body.category || "随笔", content: String(body.content || ""), pinned: !!body.pinned } : {});
    db[col].push(item);
    ok(res, item);
  });
  on("PUT", "/api/" + col + "/:id", async (req, res, body, user, m) => {
    const it = db[col].find((x) => x.id === m[0]);
    if (!it) return fail(res, 404, "不存在");
    if (it.userId !== user.id) return fail(res, 403, "没有权限");
    updateDetails(user, it, body);
    it.updatedAt = DB.now();
    ok(res, it);
  });
  on("DELETE", "/api/" + col + "/:id", async (req, res, _b, user, m) => {
    const it = db[col].find((x) => x.id === m[0]);
    if (!it) return fail(res, 404, "不存在");
    if (it.userId !== user.id) return fail(res, 403, "没有权限");
    db[col] = db[col].filter((x) => x.id !== it.id);
    ok(res, { ok: true });
  });
});

/* ---------- 项目内资源（客户/想法/画布/里程碑/日历事件） ---------- */
function projectResource(col, uidPrefix) {
  on("GET", "/api/" + col, (req, res, _b, user) => ok(res, DB.visibleItems(user, col)));
  on("POST", "/api/" + col, async (req, res, body, user) => {
    if (body.projectId && !DB.canWriteProject(user, body.projectId)) return fail(res, 403, "没有权限");
    if (!body.title && col !== "canvas") return fail(res, 400, "标题必填");
    const item = { ...body, id: DB.uid(uidPrefix), projectId: body.projectId || null, userId: user.id, createdAt: DB.now() };
    db[col].push(item);
    ok(res, item);
  });
  on("PUT", "/api/" + col + "/:id", async (req, res, body, user, m) => {
    const it = db[col].find((x) => x.id === m[0]);
    if (!it) return fail(res, 404, "不存在");
    if (!DB.canEditItem(user, it)) return fail(res, 403, "没有权限");
    if (col === "milestones" && body.projectId !== undefined && (body.projectId || null) !== it.projectId) {
      check(!db.tasks.some(t => t.milestoneId === it.id), "请先解除里程碑与任务的关联", 409);
    }
    updateDetails(user, it, body);
    ok(res, it);
  });
  on("DELETE", "/api/" + col + "/:id", async (req, res, _b, user, m) => {
    const it = db[col].find((x) => x.id === m[0]);
    if (!it) return fail(res, 404, "不存在");
    if (!DB.canEditItem(user, it)) return fail(res, 403, "没有权限");
    if (col === "milestones") {
      const linked = db.tasks.filter(t => t.milestoneId === it.id);
      checkLinkedTasks(linked);
      linked.forEach(t => { t.milestoneId = null; Workflow.touch(t); });
    }
    db[col] = db[col].filter((x) => x.id !== it.id);
    ok(res, { ok: true });
  });
}
projectResource("clients", "c_");
projectResource("ideas", "i_");
projectResource("milestones", "ms_");
projectResource("retros", "rt_");

on("GET", "/api/events", (req, res, _b, user) => ok(res, DB.visibleItems(user, "events")));
on("POST", "/api/events", (req, res, body, user) => {
  ok(res, createOnce(user, "event", body, () => Calendar.save(user, body),
    id => db.events.find(e => e.id === id && e.userId === user.id)));
});
on("PUT", "/api/events/:id", (req, res, body, user, [id]) => {
  const event = DB.editOne("events", id);
  check(event, "日程不存在", 404);
  ok(res, Calendar.save(user, body, event));
});
on("DELETE", "/api/events/:id", (req, res, body, user, [id]) => {
  const event = db.events.find(e => e.id === id);
  check(event, "日程不存在", 404);
  Calendar.remove(user, event, body);
  ok(res, { ok: true });
});
on("GET", "/api/calendar/subscription", (req, res, _b, user) => ok(res, { enabled: !!user.calendarKey }));
on("POST", "/api/calendar/subscription", (req, res, _b, user) => ok(res, Calendar.issue(user)));
on("DELETE", "/api/calendar/subscription", (req, res, _b, user) => {
  delete user.calendarKey;
  ok(res, { ok: true });
});

/* 画布特殊处理：type 校验 */
on("POST", "/api/canvas", async (req, res, body, user) => {
  if (body.projectId && !DB.canWriteProject(user, body.projectId)) return fail(res, 403, "没有权限");
  const type = ["swot", "lean", "bmc", "value_prop", "customer_journey", "empathy", "lean_startup"].includes(body.type) ? body.type : "swot";
  const item = { id: DB.uid("cv_"), projectId: body.projectId || null, type, cells: body.cells || {}, userId: user.id, createdAt: DB.now() };
  db.canvas.push(item);
  ok(res, item);
});

/* 画布更新 / 删除（前端 makeProjectResource 生成 PUT/DELETE 调用，需补齐） */
on("PUT", "/api/canvas/:id", async (req, res, body, user, m) => {
  const it = db.canvas.find((x) => x.id === m[0]);
  if (!it) return fail(res, 404, "不存在");
  if (!DB.canEditItem(user, it)) return fail(res, 403, "没有权限");
  updateDetails(user, it, body);
  ok(res, it);
});
on("DELETE", "/api/canvas/:id", async (req, res, _b, user, m) => {
  const it = db.canvas.find((x) => x.id === m[0]);
  if (!it) return fail(res, 404, "不存在");
  if (!DB.canEditItem(user, it)) return fail(res, 403, "没有权限");
  db.canvas = db.canvas.filter((x) => x.id !== it.id);
  ok(res, { ok: true });
});

/* 想法投票 */
on("POST", "/api/ideas/:id/vote", async (req, res, _b, user, m) => {
  const it = db.ideas.find((x) => x.id === m[0]);
  if (!it) return fail(res, 404, "想法不存在");
  if (!DB.canEditItem(user, it)) return fail(res, 403, "没有权限");
  it.votes = it.votes || [];
  const i = it.votes.indexOf(user.id);
  if (i >= 0) it.votes.splice(i, 1);
  else it.votes.push(user.id);
  ok(res, { votes: it.votes });
});

/* ---------- 评论 ---------- */
// A single multipart request keeps attachment bytes out of JSON, the database
// and the project file library. The task permission is rechecked at commit.
async function readCommentForm(req, user, taskId) {
  const task = db.tasks.find(t => t.id === taskId);
  check(task && Workflow.permissions(user, task).comment, "没有权限", 403);
  check(task.projectId, "只有项目任务支持评论附件");
  const raw = await readBody(req, CommentAttachments.maxBytes + 64 * 1024);
  let form;
  try {
    form = await new Response(raw, { headers: { "Content-Type": req.headers["content-type"] } }).formData();
  } catch {
    check(false, "附件表单无法解析，请重新选择文件");
  }
  for (const key of form.keys()) check(["content", "requestId", "attachments"].includes(key), "评论字段无效");
  check(form.getAll("content").length <= 1 && form.getAll("requestId").length <= 1, "评论字段重复");
  const content = form.get("content") ?? "";
  const requestId = form.get("requestId") ?? undefined;
  check(typeof content === "string" && (requestId === undefined || typeof requestId === "string"), "评论字段无效");
  const files = form.getAll("attachments");
  const error = CommentAttachments.validate(files);
  if (error) check(false, error.message, error.status);
  req.commentFiles = await Promise.all(files.map(async file => {
    const bytes = Buffer.from(await file.arrayBuffer());
    return { name: file.name.trim(), bytes, digest: createHash("sha256").update(bytes).digest("hex") };
  }));
  return { content, requestId };
}

function removeComments(matches) {
  db.comments = db.comments.filter(comment => {
    if (!matches(comment)) return true;
    for (const file of comment.attachments || []) removeFile(file.id);
    return false;
  });
}

on("GET", "/api/tasks/:id/comments", (req, res, _b, user, m) => {
  const t = db.tasks.find((x) => x.id === m[0]);
  if (!t) return fail(res, 404, "任务不存在");
  if (!DB.canReadTask(user, t)) return fail(res, 403, "没有权限");
  const list = db.comments.filter((c) => c.taskId === t.id).sort((a, b) => a.createdAt - b.createdAt).map((c) => {
    const u = DB.findUser(c.userId);
    return Object.assign({}, c, { user: u ? directoryEntry(u) : null });
  });
  ok(res, list);
});
on("POST", "/api/tasks/:id/comments", async (req, res, body, user, m) => {
  const t = DB.editOne("tasks", m[0]);
  if (!t) return fail(res, 404, "任务不存在");
  if (!Workflow.permissions(user, t).comment) return fail(res, 403, "没有权限");
  const files = req.commentFiles || [];
  check(body.attachments === undefined && body.attachment === undefined && body.attachmentId === undefined, "附件格式无效");
  check(!files.length || t.projectId, "只有项目任务支持评论附件");
  const content = String(body.content || "").trim();
  check(content || files.length, "请输入评论或添加附件");
  check(content.length <= 2000, "评论不能超过 2000 字");
  const receipt = files.length ? { ...body, attachments: files.map(({ name, digest }) => ({ name, digest })) } : body;
  const uploads = [];
  const c = createOnce(user, "comment:" + t.id, receipt, () => {
    const item = { id: DB.uid("cm_"), taskId: t.id, projectId: t.projectId, userId: user.id, content, createdAt: DB.now() };
    if (files.length) {
      item.attachments = files.map(({ name, bytes }) => {
        const id = DB.uid("att_");
        uploads.push({ id, bytes });
        return { id, name, size: bytes.length };
      });
    }
    DB.append("comments", item);
    Workflow.announce(t, user, "新评论", content || `${files.length} 个附件`);
    return item;
  }, id => db.comments.find(comment => comment.id === id && comment.taskId === t.id));
  for (const { id, bytes } of uploads) await storeFile(id, bytes);
  const u = DB.findUser(c.userId);
  ok(res, Object.assign({}, c, { user: u ? directoryEntry(u) : null }));
});
on("DELETE", "/api/comments/:id", async (req, res, _b, user, m) => {
  const c = db.comments.find((x) => x.id === m[0]);
  if (!c) return fail(res, 404, "评论不存在");
  check(Workflow.permissions(user, taskFor(user, c.taskId)).comment, "没有权限", 403);
  if (c.userId !== user.id && !DB.isProjectAdmin(user, c.projectId)) return fail(res, 403, "没有权限");
  removeComments(item => item.id === c.id);
  ok(res, { ok: true });
});

on("GET", "/api/comments/:id/attachments/:fileId", (req, res, _b, user, [id, fileId]) => {
  const comment = db.comments.find(c => c.id === id);
  const file = comment?.attachments?.find(f => f.id === fileId);
  check(file, "附件不存在", 404);
  check(DB.canReadTask(user, db.tasks.find(t => t.id === comment.taskId)), "没有权限", 403);
  downloadFile(res, file);
});

async function storeFile(id, bytes) {
  await fs.promises.mkdir(FILE_DIR, { recursive: true, mode: 0o700 });
  const fp = path.join(FILE_DIR, id + ".bin");
  const handle = await fs.promises.open(fp, "wx", 0o600);
  DB.onRollback(() => fs.promises.rm(fp, { force: true }));
  try { await handle.writeFile(bytes); }
  finally { await handle.close(); }
}

function removeFile(id) {
  DB.afterCommit(() => fs.promises.rm(path.join(FILE_DIR, id + ".bin"), { force: true }));
}

/* ---------- 文件 ---------- */
on("GET", "/api/files", (req, res, _b, user) => {
  ok(res, DB.visibleItems(user, "files").map((f) => ({ id: f.id, projectId: f.projectId, name: f.name, size: f.size, mime: f.mime, uploadedBy: f.uploadedBy, createdAt: f.createdAt })));
});
on("POST", "/api/files", async (req, res, body, user) => {
  const { name, mime, data, projectId } = body || {};
  if (!name || !data) return fail(res, 400, "缺少文件名或内容");
  if (projectId && !DB.canWriteProject(user, projectId)) return fail(res, 403, "没有权限");
  const buf = Buffer.from(String(data), "base64");
  if (buf.length > 50 * 1024 * 1024) return fail(res, 400, "文件超过 50MB 上限");
  const id = DB.uid("f_");
  await storeFile(id, buf);
  const f = { id, userId: user.id, projectId: projectId || null, name: String(name).slice(0, 160), size: buf.length, mime: mime || "application/octet-stream", uploadedBy: user.id, createdAt: DB.now() };
  db.files.push(f);
  ok(res, { id: f.id, projectId: f.projectId, name: f.name, size: f.size, mime: f.mime, uploadedBy: f.uploadedBy, createdAt: f.createdAt });
});
on("DELETE", "/api/files/:id", async (req, res, _b, user, m) => {
  const f = db.files.find((x) => x.id === m[0]);
  if (!f) return fail(res, 404, "文件不存在");
  if (!DB.canEditItem(user, f)) return fail(res, 403, "没有权限");
  db.files = db.files.filter((x) => x.id !== f.id);
  removeFile(f.id);
  ok(res, { ok: true });
});
on("GET", "/api/files/:id/download", (req, res, _b, user, m) => {
  const f = db.files.find((x) => x.id === m[0]);
  if (!f) return fail(res, 404, "文件不存在");
  if (!DB.canReadItem(user, f)) return fail(res, 403, "没有权限");
  downloadFile(res, f);
});

function downloadFile(res, f) {
  const fp = path.join(FILE_DIR, f.id + ".bin");
  if (!fs.existsSync(fp)) return fail(res, 404, "文件已丢失");
  res.writeHead(200, {
    "Content-Type": "application/octet-stream",
    "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(f.name).replace(/['()*]/g, ch => "%" + ch.charCodeAt(0).toString(16))}`,
  });
  fs.createReadStream(fp).on("error", () => res.destroy()).pipe(res);
}

/* ---------- 通知 ---------- */
on("GET", "/api/notifications", (req, res, _b, user) => {
  if (new URL(req.url, "http://localhost").searchParams.has("latest")) {
    const last = db.notifications.findLast(n => n.userId === user.id);
    return ok(res, last ? [{ id: last.id }] : []);
  }
  ok(res, db.notifications.filter(n => n.userId === user.id).slice(-100).reverse());
});
on("POST", "/api/notifications/:id/read", async (req, res, _b, user, m) => {
  const n = db.notifications.find((x) => x.id === m[0] && x.userId === user.id);
  if (n) n.read = true;
  ok(res, { ok: true });
});
on("POST", "/api/notifications/read-all", async (req, res, _b, user) => {
  db.notifications.forEach((n) => { if (n.userId === user.id) n.read = true; });
  ok(res, { ok: true });
});

/* ---------- Agent（技能 / 规则 / 对话） ---------- */
const agentCfg = () => db.agentConfig || (db.agentConfig = { llm: null });

on("GET", "/api/agent/bootstrap", (req, res, _b, user) => {
  const cfg = db.agentConfig || {};
  ok(res, {
    skills: Object.keys(Agent.SKILLS).map((k) => ({ name: k, label: Agent.SKILLS[k].label, icon: Agent.SKILLS[k].icon, desc: Agent.SKILLS[k].desc, params: Agent.SKILLS[k].params })),
    rules: user.role === "owner" ? db.agentRules : [],
    logs: Agent.visibleLogs(user).slice().reverse().slice(0, 50),
    projects: db.projects.filter((p) => DB.canReadProject(user, p.id)).map((p) => ({ id: p.id, name: p.name })),
    llm: cfg.llm ? { provider: cfg.llm.provider, baseUrl: cfg.llm.baseUrl, model: cfg.llm.model, enabled: !!cfg.llm.enabled, hasKey: !!(cfg.llm.apiKey) } : { enabled: false, hasKey: false },
    isOwner: user.role === "owner",
  });
});

on("POST", "/api/agent/run", async (req, res, body, user) => {
  const { skill, params } = body || {};
  if (!Agent.findSkill(skill)) return fail(res, 404, "技能不存在");
  try {
    const result = Agent.runSkill(user, skill, params || {});
    ok(res, Object.assign({ ok: true }, result));
  } catch (e) { fail(res, e.status || 400, e.message); }
});

/* 执行技能给出的建议动作（复用工具注册表，权限内建校验） */
on("POST", "/api/agent/action", async (req, res, body, user) => {
  const { tool, args } = body || {};
  const t = Agent.findTool(tool);
  if (!t) return fail(res, 404, "工具不存在");
  try {
    const result = t.run({ user, notify }, args || {});
    if (result && result.ok === false) return fail(res, 403, result.error || "执行失败");
    ok(res, Object.assign({ ok: true }, result));
  } catch (e) { fail(res, e.status || 400, e.message); }
});

on("POST", "/api/agent/chat", async (req, res, body, user) => {
  const text = String((body || {}).text || "").trim();
  check(text && text.length <= 16000, "请输入 1 至 16000 字的内容");
  const sessionId = String((body || {}).sessionId || "").slice(0, 64);
  const requestId = String((body || {}).requestId || "").slice(0, 64);
  const cfg = (db.agentConfig && db.agentConfig.llm) || {};
  if (cfg.enabled && cfg.apiKey) {
    try {
      const llmRes = await Agent.llmChat(user, sessionId, text, requestId, notify);
      if (llmRes) return ok(res, llmRes);
    } catch (e) { /* 降级到确定性引擎 */ }
  }
  const answer = await DB.write(() => {
    const actor = auth(req, { buffered: true });
    return Agent.intentChat(actor, sessionId, text, requestId);
  });
  ok(res, answer);
});

on("GET", "/api/agent/rules", (req, res, _b, user) => ok(res, user.role === "owner" ? db.agentRules : []));
on("POST", "/api/agent/rules", async (req, res, body, user) => {
  if (user.role !== "owner") return fail(res, 403, "仅管理员可配置自动化");
  const { name, cron, skill, params, enabled } = body || {};
  if (!name || !String(name).trim()) return fail(res, 400, "规则名称必填");
  if (!skill || !Agent.findSkill(skill)) return fail(res, 400, "技能无效");
  const rule = { id: DB.uid("r_"), name: String(name).trim().slice(0, 40), triggerType: "cron", cron: cron || "0 9 * * *", skill, params: params || {}, enabled: enabled !== false, lastRun: 0, lastStatus: "", lastMessage: "", createdAt: DB.now() };
  db.agentRules = db.agentRules || [];
  db.agentRules.push(rule);
  ok(res, rule);
});
on("PUT", "/api/agent/rules/:id", async (req, res, body, user, m) => {
  if (user.role !== "owner") return fail(res, 403, "仅管理员可配置自动化");
  const r = (db.agentRules || []).find((x) => x.id === m[0]);
  if (!r) return fail(res, 404, "规则不存在");
  ["name", "cron", "skill", "params"].forEach((k) => { if (body[k] !== undefined) r[k] = body[k]; });
  if (body.enabled !== undefined) r.enabled = !!body.enabled;
  ok(res, r);
});
on("DELETE", "/api/agent/rules/:id", async (req, res, _b, user, m) => {
  if (user.role !== "owner") return fail(res, 403, "仅管理员可配置自动化");
  db.agentRules = (db.agentRules || []).filter((x) => x.id !== m[0]);
  ok(res, { ok: true });
});

on("GET", "/api/agent/logs", (req, res, _b, user) => ok(res, Agent.visibleLogs(user).slice().reverse().slice(0, 100)));
/* 清空执行日志（仅管理员；执行统计随日志归零） */
on("DELETE", "/api/agent/logs", async (req, res, _b, user) => {
  if (user.role !== "owner") return fail(res, 403, "仅管理员可清空日志");
  ok(res, Agent.clearLogs());
});
/* 重置当前用户会话（清空对话时调用，避免残留多轮追问状态） */
on("POST", "/api/agent/session/clear", async (req, res, body, user) => {
  ok(res, Agent.clearSession(user.id, (body || {}).sessionId));
});
on("GET", "/api/agent/stats", (req, res, _b, user) => ok(res, Agent.stats(user)));
on("GET", "/api/agent/audit", (req, res, _b, user) => ok(res, Agent.auditReport()));
on("POST", "/api/agent/controls", async (req, res, body, user) => {
  if (user.role !== "owner") return fail(res, 403, "仅管理员可配置");
  ok(res, Agent.setControls(body || {}));
});
on("POST", "/api/agent/config", async (req, res, body, user) => {
  if (user.role !== "owner") return fail(res, 403, "仅管理员可配置");
  const cfg = agentCfg();
  const llm = body && body.llm;
  if (llm) {
    if (llm.baseUrl) check(/^https:\/\//i.test(llm.baseUrl), "模型服务需要 HTTPS 地址");
    cfg.llm = {
      provider: llm.provider || cfg.llm?.provider || "deepseek",
      baseUrl: llm.baseUrl || cfg.llm?.baseUrl || "",
      model: llm.model || cfg.llm?.model || "",
      apiKey: llm.apiKey !== undefined ? llm.apiKey : (cfg.llm?.apiKey || ""),
      enabled: !!llm.enabled,
    };
  }
  ok(res, { enabled: !!(cfg.llm && cfg.llm.enabled), hasKey: !!(cfg.llm && cfg.llm.apiKey) });
});

/* ---------- CSV 导入 / 导出 ---------- */
function parseCSV(text) {
  const rows = [];
  let cur = "", row = [], inQ = false;
  const t = String(text || "");
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (inQ) {
      if (c === '"') { if (t[i + 1] === '"') { cur += '"'; i++; } else inQ = false; }
      else cur += c;
    } else if (c === '"') inQ = true;
    else if (c === ",") { row.push(cur); cur = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && t[i + 1] === "\n") i++;
      row.push(cur); cur = "";
      if (row.some((x) => String(x).trim() !== "")) rows.push(row);
      row = [];
    } else cur += c;
  }
  row.push(cur);
  if (row.some((x) => String(x).trim() !== "")) rows.push(row);
  return rows;
}
const csvEsc = (v) => { const s = String(v ?? "").replace(/^\s*[=+@-]/, "'$&"); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };

on("POST", "/api/import-csv", async (req, res, body, user) => {
  const { csv, projectId } = body || {};
  if (!csv) return fail(res, 400, "缺少 CSV 内容");
  if (projectId && !DB.canWriteProject(user, projectId)) return fail(res, 403, "没有权限");
  const rows = parseCSV(csv);
  if (!rows.length) return fail(res, 400, "CSV 为空");
  const header = rows[0].map((h) => h.trim().toLowerCase());
  const idx = (name) => header.indexOf(name);
  const colMap = {}; db.columns.forEach((c) => { colMap[c.name] = c.id; colMap[c.id] = c.id; });
  const priMap = { 高: "high", high: "high", 中: "mid", mid: "mid", 低: "low", low: "low" };
  const created = [], errors = [];
  rows.slice(1).forEach((r, ri) => {
    try {
      const get = (name) => { const i = idx(name); return i >= 0 ? (r[i] || "").trim() : ""; };
      const title = get("标题") || get("title");
      if (!title) { errors.push(`第 ${ri + 2} 行：缺少标题`); return; }
      const t = {
        title: title.slice(0, 200), desc: get("描述") || get("desc"),
        projectId: projectId || null,
        colId: colMap[get("状态") || get("col")] || db.columns[0].id,
        priority: priMap[get("优先级") || get("priority")] || "mid",
        dueDate: get("截止日期") || get("dueDate") || "", startDate: get("开始日期") || get("startDate") || "",
        tags: (get("标签") || get("tags") || "").split(/[;；|]/).map((x) => x.trim()).filter(Boolean),
        subtasks: [], assigneeId: null, dependencies: [], milestoneId: null,
        createdAt: DB.now(), completedAt: null, order: db.tasks.length,
      };
      const assignee = get("负责人") || get("assignee");
      if (assignee) {
        const u = DB.findUserByName(assignee) || db.users.find((x) => x.displayName === assignee);
        if (u) t.assigneeId = u.id;
      }
      const msName = get("里程碑") || get("milestone");
      if (msName && projectId) {
        const ms = db.milestones.find((x) => x.projectId === projectId && x.title === msName);
        if (ms) t.milestoneId = ms.id;
      }
      if (projectId) t.colId = "col_doing";
      Workflow.saveTask(user, t);
      created.push(t.title);
    } catch (e) { errors.push(`第 ${ri + 2} 行：${e.message}`); }
  });
  ok(res, { created: created.length, errors });
});

on("GET", "/api/tasks/export.csv", (req, res, _b, user) => {
  const tasks = DB.visibleTasks(user);
  const lines = ["标题,描述,优先级,截止日期,开始日期,状态,负责人,标签,里程碑"];
  const colName = (id) => { if (id === "col_review") return "待验收"; const c = db.columns.find((x) => x.id === id); return c ? c.name : id; };
  const priName = { high: "高", mid: "中", low: "低" };
  tasks.forEach((t) => {
    const assignee = t.assigneeId ? (DB.findUser(t.assigneeId) || {}).displayName || "" : "";
    const ms = t.milestoneId ? (db.milestones.find((x) => x.id === t.milestoneId) || {}).title || "" : "";
    lines.push([t.title, t.desc, priName[t.priority] || t.priority, t.dueDate, t.startDate, colName(t.colId), assignee, (t.tags || []).join(";"), ms].map(csvEsc).join(","));
  });
  res.writeHead(200, { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="tasks.csv"' });
  res.end("\uFEFF" + lines.join("\r\n")); // BOM 便于 Excel 识别中文
});

/* ---------- 报告中心 ---------- */
on("GET", "/api/reports", (req, res, _b, user) => {
  const pids = new Set(DB.visibleProjectIds(user));
  const tasks = DB.visibleTasks(user);
  const byTask = new Map(tasks.map(t => [t.id, t]));
  const logs = db.timeLogs.filter(l => user.globalRead || l.userId === user.id || byTask.has(l.taskId));
  const byProject = new Map();
  const byUser = new Map();
  const byDay = new Map();
  const taskCounts = new Map();
  const today = DB.dayStr();
  for (const task of tasks) {
    const counts = taskCounts.get(task.projectId) || { tasks: 0, done: 0, overdue: 0 };
    counts.tasks++;
    if (task.colId === "col_done") counts.done++;
    if (task.dueDate && task.dueDate < today && Workflow.isActive(task)) counts.overdue++;
    taskCounts.set(task.projectId, counts);
  }
  for (const log of logs) {
    byDay.set(log.date, (byDay.get(log.date) || 0) + log.minutes);
    const project = byTask.get(log.taskId)?.projectId;
    if (project !== undefined) byProject.set(project, (byProject.get(project) || 0) + log.minutes);
    byUser.set(log.userId, (byUser.get(log.userId) || 0) + log.minutes);
  }
  const projects = db.projects.filter((p) => pids.has(p.id));


  // 最近 30 天工时
  const timeByDay = [];
  for (let i = 29; i >= 0; i--) {
    const d = new Date(); d.setDate(d.getDate() - i);
    const p = (n) => String(n).padStart(2, "0");
    const ds = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
    timeByDay.push({ date: ds, minutes: byDay.get(ds) || 0 });
  }
  const minutesOf = (list) => list.reduce((s, x) => s + (x.minutes || 0), 0);

  ok(res, {
    timeByDay,
    timeByProject: projects.map((p) => ({ id: p.id, name: p.name, minutes: byProject.get(p.id) || 0 })),
    timeByUser: db.users.filter(u => byUser.has(u.id)).map(u => ({ id: u.id, name: u.displayName, minutes: byUser.get(u.id) })),
    projects: projects.map((p) => {
      const counts = taskCounts.get(p.id) || { tasks: 0, done: 0, overdue: 0 };
      return { id: p.id, name: p.name, color: p.color, ...counts,
        progress: counts.tasks ? Math.round(counts.done / counts.tasks * 100) : 0,
        minutes: byProject.get(p.id) || 0 };
    }),
    clients: DB.visibleItems(user, "clients").map((c) => {
      return { id: c.id, title: c.title, projectName: c.projectId ? (db.projects.find((p) => p.id === c.projectId) || {}).name : "个人",
        tasks: taskCounts.get(c.projectId)?.tasks || 0, minutes: byProject.get(c.projectId) || 0 };
    }),
    totals: { tasks: tasks.length, done: tasks.filter((t) => t.colId === "col_done").length, overdue: tasks.filter((t) => t.dueDate && t.dueDate < today && Workflow.isActive(t)).length, minutes: minutesOf(logs) },
  });
});

/* ---------- 邮件通知配置 ---------- */
on("GET", "/api/mail/config", (req, res, _b, user) => {
  if (user.role !== "owner") return ok(res, { enabled: false });
  const c = db.mailConfig;
  ok(res, c ? { enabled: !!c.enabled, host: c.host, port: c.port, user: c.user, from: c.from, ssl: !!c.ssl, hasPass: !!(c.pass) } : { enabled: false });
});
on("POST", "/api/mail/config", async (req, res, body, user) => {
  if (user.role !== "owner") return fail(res, 403, "仅管理员可配置");
  const cur = db.mailConfig || {};
  db.mailConfig = {
    enabled: !!body.enabled,
    host: String(body.host || cur.host || "").trim(),
    port: parseInt(body.port || cur.port || (body.ssl ? 465 : 25), 10),
    user: String(body.user !== undefined ? body.user : (cur.user || "")).trim(),
    pass: body.pass ? String(body.pass) : (cur.pass || ""),
    from: String(body.from || cur.from || "no-reply@localhost").trim(),
    ssl: !!body.ssl,
  };
  ok(res, { ok: true });
});
on("POST", "/api/mail/test", async (req, res, _b, user) => {
  check(user.role === "owner", "仅管理员可以测试邮件", 403);
  const cfg = db.mailConfig;
  if (!cfg || !cfg.enabled || !cfg.host) return fail(res, 400, "请先配置 SMTP");
  if (!user.email) return fail(res, 400, "请先在设置中填写你的邮箱");
  try {
    await Mail.sendMail(cfg, user.email, "【灵犀工作台】测试邮件", "这是一封测试邮件，SMTP 配置可用。");
    ok(res, { ok: true });
  } catch (e) { fail(res, 400, "发送失败：" + e.message); }
});

/* ---------- 用户管理（管理员） ---------- */
on("GET", "/api/users", (req, res, _b, user) => {
  if (user.role !== "owner") return fail(res, 403, "仅管理员可见");
  ok(res, db.users.map(publicUser));
});
on("POST", "/api/users", async (req, res, body, user) => {
  check(user.role === "owner", "仅管理员可创建账号", 403);
  ok(res, publicUser(await createAccount(body)));
});
on("PUT", "/api/users/:id", async (req, res, body, user, [id]) => {
  check(user.role === "owner", "仅超级管理员可管理账号", 403);
  const target = DB.findUser(id);
  check(target, "账号不存在", 404);
  check(target.role !== "owner" && id !== user.id, "请在设置中维护本人资料和密码", 403);
  check(Number.isInteger(body.expectedRevision), "请刷新账号列表", 409);
  Workflow.checkRevision(target, body);
  const keys = Object.keys(body).filter(k => k !== "expectedRevision");
  check(keys.length && keys.every(k => ["username", "displayName", "email", "disabled", "newPassword"].includes(k)), "账号字段无效");
  if (keys.includes("disabled") || keys.includes("newPassword")) {
    check(keys.length === 1, "请单独变更账号状态或密码");
    if (keys.includes("disabled")) {
      check(typeof body.disabled === "boolean", "账号状态无效");
      target.disabled = body.disabled;
      if (target.disabled) invalidateAccess(target);
    } else await replacePassword(target, body.newPassword);
  } else {
    if (body.username !== undefined && body.username !== target.username) {
      target.username = checkPhone(body.username, target);
      invalidateAccess(target);
    }
    if (body.displayName !== undefined) {
      check(typeof body.displayName === "string" && body.displayName.trim() && body.displayName.trim().length <= 24, "昵称须为 1–24 位");
      target.displayName = body.displayName.trim();
    }
    if (body.email !== undefined) {
      check(typeof body.email === "string" && body.email.length <= 120 && (!body.email || /^[^\s<>@,;]+@[^\s<>@,;]+$/.test(body.email)), "邮箱格式错误");
      target.email = body.email;
    }
  }
  Workflow.touch(target);
  ok(res, publicUser(target));
});

/* ---------- 示例数据（管理员一键填充） ---------- */
on("POST", "/api/seed", async (req, res, _b, user) => {
  if (user.role !== "owner") return fail(res, 403, "仅管理员可填充示例数据");
  if (db.projects.length || db.tasks.length) return fail(res, 400, "已有数据，请先在设置中清空");
  const p = { id: DB.uid("p_"), name: "灵思Agent 平台", desc: "本地化 AI 研究助手平台，打磨核心体验与 UI 细节。", color: "#4f6bff", status: "active", ownerId: user.id, createdAt: DB.now() };
  db.projects.push(p);
  db.projectMembers.push({ projectId: p.id, userId: user.id, role: "owner" });
  const mk = (title, desc, colId, priority, dueDate, startDate, tags, assigneeId) => ({
    id: DB.uid("t_"), title, desc, projectId: p.id, colId, priority, dueDate, startDate,
    tags, subtasks: [], assigneeId: assigneeId || null, createdAt: DB.now(), completedAt: null, order: db.tasks.length,
  });
  db.tasks.push(
    mk("优化看板拖拽体验", "为看板卡片增加平滑的拖拽过渡动画。", "col_doing", "high", DB.dayStr(), DB.dayStr(), ["前端", "UI"]),
    mk("完成产品周报", "汇总本周进展与下周计划。", "col_todo", "mid", DB.dayStr(), "", ["汇报"]),
    mk("评审新版 UI 方案", "对齐字节跳动风格的视觉与动效细节。", "col_todo", "high", DB.dayStr(), "", ["UI", "评审"]),
    mk("整理知识库文档目录", "为笔记建立清晰的分类体系。", "col_done", "mid", DB.dayStr(), "", ["知识库"]),
  );
  for (const t of db.tasks.filter(t => t.projectId === p.id)) {
    Object.assign(t, { dispatcherId: user.id, assigneeId: user.id, ccIds: [], collaboratorIds: [], history: [] });
    if (t.colId !== "col_done") t.colId = "col_doing";
  }
  db.goals.push({ id: DB.uid("g_"), title: "打造体验一流的协作工作台", desc: "让每个功能都有清晰的入口与流畅的交互。", color: "#4f6bff", dueDate: "", krs: [
    { id: DB.uid("k_"), title: "完成核心模块开发", value: 70 }, { id: DB.uid("k_"), title: "多轮 UI 打磨", value: 40 },
  ], userId: user.id, createdAt: DB.now(), updatedAt: DB.now() });
  db.notes.push({ id: DB.uid("n_"), title: "设计原则", content: "## 设计原则\n\n- **克制的动效**：所有动画不超过 0.3s\n- **信息密度适中**：一屏之内呈现最重要的信息\n- **随时可继续**：关闭页面后重新打开，一切都在原地\n\n> 好的工具让人忘记工具本身。", category: "产品", pinned: true, userId: user.id, createdAt: DB.now(), updatedAt: DB.now() });
  db.milestones.push({ id: DB.uid("ms_"), projectId: p.id, title: "v1.0 里程碑", desc: "核心功能稳定可用", startDate: DB.dayStr(), endDate: "", color: "#8b5cf6", createdAt: DB.now() });
  ok(res, { ok: true });
});

/* ================= 请求分发 ================= */
const attempts = new Map();
function checkLoginRate(address) {
  const time = Date.now();
  for (const [ip, entry] of attempts) if (entry.until < time) attempts.delete(ip);
  const entry = attempts.get(address) || { count: 0, until: time + 60_000 };
  attempts.set(address, entry);
  check(++entry.count <= 40, "尝试过于频繁，请稍后再试", 429);
}

function validateInput(value, depth = 0) {
  check(depth < 24, "数据层级过深");
  if (!value || typeof value !== "object") return;
  for (const [key, child] of Object.entries(value)) {
    check(!["__proto__", "constructor", "prototype"].includes(key), "字段无效");
    if (key === "color") check(/^#[\da-f]{6}$/i.test(child), "颜色无效");
    validateInput(child, depth + 1);
  }
}

async function handleApi(req, res, pathname) {
  const feed = pathname.match(/^\/api\/calendar\/feed\/([a-zA-Z0-9_-]{43})\.ics$/);
  if (feed && ["GET", "HEAD"].includes(req.method)) {
    const data = Calendar.feed(feed[1]);
    res.writeHead(200, { "Content-Type": "text/calendar; charset=utf-8", "Content-Length": Buffer.byteLength(data) });
    res.end(req.method === "GET" ? data : undefined);
    return;
  }
  const route = routes.find(r => r.method === req.method && r.rx.test(pathname));
  check(route, "接口不存在", 404);
  const params = pathname.match(route.rx).slice(1);
  const anonymous = ["/api/auth/register", "/api/auth/login"].includes(pathname);
  if (anonymous) checkLoginRate(req.socket.remoteAddress);
  const user = anonymous ? null : auth(req, res);
  if (!anonymous && !user) return;
  if (req.method === "GET") {
    const viewer = pathname.startsWith("/api/agent/") ? user : DB.reader(user);
    return route.handler(req, res, null, viewer, params);
  }

  let body;
  if (route.pattern === "/api/tasks/:id/comments" && /^multipart\/form-data\b/i.test(req.headers["content-type"])) {
    body = await readCommentForm(req, user, params[0]);
  } else {
    const raw = await readBody(req, pathname === "/api/files" ? 70 * 1024 * 1024 : 4 * 1024 * 1024);
    try { body = raw.length ? JSON.parse(raw.toString("utf8")) : {}; }
    catch { return fail(res, 400, "JSON 解析失败"); }
  }
  check(body && typeof body === "object" && !Array.isArray(body), "无效请求");
  validateInput(body);
  // Slow external I/O must not stall unrelated writes. LLM mutations require
  // confirmation via /agent/action. Only the local chat fallback writes here.
  if (pathname === "/api/agent/chat" || pathname === "/api/mail/test") {
    return route.handler(req, res, body, user, params);
  }
  const result = await DB.write(async () => {
    const output = { buffered: true };
    const actor = anonymous ? null : auth(req, output);
    await route.handler(req, output, body, actor, params);
    return output.result;
  });
  ok(res, result);
}

function serveStatic(req, res, pathname) {
  const file = pathname === "/" ? "/index.html" : pathname;
  check(req.method === "GET" || req.method === "HEAD", "请求方法无效", 405);
  check(/^\/(?:index\.html|js\/[\w.-]+\.js|css\/[\w.-]+\.css)$/.test(file), "资源不存在", 404);
  const types = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript" };
  const stream = fs.createReadStream(path.join(ROOT, file));
  stream.on("error", () => res.headersSent ? res.destroy() : fail(res, 404, "资源不存在"));
  stream.on("open", () => {
    res.writeHead(200, { "Content-Type": types[path.extname(file)] + "; charset=utf-8" });
    stream.pipe(res);
  });
}

const server = http.createServer(async (req, res) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
  try {
    const pathname = new URL(req.url, "http://localhost").pathname;
    if (pathname.startsWith("/api/")) await handleApi(req, res, pathname);
    else serveStatic(req, res, pathname);
  } catch (err) {
    if (!err.status) console.error("请求失败", err.code || err.name, err.stack?.split("\n")[1]);
    if (res.headersSent) return;
    if (err.stale) return json(res, 409, { error: err.message, stale: true });
    fail(res, err.status || 500, err.status ? err.message : "请求失败，请重试");
  }
});

DB.initialize().then(() => server.listen(PORT, HOST, () => {
  Agent.startScheduler();
  Calendar.startReminders();
  console.log("==============================================");
  console.log("  灵犀工作台 · 服务已启动");
  console.log(`  监听地址  →  http://${HOST}:${PORT}`);
  if (!db.users.length) console.log("  首个注册账号将成为超级管理员");
  console.log("  Agent 调度器：已启动");
  console.log("==============================================");
})).catch(err => {
  console.error("工作台启动失败", err.message);
  process.exit(1);
});
