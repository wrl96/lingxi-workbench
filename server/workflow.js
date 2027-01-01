"use strict";

const DB = require("./db");
const { db, uid, now } = DB;
const Mail = require("./mail");
const taskSchedule = require("../js/schedule");
const Agenda = require("../js/agenda");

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
  if (!user || user.disabled) return;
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
function available(ids, previous = []) {
  check(ids.every(id => previous.includes(id) || !DB.findUser(id)?.disabled), "不能选择已停用的账号");
}

function dates(start, end) {
  for (const value of [start, end]) {
    if (value === "") continue;
    check(typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) &&
      new Date(value).toISOString().slice(0, 10) === value, "日期无效");
  }
  check(!start || !end || start <= end, "预计结束日期不能早于开始日期");
}

const isCopy = DB.isProjectCopy;

function updateMembers(project, owner, team, copies) {
  const editors = people(team).filter(id => id !== owner);
  const reviewers = new Set(people(copies));
  check(DB.findUser(owner), "请选择项目负责人");
  const roles = new Map([[owner, "owner"], ...editors.map(id => [id, "editor"])]);
  for (const id of reviewers) if (!roles.has(id)) roles.set(id, "viewer");
  const previous = db.projectMembers.filter(m => m.projectId === project.id);
  available([owner], [project.ownerId]);
  available(editors, previous.filter(m => m.role === "editor").map(m => m.userId));
  available([...reviewers], previous.filter(isCopy).map(m => m.userId));
  const hadCopies = previous.some(isCopy);
  for (const task of db.tasks.filter(t => t.projectId === project.id && t.colId !== "col_done")) {
    const actors = [task.dispatcherId, task.assigneeId, ...task.collaboratorIds];
    check(actors.every(id => ["owner", "editor"].includes(roles.get(id))),
      `「${task.title}」仍有成员参与，请先调整任务或完成验收`, 409);
    if (task.colId === "col_review" && hadCopies && !task.ccIds.length) {
      check(reviewers.size, `「${task.title}」待验收，请保留至少一名抄送人`, 409);
    }
  }
  project.ownerId = owner;
  touch(project);
  db.projectMembers = db.projectMembers.filter(m => m.projectId !== project.id);
  for (const [userId, role] of roles) {
    const isCc = reviewers.has(userId);
    db.projectMembers.push({ projectId: project.id, userId, role, isCc });
    const old = previous.find(m => m.userId === userId);
    if (!old || old.role !== role || isCopy(old) !== isCc) {
      const label = { owner: "项目负责人", editor: "团队成员", viewer: "项目抄送人" }[role];
      notify(userId, isCc ? "项目抄送" : "新项目邀请", `「${project.name}」· ${label}${isCc ? "，可管理项目和验收任务" : ""}`, "#/tasks/proj:" + project.id);
    }
  }
}

function projectRoster(projectId) {
  const members = db.projectMembers.filter(m => m.projectId === projectId);
  const ids = role => members.filter(m => m.role === role).map(m => m.userId);
  return { memberIds: ids("editor"), ccIds: members.filter(isCopy).map(m => m.userId) };
}

function presentProject(user, project) {
  const member = DB.projectMember(user.id, project.id);
  const manager = DB.isProjectAdmin(user, project.id);
  const status = project.status || "active";
  const active = status === "active";
  return { ...project, status, myRole: member?.role ?? null, permissions: {
    edit: manager && active, remove: manager && active, createTask: DB.canWriteProject(user, project.id),
    close: manager && (active || status === "review"),
    reopen: manager && (status === "closed" || (status === "archived" && !project.acceptance)),
    submit: active && member?.role === "owner",
    review: status === "review" && isCopy(member),
  } };
}

function requireProjectEdit(user, project, body) {
  check(project && presentProject(user, project).permissions.edit, "当前身份或项目状态不允许修改", 403);
  checkRevision(project, body);
}

