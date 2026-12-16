"use strict";
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { setTimeout: delay } = require("node:timers/promises");
const { randomUUID, createHash } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");

const port = process.env.TEST_PORT;
assert(port && process.env.PGDATABASE?.startsWith("lingxi_test_"));
const base = "http://127.0.0.1:" + port;
let server;

async function start() {
  server = spawn(process.execPath, ["server/server.js"], {
    env: { ...process.env, PORT: port }, stdio: ["ignore", "ignore", "inherit"],
  });
  for (let i = 0; i < 60; i++) {
    if (server.exitCode !== null) break;
    try { if ((await fetch(base)).ok) return; } catch {}
    await delay(100);
  }
  throw new Error("测试服务未启动");
}

async function stop() {
  if (server && server.exitCode === null && !server.killed) {
    server.kill();
    await once(server, "exit");
  }
}

async function call(token, url, body, status = 200, method = body ? "POST" : "GET") {
  const response = await fetch(base + "/api/" + url, {
    method, headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json();
  assert.equal(response.status, status, `${url} · ${data.error || response.status}`);
  return data;
}

async function test() {
  const password = randomUUID();
  const legacy = { users: [{ id: "u_one", username: "first", displayName: "负责人", role: "owner",
    salt: "salt", passwordHash: createHash("sha256").update("salt" + password).digest("hex") }],
    tasks: [{ id: "legacy", title: "旧任务", colId: "col_todo" }] };
  const legacyPath = path.join(process.env.LINGXI_DATA_DIR, "db.json");
  await fs.writeFile(legacyPath, JSON.stringify(legacy));
  await start();
  const { token: owner } = await call(null, "auth/login", { username: "first", password });
  const register = username => call(null, "auth/register", { username, password });
  const [assigner, worker, cc, outside] = await Promise.all(["assigner", "worker", "cc", "outside"].map(register));
  const project = await call(owner, "projects", { name: "项目", memberIds: [assigner.user.id, worker.user.id], ccIds: [cc.user.id] });
  const task = await call(assigner.token, "tasks", { title: "阶段一", startDate: "2020-01-01", dueDate: "2020-01-02", projectId: project.id, assigneeId: worker.user.id,
    collaboratorIds: ["u_one"], ccIds: [outside.user.id] });
  const url = "tasks/" + task.id;
  const transition = url + "/transition";
  const inbox = await call(outside.token, "bootstrap");
  assert.deepEqual(inbox.tasks.map(t => t.id), [task.id]);
  assert.equal(inbox.projects.length, 0);
  assert.equal(inbox.tasks[0].permissions.comment, false);
  assert(inbox.notifications.length);
  assert.deepEqual(await call(outside.token, "notifications?latest=1"), [{ id: inbox.notifications[0].id }]);
  assert(!(await call(worker.token, "agent/run", { skill: "weekly_report" })).text.includes("旧任务"));
  await call(worker.token, "tasks/legacy", { title: "他人的个人任务" }, 403, "PUT");
  await call(cc.token, url + "/comments", { content: "无权评论" }, 403);
  await call(outside.token, transition, { action: "submit" }, 403);
  await call(cc.token, "agent/action", { tool: "update_task", args: { taskId: task.id, priority: "low" } }, 403);
  await call(assigner.token, url, { colId: "col_done" }, 409, "PUT");
  await call(worker.token, transition, { action: "progress", content: "初稿", percent: 50 });
  assert.equal((await call(worker.token, "reports")).totals.overdue, 1);
  await call(worker.token, transition, { action: "submit" });
  assert.equal((await call(worker.token, "reports")).totals.overdue, 0);
  await call(assigner.token, url, null, 403, "DELETE");
  await call(worker.token, transition, { action: "approve" }, 403);
  await call(cc.token, transition, { action: "approve" }, 403);
  await call(assigner.token, transition, { action: "reject" }, 400);
  await call(assigner.token, transition, { action: "reject", content: "补充材料" });
  await call(owner, transition, { action: "submit" });
  const approve = () => fetch(base + "/api/" + transition, {
    method: "POST", headers: { Authorization: "Bearer " + assigner.token },
    body: JSON.stringify({ action: "approve" }),
  }).then(res => res.status);
  assert.deepEqual((await Promise.all([approve(), approve()])).sort(), [200, 403]);
  const another = await call(null, "auth/login", { username: "worker", password });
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
  assert.equal(saved.percent, 50);
  assert.equal(saved.confirmedBy, assigner.user.id);
  assert.equal(saved.history.filter(h => h.action === "验收通过").length, 1);
  assert.deepEqual(JSON.parse(await fs.readFile(legacyPath)), legacy);
  console.log("迁移、隔离、跨角色协作、并发验收、退出及重启恢复通过");
}
test().catch(err => { console.error(err); process.exitCode = 1; }).finally(stop);
