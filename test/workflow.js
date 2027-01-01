"use strict";
const assert = require("node:assert/strict");
const { start, stop, call, base } = require("./fixture");
const { randomUUID, createHash } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");

async function test() {
  const password = randomUUID();
  const legacy = { users: [{ id: "u_one", username: "first", displayName: "负责人", role: "owner",
    salt: "salt", passwordHash: createHash("sha256").update("salt" + password).digest("hex") }],
    tasks: [{ id: "legacy", title: "旧任务", colId: "col_todo" }] };
  const legacyPath = path.join(process.env.LINGXI_DATA_DIR, "db.json");
  await fs.writeFile(legacyPath, JSON.stringify(legacy));
  await start();
  const { token: owner } = await call(null, "auth/login", { username: "first", password });
  let nextPhone = 13900000000;
  const register = displayName => call(null, "auth/register", { username: String(++nextPhone), displayName, password });
  const [assigner, worker, partner, cc, outside, stranger] = await Promise.all(
    ["assigner", "worker", "partner", "cc", "outside", "stranger"].map(register));
  const project = await call(owner, "projects", { name: "项目", startDate: "2020-01-01", endDate: "2020-01-31",
    memberIds: [assigner.user.id, worker.user.id, partner.user.id], ccIds: [cc.user.id] });
  const managed = await call(cc.token, "tasks", { title: "项目抄送人创建任务", projectId: project.id });
  assert.equal(managed.assigneeId, project.ownerId);
  await call(cc.token, "tasks/" + managed.id, null, 200, "DELETE");
  await call(worker.token, "tasks", { title: "不能把任务分配给抄送人", projectId: project.id, assigneeId: cc.user.id }, 400);
  const task = await call(assigner.token, "tasks", { title: "阶段一", startDate: "2020-01-01", dueDate: "2020-01-02", projectId: project.id, assigneeId: worker.user.id,
    dispatcherId: assigner.user.id, collaboratorIds: [partner.user.id], ccIds: [outside.user.id] });
  const url = "tasks/" + task.id;
  const transition = url + "/transition";
  const current = async token => (await call(token, "bootstrap")).tasks.find(t => t.id === task.id);
  assert.equal(task.dispatcherId, assigner.user.id);
  assert.equal(await current(stranger.token), undefined);
  await call(stranger.token, url + "/comments", null, 403);
  await call(partner.token, url + "/comments", { content: "请复核清单" });
  await call(partner.token, transition, { action: "progress", content: "盘点中" });
  await call(partner.token, transition, { action: "submit" }, 403);
  await call(partner.token, url, { assigneeId: partner.user.id }, 403, "PUT");
  await call(assigner.token, transition, { action: "submit" }, 403);
  await call(assigner.token, transition, { action: "approve" }, 403);
  await call(cc.token, transition, { action: "reject", content: "尚未提交" }, 403);
  const inbox = await call(outside.token, "bootstrap");
  assert.deepEqual(inbox.tasks.map(t => t.id), [task.id]);
  assert.equal(inbox.projects.length, 0);
  assert(inbox.tasks[0].permissions.edit && inbox.tasks[0].permissions.directApprove);
  assert(!inbox.tasks[0].permissions.remove && !inbox.tasks[0].permissions.assign);
  assert.equal(inbox.comments[0].content, "请复核清单");
  assert.equal(inbox.tasks[0].percent, 100);
  assert.equal(inbox.tasks[0].colId, "col_doing");
  assert(inbox.notifications.length);
  assert.deepEqual(await call(outside.token, "notifications?latest=1"), [{ id: inbox.notifications[0].id }]);
  assert(!(await call(worker.token, "agent/run", { skill: "weekly_report" })).text.includes("旧任务"));
  await call(worker.token, "tasks/legacy", { title: "他人的个人任务" }, 403, "PUT");
  await call(cc.token, url + "/comments", { content: "项目抄送意见" });
  await call(outside.token, transition, { action: "submit" }, 403);
  await call(cc.token, "agent/action", { tool: "update_task", args: { taskId: task.id, priority: "low" } });
  await call(assigner.token, url, { colId: "col_done" }, 409, "PUT");
  await call(worker.token, transition, { action: "progress", content: "初稿" });
  assert.equal((await call(worker.token, "reports")).totals.overdue, 1);
  await call(worker.token, transition, { action: "submit", content: "无效输入", percent: 101 }, 400);
  assert.equal((await current(worker.token)).colId, "col_doing");
  assert.equal((await current(worker.token)).progress, "初稿");
  await call(worker.token, transition, { action: "submit", content: "手填不可用", percent: 95 }, 400);
  const first = await call(worker.token, transition, { action: "submit", content: "清单待复核" });
  assert.equal((await current(assigner.token)).percent, 100);
  assert.equal((await current(cc.token)).progress, "清单待复核");
  assert.equal(first.history.at(-1).percent, undefined);
  assert.equal((await current(assigner.token)).permissions.review, false);
  for (const actor of [cc, outside]) assert.equal((await current(actor.token)).permissions.review, true);
  assert.equal((await call(worker.token, "reports")).totals.overdue, 0);
  await call(assigner.token, url, null, 403, "DELETE");
  await call(worker.token, transition, { action: "approve" }, 403);
  await call(assigner.token, transition, { action: "approve" }, 403);
  await call(owner, transition, { action: "approve" }, 403);
  await call(assigner.token, transition, { action: "reject", content: "无权退回" }, 403);
  await call(cc.token, transition, { action: "reject" }, 400);
  await call(cc.token, transition, { action: "reject", content: "补充材料" });
  assert.equal((await current(worker.token)).history.at(-1).content, "补充材料");
  const second = await call(owner, transition, { action: "submit", content: "材料已补齐" });
  await call(outside.token, transition, { action: "approve", submittedAt: first.submittedAt }, 409);
  assert.equal((await current(assigner.token)).colId, "col_review");
  const approve = () => fetch(base + "/api/" + transition, {
    method: "POST", headers: { Authorization: "Bearer " + outside.token },
    body: JSON.stringify({ action: "approve", submittedAt: second.submittedAt }),
  }).then(res => res.status);
  assert.deepEqual((await Promise.all([approve(), approve()])).sort(), [200, 403]);
  const finalCopy = await call(assigner.token, "bootstrap");
  assert.equal(finalCopy.tasks[0].colId, "col_done");
  assert(!finalCopy.tasks[0].permissions.edit && !finalCopy.tasks[0].permissions.review);
  for (const title of ["新评论", "更新进展", "提交验收", "退回修改", "验收通过"]) {
    assert(finalCopy.notifications.some(n => n.title === title && n.link === "#/" + url), title);
  }
  assert(inbox.notifications.some(n => n.title === "新任务分配" && n.link === "#/" + url));
  assert.equal((await current(outside.token)).confirmedBy, outside.user.id);
  await call(worker.token, transition, { action: "progress", content: "已完成后不能修改" }, 403);
  const another = await call(null, "auth/login", { username: worker.user.username, password });
  await call(worker.token, "auth/logout", {});
  await call(another.token, "me");
  await call(worker.token, "me", null, 401);
  await stop();
  await start();
  await call(worker.token, "me", null, 401);
  await call(another.token, "me");
  const state = await call(owner, "bootstrap");
  assert.equal(state.tasks.length, 2);
  const saved = state.tasks.find(t => t.id === task.id);
  assert.equal(saved.colId, "col_done");
  assert.equal(saved.percent, 100);
  assert.equal(saved.progress, "材料已补齐");
  assert.deepEqual(saved.history.filter(h => h.action === "提交验收").map(h => h.content), ["清单待复核", "材料已补齐"]);
  assert.equal(saved.confirmedBy, outside.user.id);
  assert.equal(saved.history.filter(h => h.action === "验收通过").length, 1);
  assert.deepEqual(JSON.parse(await fs.readFile(legacyPath)), legacy);
  console.log("迁移、隔离、跨角色协作、并发验收、退出及重启恢复通过");
}
test().catch(err => { console.error(err); process.exitCode = 1; }).finally(stop);
