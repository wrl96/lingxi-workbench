"use strict";
const { before, after, test } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { start, stop, call, request, base } = require("./fixture");

let admin, owner, dispatcher, worker, partner, viewer, copy, outsider;
before(async () => {
  await start();
  let nextPhone = 13900000000;
  const register = displayName => call(null, "auth/register", { username: String(++nextPhone), displayName, password: randomUUID() });
  admin = await register("admin");
  owner = await register("director");
  [dispatcher, worker, partner, viewer, copy, outsider] = await Promise.all(
    ["dispatch", "worker", "partner", "viewer", "copy", "outsider"].map(register));
});
after(async () => stop());

test("修改密码仅作用于本人，重启后旧密码和各端旧会话仍然失效", async () => {
  const username = "13800000000", currentPassword = randomUUID(), newPassword = randomUUID();
  const first = await call(null, "auth/register", { username, password: currentPassword });
  const login = (password, status) => call(null, "auth/login", { username, password }, status);
  const second = await login(currentPassword);
  const path = "profile/password";
  const change = { currentPassword, newPassword, userId: owner.user.id };
  await call(null, path, change, 401);
  await call(first.token, path, { ...change, currentPassword: randomUUID() }, 400);
  for (const invalid of [null, {}, "", "short", "        ", "x".repeat(257), currentPassword]) {
    await call(first.token, path, { currentPassword, newPassword: invalid }, 400);
  }
  await call(second.token, "me");
  const results = await Promise.all([first, second].map(s => request(s.token, path, change)));
  assert.deepEqual(results.map(r => r.status).sort(), [200, 401]);
  assert.deepEqual(results.find(r => r.status === 200).data, { ok: true });
  await call(first.token, "me", null, 401);
  await stop();
  await start();
  await call(second.token, "me", null, 401);
  await call(owner.token, "me");
  await login(currentPassword, 401);
  const fresh = await login(newPassword);
  assert.equal(fresh.user.id, first.user.id);
  assert.equal(fresh.user.passwordHash, undefined);
});

const id = person => person.user.id;
const put = (person, path, body, status) => call(person.token, path, body, status, "PUT");
const del = (person, path, status, body) => call(person.token, path, body, status, "DELETE");
const state = person => call(person.token, "bootstrap");
const version = item => ({ expectedRevision: item.revision ?? 0 });
async function setup(name) {
  const project = await call(owner.token, "projects", { name,
    startDate: "2028-02-01", endDate: "2028-02-29",
    memberIds: [dispatcher, worker, partner].map(id), ccIds: [id(viewer)] });
  const create = { title: name, projectId: project.id, assigneeId: id(worker), dispatcherId: id(dispatcher),
    collaboratorIds: [id(partner)], ccIds: [id(copy)], startDate: project.startDate, dueDate: project.endDate };
  const task = await call(dispatcher.token, "tasks", create);
  const taskPath = "tasks/" + task.id;
  return { task, project, create, taskPath, projectPath: "projects/" + project.id,
    transition: taskPath + "/transition", comments: taskPath + "/comments",
    current: async (actor = owner) => (await state(actor)).tasks.find(t => t.id === task.id) };
}

test("派发人默认取指定责任人，缺省取项目负责人，后续可独立调整", async () => {
  const { project, create } = await setup("派发默认值");
  const add = extra => call(partner.token, "tasks", { title: "默认值", projectId: project.id, ...extra });
  const fallback = await add({});
  assert.equal(fallback.dispatcherId, id(owner));
  assert.equal(fallback.assigneeId, id(partner));
  const item = await add({ assigneeId: id(worker), createdBy: id(outsider) });
  assert.equal(item.createdBy, id(partner));
  assert.equal(item.dispatcherId, id(worker));
  const path = "tasks/" + item.id;
  for (const invalid of [viewer, outsider]) await put(owner, path, { dispatcherId: id(invalid) }, 400);
  await put(owner, path, { dispatcherId: id(dispatcher) });
  await put(worker, path, { title: "不能继续代派" }, 403);
  const updated = await put(dispatcher, path, { assigneeId: id(partner) });
  assert.equal(updated.dispatcherId, id(dispatcher));
  assert.equal(updated.assigneeId, id(partner));
  assert.equal(updated.permissions.directApprove, false);
  await call(dispatcher.token, path + "/transition", { action: "approve" }, 403);
  const personal = await call(worker.token, "tasks", { title: "个人", dispatcherId: create.dispatcherId });
  assert.equal(personal.dispatcherId, id(worker));
  assert.equal((await state(dispatcher)).tasks.some(t => t.id === personal.id), false);
});

