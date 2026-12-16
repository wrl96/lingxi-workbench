"use strict";

const DB = require("./db");
const { db, uid, now } = DB;
const Mail = require("./mail");

function check(condition, message, status = 400) {
  if (!condition) throw Object.assign(new Error(message), { status });
}

// Compare inside the serialized write, after checking current permissions.
// Records created before revision tracking have revision zero.
function checkRevision(item, body) {
  if (body.expectedRevision === undefined) return;
  if (body.expectedRevision !== (item.revision ?? 0)) {
    throw Object.assign(new Error("内容已变更，请查看最新版本后再操作"), { status: 409, stale: true });
  }
}

function touch(item) {
  item.revision = (item.revision ?? 0) + 1;
}

function notify(userId, title, desc, link = "#/tasks") {
  const user = DB.findUser(userId);
  if (!user) return;
  DB.append("notifications", { id: uid("n_"), userId, title, desc, link, read: false, createdAt: now() });
  const cfg = db.mailConfig;
  if (cfg?.enabled && user.email) {
    DB.afterCommit(() => Mail.sendMail(cfg, user.email, "【灵犀工作台】" + title, desc));
  }
}

function people(ids) {
  check(Array.isArray(ids) && ids.every(id => DB.findUser(id)), "请选择有效人员");
  return [...new Set(ids)];
}

function dates(start, end) {
  for (const value of [start, end]) {
    if (value === "") continue;
    check(typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) &&
      new Date(value).toISOString().slice(0, 10) === value, "日期无效");
  }
  check(!start || !end || start <= end, "预计结束日期不能早于开始日期");
}

function updateMembers(project, owner, team, copies) {
  const editors = people(team).filter(id => id !== owner);
  const viewers = people(copies);
  check(DB.findUser(owner), "请选择项目负责人");
  check(!viewers.some(id => id === owner || editors.includes(id)), "抄送人不能同时担任项目负责人或团队成员");
  const roles = new Map([[owner, "owner"], ...editors.map(id => [id, "editor"]), ...viewers.map(id => [id, "viewer"])]);
  const previous = db.projectMembers.filter(m => m.projectId === project.id);
  for (const task of db.tasks.filter(t => t.projectId === project.id && t.colId !== "col_done")) {
    const actors = [task.dispatcherId, task.assigneeId, ...task.collaboratorIds];
    check(actors.every(id => ["owner", "editor"].includes(roles.get(id))),
      `「${task.title}」仍有成员参与，请先调整任务或完成验收`, 409);
    check(!task.ccIds.includes(owner), "请先移除新负责人在任务中的抄送身份", 409);
  }
  project.ownerId = owner;
  touch(project);
  db.projectMembers = db.projectMembers.filter(m => m.projectId !== project.id);
  for (const [userId, role] of roles) {
    db.projectMembers.push({ projectId: project.id, userId, role });
    if (!previous.some(m => m.userId === userId && m.role === role)) {
      notify(userId, role === "viewer" ? "项目抄送" : "新项目邀请", `「${project.name}」· ${({ owner: "项目负责人", editor: "团队成员", viewer: "只读抄送" })[role]}`, "#/projects");
    }
  }
}

function projectRoster(projectId) {
  const members = db.projectMembers.filter(m => m.projectId === projectId);
  const ids = role => members.filter(m => m.role === role).map(m => m.userId);
  return { memberIds: ids("editor"), ccIds: ids("viewer") };
}