function transitionProject(user, project, body) {
  check(project && DB.canReadProject(user, project.id), "项目不存在或无权访问", 403);
  const { permissions } = presentProject(user, project);
  const { action } = body;
  const labels = { close: "关闭项目", reopen: "重新打开项目", submit: "提交总验收", approve: "总验收通过并存档", reject: "总验收退回" };
  check(typeof action === "string" && Object.hasOwn(labels, action), "项目操作无效");
  check(["approve", "reject"].includes(action) ? permissions.review : permissions[action], "当前身份或项目状态不允许此操作", 403);
  check(Number.isInteger(body.expectedRevision), "请使用最新项目版本", 409);
  checkRevision(project, body);
  const content = String(body.content ?? "").trim();
  check(content.length <= 2000, "意见不能超过 2000 字");
  const entry = { action, userId: user.id, createdAt: now(), content };
  if (action === "close") {
    // Keep a pending submission intact while paused.
    project.status = "closed";
  } else if (action === "reopen") {
    project.status = project.submission ? "review" : "active";
  } else if (action === "reject") {
    check(content, "请填写退回原因");
    project.status = "active";
    project.submission = null;
  } else {
    const tasks = db.tasks.filter(t => t.projectId === project.id);
    check(tasks.length > 0, "项目还没有任务", 409);
    check(tasks.every(t => t.colId === "col_done"), "请先完成全部任务的验收", 409);
    check(projectRoster(project.id).ccIds.length > 0, "请先设置项目抄送人", 409);
    entry.taskCount = tasks.length;
    if (action === "submit") {
      project.status = "review";
      project.submission = entry;
    } else {
      check(project.submission, "项目尚未提交总验收", 409);
      project.status = "archived";
      project.acceptance = entry;
    }
  }
  (project.history ||= []).push(entry);
  touch(project);
  for (const m of db.projectMembers) {
    if (m.projectId !== project.id || m.userId === user.id) continue;
    notify(m.userId, labels[action], `${user.displayName} · ${project.name}${content ? " · " + content.slice(0, 140) : ""}`,
      "#/tasks/proj:" + project.id);
  }
  return presentProject(user, project);
}