test("只抄送单条任务可以修改、评论、直接验收，不能访问项目或改动其他任务", async () => {
  const { project, create, taskPath, current, comments, transition } = await setup("单项抄送");
  const other = await call(owner.token, "tasks", { ...create, ccIds: [], title: "不可见" });
  await put(owner, taskPath, { dependencies: [other.id] });
  const before = await current(copy);
  assert.equal((await state(copy)).projects.some(p => p.id === project.id), false);
  assert.equal((await state(copy)).tasks.some(t => t.id === other.id), false);
  await put(copy, "tasks/" + other.id, { title: "不允许" }, 403);
  await put(copy, taskPath, { assigneeId: id(owner) }, 403);
  await put(copy, taskPath, { dependencies: [] }, 403);
  await del(copy, taskPath, 403);
  const edited = await put(copy, taskPath, { title: "复核清单", desc: "追加材料", ...version(before) });
  assert.equal(edited.title, "复核清单");
  assert.deepEqual(edited.dependencies, [other.id]);
  await call(copy.token, comments, { content: "已复核" });
  await call(viewer.token, transition, { action: "approve", ...version(before) }, 409);
  await call(copy.token, transition, { action: "approve", ...version(edited), content: "直接验收" });
  const done = await current();
  assert.equal(done.confirmedBy, id(copy));
  assert.equal(done.colId, "col_done");
  assert(!done.submittedBy && done.completedAt);
  assert.equal(done.history.at(-1).content, "直接验收");
  await call(viewer.token, transition, { action: "approve" }, 403);
  await call(copy.token, comments, { content: "验收后补充" });
  await put(copy, taskPath, { title: "不能改写已验收内容" }, 403);
});

test("项目和任务都可抄送自己，成员身份不丢失，重复抄送只通知一次", async () => {
  const project = await call(owner.token, "projects", { name: "双重身份", memberIds: [id(worker)],
    ccIds: [id(owner), id(worker)] });
  assert.equal(project.myRole, "owner");
  const roster = await call(owner.token, "projects/" + project.id + "/members");
  assert.equal(roster.filter(m => m.isCc).length, 2);
  assert.equal(roster.find(m => m.userId === id(worker)).role, "editor");
  const task = await call(worker.token, "tasks", { title: "重合", projectId: project.id,
    assigneeId: id(worker), ccIds: [id(worker), id(owner), id(owner)] });
  assert.deepEqual(new Set(task.reviewerIds), new Set([id(owner), id(worker)]));
  assert.equal(task.reviewerIds.length, 2);
  const path = "tasks/" + task.id;
  const inbox = (await state(owner)).notifications.filter(n => n.link === "#/" + path);
  assert.equal(inbox.length, 1);
  await put(owner, "projects/" + project.id, { ccIds: [] });
  const revised = await put(worker, path, { ccIds: [id(worker)] });
  assert(revised.permissions.submit && revised.permissions.directApprove && revised.permissions.edit);
  await call(owner.token, path + "/transition", { action: "approve" }, 403);
  const done = await call(worker.token, path + "/transition", { action: "approve" });
  assert.equal(done.confirmedBy, id(worker));
});

test("无抄送时禁止提交，待验收时不能移除最后的抄送人，权限变更立即生效", async () => {
  const { projectPath, taskPath, current, transition } = await setup("验收名单");
  await put(owner, projectPath, { ccIds: [] });
  await put(dispatcher, taskPath, { ccIds: [] });
  assert.equal((await current(worker)).permissions.submit, false);
  await call(worker.token, transition, { action: "submit" }, 409);
  assert.equal((await current()).colId, "col_doing");
  await put(owner, projectPath, { ccIds: [id(viewer)] });
  const pending = await call(worker.token, transition, { action: "submit" });
  await del(owner, projectPath + "/members/" + id(viewer), 409);
  await put(viewer, taskPath, { ccIds: [id(dispatcher)], desc: "复核材料" });
  await put(owner, projectPath, { ccIds: [] });
  await call(viewer.token, transition, { action: "approve" }, 403);
  await put(dispatcher, taskPath, { ccIds: [] }, 409);
  await call(dispatcher.token, transition, { action: "approve", ...version(pending) }, 409);
  const done = await call(dispatcher.token, transition, { action: "approve", ...version(await current()) });
  assert.equal(done.confirmedBy, id(dispatcher));
});

