"use strict";
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { Client } = require("pg");
const { config: dbConfig } = require("../server/storage");
const { start, stop, call, request, base } = require("./fixture");

async function test() {
  await start();
  let nextPhone = 13900000000;
  const register = displayName => call(null, "auth/register", { username: String(++nextPhone), displayName, password: randomUUID() });
  await register("admin");
  const [owner, copy, dual, member, taskCopy, other] = await Promise.all(
    ["owner", "copy", "dual", "member", "taskCopy", "other"].map(register));
  const id = person => person.user.id;
  const get = (person, url) => call(person.token, url);
  const post = (person, url, data, status) => call(person.token, url, data, status);
  const put = (person, url, data, status) => call(person.token, url, data, status, "PUT");
  const del = (person, url, status) => call(person.token, url, null, status, "DELETE");
  const config = { name: "开业", memberIds: [id(dual), id(member)], ccIds: [id(copy), id(dual)] };
  const project = await post(owner, "projects", config);
  const pid = project.id, path = "projects/" + pid;
  const current = async (who = owner) => (await get(who, "projects")).find(p => p.id === pid);
  const action = async (person, action, status, content = "", snapshot) =>
    post(person, path + "/transition", { action, expectedRevision: (snapshot || await current()).revision, content }, status);
  await action(owner, "submit", 409);
  await put(owner, path, { status: "archived" }, 409);
  await post(owner, "projects", { ...config, status: "archived" }, 409);
  await put(member, path, { name: "无权修改" }, 403);
  assert((await current(copy)).permissions.edit);
  assert((await current(dual)).permissions.edit);
  await put(dual, path, { desc: "团队成员兼任抄送人" });
  await post(copy, path + "/members", { userId: id(other), role: "editor" });
  await del(copy, path + "/members/" + id(other));
  assert.equal(await current(other), undefined);
  await put(copy, path, { ownerId: id(member), memberIds: [id(owner), id(dual)] });
  assert.equal((await current()).ownerId, id(member));
  await put(copy, path, { ownerId: id(owner), memberIds: config.memberIds });
  const temporary = await post(owner, "projects", config);
  await del(member, "projects/" + temporary.id, 403);
  await del(copy, "projects/" + temporary.id);

  const create = { projectId: pid, title: "样品", assigneeId: id(member), ccIds: [id(taskCopy)], dueDate: "2020-01-01" };
  const phase = await post(copy, "milestones", { projectId: pid, title: "样品阶段" });
  const prerequisite = await post(copy, "tasks", { ...create, title: "准备原料" });
  const task = await post(copy, "tasks", { ...create, milestoneId: phase.id, dependencies: [prerequisite.id] });
  await put(copy, "milestones/" + phase.id, { projectId: null }, 409);
  const taskPath = "tasks/" + task.id;
  const transition = taskPath + "/transition";
  const taskAction = (person, action, status) => post(person, transition, { action }, status);
  await put(copy, taskPath, { subtasks: [{ title: "无效日期", dueDate: "2027-02-29" }] }, 400);
  const sorted = await put(copy, taskPath, { subtasks: [
    { title: "已完成", done: true, dueDate: "2019-01-01" }, { title: "稍后", dueDate: "2020-01-02" },
    { title: "随任务" }, { title: "先做", dueDate: "2019-12-31" },
  ] });
  assert.deepEqual(sorted.subtasks.map(s => s.title), ["先做", "随任务", "稍后", "已完成"]);
  const toggle = { action: "subtask", subtaskId: sorted.subtasks[0].id, done: true, expectedRevision: sorted.revision };
  await post(other, transition, toggle, 403);
  const checked = await post(member, transition, toggle);
  assert.equal(checked.subtasks.at(-1).title, "先做");
  assert.equal(checked.colId, "col_doing");
  await post(member, transition, toggle, 409);
  const log = await post(member, "timeLogs", { taskId: task.id, minutes: 10 });
  const comment = await post(member, taskPath + "/comments", { content: "原始记录" });
  const form = new FormData();
  form.append("attachments", new Blob(["archive"]), "清单.txt");
  const upload = await fetch(base + "/api/" + taskPath + "/comments", {
    method: "POST", headers: { Authorization: "Bearer " + member.token }, body: form,
  });
  assert.equal(upload.status, 200);
  const fileComment = await upload.json();
  const file = "comments/" + fileComment.id + "/attachments/" + fileComment.attachments[0].id;
  const related = await post(member, "ideas", { projectId: pid, title: "开业计划" });
  async function assertReadOnly() {
    for (const person of [copy, owner, dual, member, taskCopy]) {
      await put(person, path, { name: "试图编辑" }, 403);
      await del(person, path, 403);
      await put(person, taskPath, { title: "试图修改" }, 403);
      await post(person, taskPath + "/comments", { content: "不可写" }, 403);
      await taskAction(person, "reopen", 403);
      await post(person, "tasks", create, 403);
      await del(person, taskPath, 403);
    }
    await post(copy, path + "/members", { userId: id(other), role: "editor" }, 403);
    await del(owner, path + "/members/" + id(copy), 403);
    await del(copy, "comments/" + fileComment.id, 403);
    await del(member, "comments/" + comment.id, 403);
    await del(member, "timeLogs/" + log.id, 403);
    await put(member, "ideas/" + related.id, { title: "新计划" }, 403);
    await post(copy, "import-csv", { projectId: pid, csv: "标题\n不可导入" }, 403);
    await post(owner, "agent/action", { tool: "update_task", args: { taskId: task.id, priority: "high" } }, 403);
    const data = await fetch(base + "/api/" + file, { headers: { Authorization: "Bearer " + member.token } });
    assert.equal(await data.text(), "archive");
    assert.equal((await get(taskCopy, taskPath + "/comments")).length, 2);
  }
  await action(taskCopy, "close", 403);
  await action(member, "close", 403);
  const snapshot = await current();
  assert.equal((await action(copy, "close")).status, "closed");
  assert.equal((await get(member, "reports")).totals.overdue, 0);
  await taskAction(taskCopy, "approve", 403);
  await assertReadOnly();
  await action(member, "reopen", 403);
  await action(owner, "reopen");
  await action(copy, "close", 409, "", snapshot);
  await action(owner, "submit", 409);
  await put(copy, taskPath, { title: "新样品" });
  await taskAction(member, "submit");
  await action(owner, "submit", 409);
  await taskAction(taskCopy, "approve");
  await del(copy, "milestones/" + phase.id, 409);
  await del(owner, "tasks/" + prerequisite.id, 409);
  await put(copy, taskPath, { title: "需先重开" }, 403);
  await post(copy, transition, { ...toggle, done: false }, 403);
  await taskAction(taskCopy, "reopen", 403);
  const reopened = await taskAction(copy, "reopen");
  assert.equal(reopened.confirmedBy, null);
  assert.equal(reopened.colId, "col_doing");
  assert(reopened.history.some(h => h.action === "验收通过"));
  assert.equal(reopened.milestoneId, phase.id);
  assert.deepEqual(reopened.dependencies, [prerequisite.id]);
  await del(copy, "milestones/" + phase.id);
  await del(owner, "tasks/" + prerequisite.id);
  await put(copy, taskPath, { title: "补充样品" });
  await taskAction(dual, "approve");
  await put(owner, path, { ccIds: [] });
  await action(owner, "submit", 409);
  await put(owner, path, { ccIds: config.ccIds });
  await action(copy, "submit", 403);
  await action(copy, "approve", 403);
  const first = await action(owner, "submit", 200, "第一版");
  assert.equal(first.status, "review");
  await action(owner, "approve", 403);
  await action(taskCopy, "approve", 403);
  await action(member, "approve", 403);
  await action(copy, "reject", 400);
  await assertReadOnly();
  await action(dual, "close");
  await action(copy, "approve", 403);
  assert.equal((await action(copy, "reopen")).status, "review");
  assert.equal((await action(copy, "reject", 200, "补充清单")).status, "active");
  await taskAction(owner, "reopen");
  await action(owner, "submit", 409);
  await taskAction(copy, "approve");
  const last = await action(owner, "submit", 200, "最终版");
  await action(dual, "approve", 409, "", first);
  const replies = await Promise.all([copy, dual].map(person => request(person.token, path + "/transition",
    { action: "approve", content: "通过", expectedRevision: last.revision })));
  assert.deepEqual(replies.map(r => r.status).sort(), [200, 403]);
  const legacy = await post(owner, "projects", config);
  await stop();
  // Simulate the original manual archive flag and a pre-isCc viewer membership.
  assert(/^lingxi_test_[0-9a-f]{32}$/.test(dbConfig.database) && ["localhost", "127.0.0.1"].includes(dbConfig.host));
  const db = new Client(dbConfig);
  await db.connect();
  try {
    await db.query(`UPDATE projects SET data = (data - 'revision') || '{"status":"archived"}'::jsonb WHERE id=$1`, [legacy.id]);
    await db.query("UPDATE project_members SET data = data - 'isCc' WHERE id=$1", [legacy.id + ":" + id(copy)]);
  } finally { await db.end(); }
  await start();
  const legacyPath = "projects/" + legacy.id;
  await put(copy, legacyPath, { name: "历史项目" }, 403);
  await post(member, legacyPath + "/transition", { action: "reopen", expectedRevision: 0 }, 403);
  const restored = await post(copy, legacyPath + "/transition", { action: "reopen", expectedRevision: 0 });
  assert.equal(restored.status, "active");
  assert(restored.permissions.edit);
  const saved = await current();
  assert.equal(saved.status, "archived");
  assert.equal(saved.submission.userId, id(owner));
  assert.equal(saved.submission.content, "最终版");
  assert.equal(saved.acceptance.userId, id(replies[0].status === 200 ? copy : dual));
  assert.equal(saved.acceptance.taskCount, 1);
  assert.equal(saved.history.filter(h => h.action === "approve").length, 1);
  assert(saved.history.some(h => h.action === "reject" && h.content === "补充清单"));
  assert(!Object.values(saved.permissions).some(Boolean));
  await action(copy, "reopen", 403);
  await action(owner, "close", 403);
  await assertReadOnly();
  console.log("项目管理、暂停与恢复、任务重开、总验收退回、并发验收和只读存档重启恢复通过");
}
test().catch(err => { console.error(err); process.exitCode = 1; }).finally(() => stop());