function saveProject(user, body, current) {
  if (current) requireProjectEdit(user, current, body);
  check(body.status === undefined || body.status === "active", "请通过项目操作变更状态", 409);
  const project = current || { id: uid("p_"), createdAt: now(), ownerId: user.id, status: "active" };
  project.name = String(body.name ?? project.name ?? "").trim().slice(0, 60);
  check(project.name, "项目名称必填");
  project.desc = String(body.desc ?? project.desc ?? "").slice(0, 10000);
  project.color = body.color ?? project.color ?? "#4f6bff";
  check(/^#[\da-f]{6}$/i.test(project.color), "项目颜色无效");
  project.startDate = body.startDate ?? project.startDate ?? "";
  project.endDate = body.endDate ?? project.endDate ?? "";
  dates(project.startDate, project.endDate);
  const roster = projectRoster(project.id);
  const owner = body.ownerId || project.ownerId;
  const team = people(body.memberIds ?? roster.memberIds);
  if (!current && owner !== user.id) team.push(user.id);
  updateMembers(project, owner, team, body.ccIds ?? roster.ccIds);
  if (!current) db.projects.push(project);
  return presentProject(user, project);
}

const isActive = task => !["col_review", "col_done"].includes(task.colId) && DB.projectOpen(task.projectId);

function reviewerIds(task) {
  if (!task.projectId) return [];
  const ids = new Set(task.ccIds);
  for (const m of db.projectMembers) {
    if (m.projectId === task.projectId && isCopy(m)) ids.add(m.userId);
  }
  return [...ids];
}

function permissions(user, task, reviewers = reviewerIds(task)) {
  const id = user.id;
  const project = task.projectId;
  if (!DB.projectOpen(project)) {
    return { edit: false, assign: false, remove: false, comment: false, progress: false, submit: false,
      review: false, directApprove: false, addReviewers: false, reopen: false };
  }
  const role = project && DB.projectMemberRole(id, project);
  const manager = Boolean(project && DB.isProjectAdmin(user, project));
  const dispatch = id === task.dispatcherId;
  const allowed = project ? manager || role === "editor" : dispatch;
  const manages = allowed && (dispatch || manager);
  const copy = reviewers.includes(id);
  const active = isActive(task);
  const pending = task.colId === "col_review";
  const execute = manager || task.assigneeId === id;
  const edit = (manages && active) || (copy && (active || pending));
  return {
    edit,
    assign: edit && Boolean(role),
    remove: manages && (!project || active),
    comment: allowed || copy,
    progress: active && (copy || (allowed && (execute || task.collaboratorIds.includes(id)))),
    submit: Boolean(project && allowed && active && execute && reviewers.length),
    review: copy && pending,
    directApprove: copy && active,
    addReviewers: Boolean(project && manages && pending && !reviewers.length),
    reopen: manager && task.colId === "col_done",
  };
}

function present(user, task) {
  const reviewers = reviewerIds(task);
  // Legacy manual percentages remain in storage and past history only.
  const percent = taskSchedule(task, DB.dayStr()).percent;
  return { ...task, subtasks: Agenda.ordered(task), percent, projectStatus: task.projectId ? DB.projectStatus(task.projectId) : null,
    reviewerIds: reviewers, permissions: permissions(user, task, reviewers) };
}

function participants(task) {
  const owner = db.projects.find(p => p.id === task.projectId)?.ownerId;
  return new Set([owner, task.dispatcherId, task.assigneeId, ...task.collaboratorIds, ...reviewerIds(task)].filter(Boolean));
}

function announce(task, user, title, message = "") {
  for (const id of participants(task)) {
    if (id !== user.id && DB.canReadTask({ id }, task)) {
      notify(id, title, `${user.displayName} · ${task.title}${message ? " · " + message.slice(0, 140) : ""}`, "#/tasks/" + task.id);
    }
  }
}

function record(task, user, action, content = "") {
  const event = { userId: user.id, action, content, createdAt: now() };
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
  const projectId = current ? current.projectId : body.projectId || null;
  const taskOnly = current && projectId && !DB.canReadProject(user, projectId);
  if (current) {
    check(permissions(user, current).edit || (!projectId && current.dispatcherId === user.id), "当前身份或状态不允许编辑任务", 403);
    checkRevision(current, body);
    check(body.projectId === undefined || (body.projectId || null) === current.projectId, "任务不能跨项目移动");
    if (taskOnly) {
      const relations = ["assigneeId", "dispatcherId", "collaboratorIds", "ccIds", "milestoneId", "dependencies"];
      check(relations.every(key => body[key] === undefined), "单项任务抄送不能调整项目人员和关联项", 403);
    }
  } else {
    check(!projectId || DB.canWriteProject(user, projectId), "无权在此项目中创建任务", 403);
  }
  const task = current ? { ...current } : {
    id: uid("t_"), projectId, createdAt: now(), createdBy: user.id,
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
  const copyOnly = projectId && DB.projectMemberRole(user.id, projectId) === "viewer";
  task.assigneeId = body.assigneeId || task.assigneeId || (copyOnly ? db.projects.find(p => p.id === projectId)?.ownerId : user.id);
  task.collaboratorIds = people(body.collaboratorIds ?? task.collaboratorIds ?? []).filter(id => id !== task.assigneeId);
  task.ccIds = people(body.ccIds ?? task.ccIds ?? []);
  if (projectId) {
    task.dispatcherId = body.dispatcherId || current?.dispatcherId || body.assigneeId ||
      db.projects.find(p => p.id === projectId)?.ownerId;
    const actors = [task.assigneeId, task.dispatcherId, ...task.collaboratorIds];
    available(actors, current ? [current.assigneeId, current.dispatcherId, ...current.collaboratorIds] : []);
    available(task.ccIds, current?.ccIds);
    check(actors.every(id => ["owner", "editor"].includes(DB.projectMemberRole(id, projectId))), "派发人、责任人和协同人必须是项目执行成员");
    if (task.colId === "col_review") check(reviewerIds(task).length, "待验收任务必须保留抄送人", 409);
  } else {
    task.dispatcherId = user.id;
    check(task.assigneeId === user.id && !task.collaboratorIds.length && !task.ccIds.length, "个人任务只能由本人处理");
  }
  const tags = body.tags ?? task.tags ?? [];
  const subs = body.subtasks ?? task.subtasks ?? [];
  check(Array.isArray(tags) && Array.isArray(subs), "任务明细格式无效");
  task.tags = tags.map(s => String(s).slice(0, 60));
  const ids = new Set();
  task.subtasks = subs.map(s => {
    check(s && typeof s.title === "string" && s.title.trim(), "请填写子任务名称");
    const id = s.id || uid("st_");
    check(typeof id === "string" && id.length <= 128 && !ids.has(id), "子任务编号无效或重复");
    ids.add(id);
    const dueDate = s.dueDate ?? "";
    check(typeof dueDate === "string", "子任务日期无效");
    dates("", dueDate);
    return { id, title: s.title.trim().slice(0, 200), done: !!s.done, dueDate };
  });
  task.milestoneId = body.milestoneId === undefined ? task.milestoneId || null : body.milestoneId || null;
  task.dependencies = body.dependencies ?? task.dependencies ?? [];
  if (!taskOnly) {
    check(!task.milestoneId || db.milestones.some(m => m.id === task.milestoneId && m.projectId === projectId && DB.canReadItem(user, m)), "里程碑无效");
    validateDependencies(user, task);
  }
  touch(task);
  if (!current) {
    db.tasks.push(task);
    record(task, user, task.dispatcherId === user.id ? "派发" : "创建任务");
    announce(task, user, "新任务分配");
  } else {
    const reassigned = task.assigneeId !== current.assigneeId;
    const changedDispatcher = task.dispatcherId !== current.dispatcherId;
    const changedCopies = task.ccIds.length !== current.ccIds.length || task.ccIds.some(id => !current.ccIds.includes(id));
    const previous = participants(current);
    const added = [...participants(task)].filter(id => !previous.has(id));
    Object.assign(current, task);
    if (reassigned) record(task, user, "转派", DB.findUser(task.assigneeId).displayName);
    if (changedDispatcher) record(task, user, "变更派发人", DB.findUser(task.dispatcherId).displayName);
    if (changedCopies) record(task, user, "修改抄送人", task.ccIds.map(id => DB.findUser(id).displayName).join("、") || "无");
    if (reassigned || changedDispatcher || changedCopies) {
      announce(task, user, "任务分配变更");
    } else if (projectId && reviewerIds(task).includes(user.id)) {
      record(task, user, "编辑任务");
      announce(task, user, "任务内容变更");
    } else {
      for (const id of added) notify(id, "任务参与人变更", task.title, "#/tasks/" + task.id);
    }
  }
  return task;
}

function transition(user, task, body) {
  const reviewers = reviewerIds(task);
  const rights = permissions(user, task, reviewers);
  const action = body.action;
  const content = String(body.content || "").trim().slice(0, 4000);
  const labels = { progress: "更新进展", submit: "提交验收", approve: "验收通过", reject: "退回修改", addReviewers: "补选抄送人", reopen: "重新打开任务", subtask: "更新子任务" };
  check(typeof action === "string" && Object.hasOwn(labels, action), "操作无效");
  const allowed = { progress: rights.progress, submit: rights.submit, approve: rights.review || rights.directApprove,
    reject: rights.review, addReviewers: rights.addReviewers, reopen: rights.reopen,
    subtask: isActive(task) && (rights.progress || rights.edit) };
  if (action === "submit" && task.projectId && isActive(task)) {
    check(reviewers.length, "请先在任务或项目中选择抄送人", 409);
  }
  check(allowed[action], "当前状态或身份不允许此操作", 403);
  checkRevision(task, body);
  if (action === "subtask") {
    check(Number.isInteger(body.expectedRevision) && typeof body.done === "boolean" && typeof body.subtaskId === "string", "请刷新任务后重试");
    const sub = task.subtasks.find(s => s.id === body.subtaskId);
    check(sub, "子任务不存在", 404);
    if (sub.done !== body.done) {
      sub.done = body.done;
      touch(task);
      record(task, user, sub.done ? "完成子任务" : "重开子任务", sub.title);
    }
    return task;
  }
  // Older releases allowed submission without a copy. Only fill the missing
  // reviewers, without letting the dispatcher rewrite the submitted content.
  if (action === "addReviewers") {
    task.ccIds = people(body.ccIds);
    available(task.ccIds);
    check(task.ccIds.length, "请选择抄送人");
    const names = task.ccIds.map(id => DB.findUser(id).displayName).join("、");
    touch(task);
    record(task, user, labels[action], names);
    announce(task, user, labels[action], names);
    return task;
  }
  const reportsProgress = action === "progress" || action === "submit";
  if (reportsProgress) {
    if (action === "progress") check(content, "请填写进展");
    check(body.percent === undefined, "时间进度已改为自动计算，请刷新页面后重试");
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
  } else if (action === "reject" || action === "reopen") {
    if (action === "reject") check(content, "请填写退回原因");
    if (action === "reopen") {
      const actors = [task.assigneeId, task.dispatcherId, ...task.collaboratorIds];
      check(actors.every(id => ["owner", "editor"].includes(DB.projectMemberRole(id, task.projectId))),
        "请先将原派发人、责任人和协同人加回项目", 409);
      task.completedAt = null;
      task.confirmedBy = null;
    }
    task.colId = "col_doing";
    task.submittedAt = null;
    task.submittedBy = null;
  }
  touch(task);
  record(task, user, labels[action], content);
  announce(task, user, labels[action], content);
  return task;
}

module.exports = { isActive, isCopy, check, checkRevision, touch, notify, projectRoster, presentProject, requireProjectEdit,
  saveProject, transitionProject, updateMembers, saveTask, present, permissions, transition, announce };