function saveProject(user, body, current) {
  if (current) check(DB.isProjectAdmin(user, current.id), "仅项目负责人可以编辑项目", 403);
  if (current) checkRevision(current, body);
  const project = current || { id: uid("p_"), createdAt: now(), ownerId: user.id, status: "active" };
  project.name = String(body.name ?? project.name ?? "").trim().slice(0, 60);
  check(project.name, "项目名称必填");
  project.desc = String(body.desc ?? project.desc ?? "").slice(0, 10000);
  project.color = body.color ?? project.color ?? "#4f6bff";
  check(/^#[\da-f]{6}$/i.test(project.color), "项目颜色无效");
  if (["active", "archived"].includes(body.status)) project.status = body.status;
  project.startDate = body.startDate ?? project.startDate ?? "";
  project.endDate = body.endDate ?? project.endDate ?? "";
  dates(project.startDate, project.endDate);
  const roster = projectRoster(project.id);
  const owner = body.ownerId || project.ownerId;
  const team = people(body.memberIds ?? roster.memberIds);
  if (!current && owner !== user.id) team.push(user.id);
  updateMembers(project, owner, team, body.ccIds ?? roster.ccIds);
  if (!current) db.projects.push(project);
  return { ...project, myRole: DB.projectMemberRole(user.id, project.id) };
}

const isActive = task => !["col_review", "col_done"].includes(task.colId);

function permissions(user, task) {
  const id = user.id;
  const project = task.projectId;
  const owner = project && DB.isProjectAdmin(user, project);
  const dispatch = id === task.dispatcherId;
  const allowed = project ? DB.canWriteProject(user, project) && !task.ccIds.includes(id) : dispatch;
  const active = isActive(task);
  const execute = owner || task.assigneeId === id;
  return {
    edit: allowed && (dispatch || owner) && active,
    remove: allowed && (dispatch || owner) && (!project || active),
    comment: allowed,
    progress: allowed && active && (execute || task.collaboratorIds.includes(id)),
    submit: Boolean(project && allowed && active && execute),
    review: Boolean(project && allowed && dispatch && task.colId === "col_review"),
  };
}

function present(user, task) {
  return { ...task, permissions: permissions(user, task) };
}

function participants(task) {
  const copies = projectRoster(task.projectId).ccIds;
  const owner = db.projects.find(p => p.id === task.projectId)?.ownerId;
  return new Set([owner, task.dispatcherId, task.assigneeId, ...task.collaboratorIds, ...copies, ...task.ccIds].filter(Boolean));
}

function announce(task, user, title, message = "") {
  for (const id of participants(task)) {
    if (id !== user.id && DB.canReadTask({ id }, task)) {
      notify(id, title, `${user.displayName} · ${task.title}${message ? " · " + message.slice(0, 140) : ""}`, "#/tasks/" + task.id);
    }
  }
}

function record(task, user, action, content = "", percent) {
  const event = { userId: user.id, action, content, createdAt: now() };
  if (percent != null) event.percent = percent;
  task.history.push(event);
}

function validateDependencies(user, task) {
  check(Array.isArray(task.dependencies), "前置任务无效");
  if (!task.dependencies.length) return;
  const byId = new Map(db.tasks.map(t => [t.id, t]));
  const pending = [...new Set(task.dependencies)];
  const visited = new Set();
  while (pending.length) {
    const id = pending.pop();
    check(id !== task.id, "前置任务不能形成循环");
    if (visited.has(id)) continue;
    visited.add(id);
    const dependency = byId.get(id);
    check(dependency && dependency.projectId === task.projectId && DB.canReadTask(user, dependency), "前置任务无效");
    for (const next of dependency.dependencies || []) pending.push(next);
  }
}

function saveTask(user, body, current) {
  if (current) {
    check(permissions(user, current).edit || (!current.projectId && current.dispatcherId === user.id), "无权编辑该任务或任务已提交", 403);
    checkRevision(current, body);
    check(body.projectId === undefined || (body.projectId || null) === current.projectId, "任务不能跨项目移动");
  }
  const projectId = current ? current.projectId : body.projectId || null;
  check(!projectId || DB.canWriteProject(user, projectId), "无权在此项目中创建任务", 403);
  const task = current ? { ...current } : {
    id: uid("t_"), projectId, createdAt: now(), dispatcherId: user.id,
    colId: projectId ? "col_doing" : "col_todo", history: [], completedAt: null, order: db.tasks.length,
  };
  if (projectId) {
    check(!body.colId || body.colId === task.colId || body.colId === "col_todo", "项目任务须通过提交和验收完成", 409);
  } else if (body.colId) {
    check(db.columns.some(c => c.id === body.colId), "无效的状态");
    task.colId = body.colId;
    task.completedAt = body.colId === "col_done" ? task.completedAt || now() : null;
  }
  task.title = String(body.title ?? task.title ?? "").trim().slice(0, 200);
  check(task.title, "任务标题必填");
  task.desc = String(body.desc ?? task.desc ?? "").slice(0, 20000);
  task.priority = body.priority ?? task.priority ?? "mid";
  check(["high", "mid", "low"].includes(task.priority), "无效的优先级");
  task.dueDate = body.dueDate ?? task.dueDate ?? "";
  task.startDate = body.startDate ?? task.startDate ?? (task.dueDate && task.dueDate < DB.dayStr() ? task.dueDate : DB.dayStr());
  dates(task.startDate, task.dueDate);
  task.assigneeId = body.assigneeId || task.assigneeId || user.id;
  task.collaboratorIds = people(body.collaboratorIds ?? task.collaboratorIds ?? []).filter(id => id !== task.assigneeId);
  task.ccIds = people(body.ccIds ?? task.ccIds ?? []);
  if (projectId) {
    const actors = [task.assigneeId, ...task.collaboratorIds];
    check(actors.every(id => DB.canWriteProject({ id }, projectId)), "责任人和协同人必须是项目执行成员");
    check(!task.ccIds.some(id => actors.includes(id) || id === task.dispatcherId || DB.isProjectAdmin({ id }, projectId)),
      "抄送人不能同时负责、派发或执行此任务");
  } else {
    check(task.assigneeId === user.id && !task.collaboratorIds.length && !task.ccIds.length, "个人任务只能由本人处理");
  }
  const tags = body.tags ?? task.tags ?? [];
  const subs = body.subtasks ?? task.subtasks ?? [];
  check(Array.isArray(tags) && Array.isArray(subs), "任务明细格式无效");
  task.tags = tags.map(s => String(s).slice(0, 60));
  task.subtasks = subs.map(s => ({ id: s.id || uid("st_"), title: String(s.title || "").slice(0, 200), done: !!s.done }));
  task.milestoneId = body.milestoneId === undefined ? task.milestoneId || null : body.milestoneId || null;
  check(!task.milestoneId || db.milestones.some(m => m.id === task.milestoneId && m.projectId === projectId && DB.canReadItem(user, m)), "里程碑无效");
  task.dependencies = body.dependencies ?? task.dependencies ?? [];
  validateDependencies(user, task);
  touch(task);
  if (!current) {
    db.tasks.push(task);
    record(task, user, "派发");
    announce(task, user, "新任务分配");
  } else {
    const reassigned = task.assigneeId !== current.assigneeId;
    const previous = participants(current);
    const added = [...participants(task)].filter(id => !previous.has(id));
    Object.assign(current, task);
    if (reassigned) {
      record(task, user, "转派", DB.findUser(task.assigneeId).displayName);
      announce(task, user, "任务分配变更");
    } else {
      for (const id of added) notify(id, "任务参与人变更", task.title, "#/tasks/" + task.id);
    }
  }
  return task;
}

function transition(user, task, body) {
  const rights = permissions(user, task);
  const action = body.action;
  const content = String(body.content || "").trim().slice(0, 4000);
  const labels = { progress: "更新进展", submit: "提交验收", approve: "验收通过", reject: "退回修改" };
  check(Object.hasOwn(labels, action), "操作无效");
  check(rights[action === "approve" || action === "reject" ? "review" : action], "当前状态或身份不允许此操作", 403);
  checkRevision(task, body);
  const reportsProgress = action === "progress" || action === "submit";
  if (reportsProgress) {
    if (action === "progress") check(content, "请填写进展");
    if (body.percent != null) {
      check(Number.isInteger(body.percent) && body.percent >= 0 && body.percent <= 100, "请输入 0 至 100 的整数进度");
      task.percent = body.percent;
    }
    if (content) task.progress = content;
  } else if (body.submittedAt != null) {
    check(body.submittedAt === task.submittedAt, "任务已重新提交，请查看最新内容后再验收", 409);
  }
  if (action === "submit") {
    task.colId = "col_review";
    task.submittedAt = now();
    task.submittedBy = user.id;
  } else if (action === "approve") {
    task.colId = "col_done";
    task.completedAt = now();
    task.confirmedBy = user.id;
  } else if (action === "reject") {
    check(content, "请填写退回原因");
    task.colId = "col_doing";
    task.submittedAt = null;
    task.submittedBy = null;
  }
  touch(task);
  record(task, user, labels[action], content, reportsProgress ? task.percent : null);
  announce(task, user, labels[action], content);
  return task;
}

module.exports = { isActive, check, checkRevision, touch, notify, projectRoster, saveProject, updateMembers, saveTask, present, permissions, transition, announce };
