"use strict";
const { before, after, test } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { start, stop, call, request, base } = require("./fixture");

let owner, dispatcher, worker, partner, viewer, copy, outsider;
before(async () => {
  await start();
  const register = username => call(null, "auth/register", { username, password: randomUUID() });
  owner = await register("director");
  [dispatcher, worker, partner, viewer, copy, outsider] = await Promise.all(
    ["dispatch", "worker", "partner", "viewer", "copy", "outsider"].map(register));
});
after(async () => stop());

test("修改密码仅作用于本人，重启后旧密码和各端旧会话仍然失效", async () => {
  const username = "password-test", currentPassword = randomUUID(), newPassword = randomUUID();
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
  const create = { title: name, projectId: project.id, assigneeId: id(worker),
    collaboratorIds: [id(partner)], ccIds: [id(copy)], startDate: project.startDate, dueDate: project.endDate };
  const task = await call(dispatcher.token, "tasks", create);
  const taskPath = "tasks/" + task.id;
  return { task, project, create, taskPath, projectPath: "projects/" + project.id,
    transition: taskPath + "/transition", comments: taskPath + "/comments",
    current: async (actor = owner) => (await state(actor)).tasks.find(t => t.id === task.id) };
}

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
  await call(partner.token, transition, { action: "progress", content: "已到货", percent: 80, ...version(task) });
  for (const action of ["progress", "submit"]) {
    await call(worker.token, transition, { action, content: "旧盘点", percent: 20, ...version(task) }, 409);
  }
  assert.equal((await current()).percent, 80);
  const submitted = await call(worker.token, transition, { action: "submit", ...version(await current()) });
  const responses = await Promise.all(Array.from({ length: 12 }, (_, i) => request(dispatcher.token, transition,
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
  await call(dispatcher.token, transition, { action: "approve" });
  await del(partner, members + "/" + id(worker));
  assert.equal(await current(worker), undefined);
  await call(partner.token, members, { userId: id(worker), role: "viewer" });
  assert(Object.values((await current(worker)).permissions).every(v => !v));
  await call(worker.token, taskPath + "/comments", { content: "现为抄送" }, 403);
});

test("成员变更后，旧版项目表单无法恢复已移除的成员", async () => {
  const { project, projectPath } = await setup("旧表单");
  await del(owner, projectPath + "/members/" + id(viewer));
  await put(owner, projectPath, { name: "旧页面", ccIds: [id(viewer)], ...version(project) }, 409);
  assert(!(await state(viewer)).projects.some(p => p.id === project.id));
});

test("仅抄送一个任务的项目成员，对该任务只读，对其他任务仍可协作", async () => {
  const { project, projectPath, task, comments, create, transition } = await setup("角色交叉");
  await call(owner.token, projectPath + "/members", { userId: id(copy), role: "editor" });
  await call(copy.token, comments, { content: "只读" }, 403);
  await call(copy.token, transition, { action: "progress", content: "只读" }, 403);
  await call(copy.token, "timeLogs", { taskId: task.id, minutes: 5 }, 403);
  const other = await call(copy.token, "tasks", { ...create, ccIds: [], title: "团队新任务" });
  await call(copy.token, "tasks/" + other.id + "/comments", { content: "正常评论" });
  await call(viewer.token, "import-csv", { projectId: project.id, csv: "标题\n只读" }, 403);
  await call(outsider.token, comments, null, 403);
  await call(outsider.token, projectPath + "/members", null, 403);
  await call(viewer.token, "agent/action", { tool: "update_task", args: { taskId: other.id, priority: "high" } }, 403);
  const entries = await call(outsider.token, "tasks?projectId=" + project.id);
  assert.deepEqual(entries, []);
});

test("日期异常、非法进度和不完整请求均不会写入或发通知", async () => {
  const { task, taskPath, transition, current } = await setup("日期与异常");
  const inbox = (await state(viewer)).notifications;
  for (const dueDate of ["2028-02-30", "2028-01-31", "2028-13-01"]) {
    await put(dispatcher, taskPath, { title: "错误日期", dueDate }, 400);
  }
  for (const percent of [-1, 100.1, 10.5, "12"]) {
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
  const create = { requestId: randomUUID(), title: "历史记录", projectId: project.id };
  const task = await call(dispatcher.token, "tasks", create);
  await call(dispatcher.token, "tasks/" + task.id + "/transition", { action: "submit" });
  await del(owner, "columns/col_review", 400);
  await call(dispatcher.token, "tasks/" + task.id + "/transition", { action: "approve" });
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