test("旧版已提交的无抄送任务可补选，不得顺带改写交付或抢先验收", async () => {
  const { Client } = require("pg");
  const { config } = require("../server/storage");
  const { taskPath, projectPath, task, transition, current } = await setup("历史待验收");
  await put(owner, projectPath, { ccIds: [] });
  await call(worker.token, transition, { action: "submit", content: "原始交付" });
  await stop();
  assert.match(config.database, /^lingxi_test_[0-9a-f]{32}$/);
  const db = new Client(config);
  await db.connect();
  try {
    await db.query("UPDATE tasks SET data = jsonb_set(data, '{ccIds}', '[]') WHERE id = $1", [task.id]);
  } finally {
    await db.end();
    await start();
  }
  const supplement = { action: "addReviewers", ccIds: [id(copy)], content: "不应覆盖原交付" };
  await call(worker.token, transition, supplement, 403);
  await call(owner.token, transition, { action: "approve" }, 403);
  await put(dispatcher, taskPath, { ccIds: [id(dispatcher)] }, 403);
  assert((await current()).permissions.addReviewers);
  await call(dispatcher.token, transition, supplement);
  await call(owner.token, transition, supplement, 403);
  assert.equal((await current()).progress, "原始交付");
  await call(copy.token, transition, { action: "approve" });
});

test("两个编辑者从相同版本保存，保留先提交的结果并明确提示冲突", async () => {
  const { task, taskPath, current } = await setup("并发编辑");
  const results = await Promise.all([dispatcher, owner].map((actor, i) =>
    request(actor.token, taskPath, { ...version(task), title: "新方案" + i }, "PUT")));
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
  const winner = results.find(r => r.status === 200).data;
  assert.equal((await current()).title, winner.title);
  await del(owner, taskPath, 409, version(task));
  await put(owner, taskPath, { ...version(winner), title: "合并后方案" });
  assert.equal((await current()).title, "合并后方案");
});

test("旧进展不能覆盖新进展，过期的交付内容不能送去验收", async () => {
  const { task, transition, current } = await setup("并发进度");
  await call(partner.token, transition, { action: "progress", content: "已到货", ...version(task) });
  for (const action of ["progress", "submit"]) {
    await call(worker.token, transition, { action, content: "旧盘点", ...version(task) }, 409);
  }
  assert.equal((await current()).progress, "已到货");
  const submitted = await call(worker.token, transition, { action: "submit", ...version(await current()) });
  const responses = await Promise.all(Array.from({ length: 12 }, (_, i) => request(i % 2 ? copy.token : viewer.token, transition,
    { action: i % 2 ? "approve" : "reject", content: "复核", submittedAt: submitted.submittedAt, ...version(submitted) })));
  assert.equal(responses.filter(r => r.status === 200).length, 1);
  assert(responses.every(r => [200, 403, 409].includes(r.status)));
  assert.equal((await current()).history.filter(h => ["验收通过", "退回修改"].includes(h.action)).length, 1);
});

test("项目负责人转移、在办成员保护、撤回项目访问和重新加入", async () => {
  const { project, projectPath, taskPath, current, transition } = await setup("交接");
  const members = projectPath + "/members";
  for (const actor of [worker, partner, dispatcher]) await del(owner, members + "/" + id(actor), 409);
  await put(owner, projectPath, { name: "不应写入", memberIds: [] }, 409);
  assert.equal((await state(owner)).projects.find(p => p.id === project.id).name, "交接");
  await call(owner.token, members, { userId: id(partner), role: "owner" });
  await put(owner, projectPath, { name: "已经交接" }, 403);
  await del(partner, members + "/" + id(partner), 400);
  await del(partner, members + "/" + id(owner));
  assert.equal(await current(owner), undefined);
  await put(owner, taskPath, { title: "无权编辑" }, 403);
  await call(partner.token, transition, { action: "submit" });
  await call(partner.token, transition, { action: "approve" }, 403);
  await call(dispatcher.token, transition, { action: "approve" }, 403);
  await call(viewer.token, transition, { action: "approve" });
  await del(partner, members + "/" + id(worker));
  assert.equal(await current(worker), undefined);
  await call(partner.token, members, { userId: id(worker), role: "viewer" });
  assert.equal((await current(worker)).permissions.directApprove, false);
  await call(worker.token, taskPath + "/comments", { content: "现为抄送" });
});

test("成员变更后，旧版项目表单无法恢复已移除的成员", async () => {
  const { project, projectPath } = await setup("旧表单");
  await del(owner, projectPath + "/members/" + id(viewer));
  await put(owner, projectPath, { name: "旧页面", ccIds: [id(viewer)], ...version(project) }, 409);
  assert(!(await state(viewer)).projects.some(p => p.id === project.id));
});

test("仅抄送一个任务的项目成员，在其他任务中没有验收权限", async () => {
  const { project, projectPath, task, comments, create, transition } = await setup("角色交叉");
  await call(owner.token, projectPath + "/members", { userId: id(copy), role: "editor" });
  await call(copy.token, comments, { content: "请完善" });
  await call(copy.token, transition, { action: "progress", content: "待确认" });
  await call(copy.token, "timeLogs", { taskId: task.id, minutes: 5 });
  const other = await call(copy.token, "tasks", { ...create, ccIds: [], title: "团队新任务" });
  await call(copy.token, "tasks/" + other.id + "/comments", { content: "正常评论" });
  await call(copy.token, "tasks/" + other.id + "/transition", { action: "approve" }, 403);
  assert.equal((await call(viewer.token, "import-csv", { projectId: project.id, csv: "标题\n可导入" })).created, 1);
  await call(outsider.token, comments, null, 403);
  await call(outsider.token, projectPath + "/members", null, 403);
  await call(viewer.token, "agent/action", { tool: "update_task", args: { taskId: other.id, priority: "high" } });
  await call(viewer.token, "agent/action", { tool: "move_task", args: { taskId: other.id, colId: "col_done" } });
  assert.equal((await state(owner)).tasks.find(t => t.id === other.id).confirmedBy, id(viewer));
  const entries = await call(outsider.token, "tasks?projectId=" + project.id);
  assert.deepEqual(entries, []);
});

test("日期异常、非法进度和不完整请求均不会写入或发通知", async () => {
  const { task, taskPath, transition, current } = await setup("日期与异常");
  const inbox = (await state(viewer)).notifications;
  for (const dueDate of ["2028-02-30", "2028-01-31", "2028-13-01"]) {
    await put(dispatcher, taskPath, { title: "错误日期", dueDate }, 400);
  }
  for (const percent of [-1, 100.1, 10.5, "12", 55, 100]) {
    await call(worker.token, transition, { action: "progress", percent, content: "未生效" }, 400);
  }
  const partial = await fetch(base + "/api/" + transition, {
    method: "POST", headers: { Authorization: "Bearer " + worker.token }, body: '{"action":"submit"' });
  assert.equal(partial.status, 400);
  assert.equal((await current()).history.length, task.history.length);
  assert.equal((await current()).title, task.title);
  assert.deepEqual((await state(viewer)).notifications, inbox);
  await put(owner, taskPath, { startDate: task.dueDate, dueDate: task.dueDate });
});

test("前置任务不能形成间接循环，修改失败后保留原依赖", async () => {
  const { task, create, taskPath, current } = await setup("前置任务");
  const b = await call(dispatcher.token, "tasks", { ...create, title: "第二步", dependencies: [task.id] });
  const c = await call(dispatcher.token, "tasks", { ...create, title: "第三步", dependencies: [b.id] });
  await put(dispatcher, taskPath, { dependencies: [c.id] }, 400);
  assert.deepEqual((await current()).dependencies, []);
});

test("同一请求的重试不增加通知，移除成员后不能通过重试访问原任务", async () => {
  const body = { requestId: randomUUID(), name: "重试范围", memberIds: [id(dispatcher)] };
  const project = await call(owner.token, "projects", body);
  const inbox = (await state(dispatcher)).notifications;
  assert.equal((await call(owner.token, "projects", body)).id, project.id);
  assert.deepEqual((await state(dispatcher)).notifications, inbox);
  const create = { requestId: randomUUID(), title: "历史记录", projectId: project.id, ccIds: [id(owner)] };
  const task = await call(dispatcher.token, "tasks", create);
  await call(dispatcher.token, "tasks/" + task.id + "/transition", { action: "submit" });
  await del(owner, "columns/col_review", 403);
  await del(admin, "columns/col_review", 400);
  await call(owner.token, "tasks/" + task.id + "/transition", { action: "approve" });
  await del(owner, "projects/" + project.id + "/members/" + id(dispatcher));
  await call(dispatcher.token, "tasks", create, 403);
  assert.equal((await state(dispatcher)).tasks.some(t => t.id === task.id), false);
});

test("创建请求在已提交但未收到结果时重试，重启后也只有一条任务和评论", async () => {
  const { create, comments } = await setup("断线重试");
  const body = { ...create, title: "重试任务", requestId: randomUUID() };
  const attempts = await Promise.all(Array.from({length: 6}, () => call(dispatcher.token, "tasks", body)));
  assert.equal(new Set(attempts.map(t => t.id)).size, 1);
  await call(dispatcher.token, "tasks", { ...body, title: "误用旧编号" }, 409);
  const comment = { requestId: randomUUID(), content: "已提交" };
  const item = await call(worker.token, comments, comment);
  await stop("SIGKILL");
  await start();
  assert.equal((await call(worker.token, comments, comment)).id, item.id);
  assert.equal((await call(dispatcher.token, "tasks", body)).id, attempts[0].id);
  assert.equal((await call(worker.token, comments)).length, 1);
  assert.equal((await state(worker)).tasks.filter(t => t.title === body.title).length, 1);
});
