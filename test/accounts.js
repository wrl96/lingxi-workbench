"use strict";
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { start, stop, call } = require("./fixture");

async function test() {
  await start();
  const password = randomUUID();
  const register = (username, status) => call(null, "auth/register", { username, password, role: "owner" }, status);
  for (const value of ["admin", "1890000000", "189000000000", "12345678901", "1890000000x", 18900000001]) {
    await register(value, 400);
  }
  const root = await register("18900000000");
  const admin = root.token;
  const a = await register("18900000001");
  const b = await register("18900000002");
  assert.equal(a.user.role, "member");
  const path = "users/" + a.user.id;
  const change = (data, status, token = admin) => call(token, path, data, status, "PUT");
  const login = (username, password, status) => call(null, "auth/login", { username, password }, status);
  await register(a.user.username, 409);
  await call(b.token, "users", null, 403);
  await call(b.token, "users", { username: "18900000003", password }, 403);
  await call(admin, "users", { username: "invalid", password }, 400);
  await call(admin, "users", { username: "18900000003", password, displayName: "新账号" });
  await change({ disabled: true, expectedRevision: 0 }, 403, b.token);
  await change({ role: "owner", expectedRevision: 0 }, 400);
  await call(admin, "users/" + root.user.id, { disabled: true, expectedRevision: 0 }, 403, "PUT");
  const project = await call(a.token, "projects", { name: "异地项目" });
  const task = await call(a.token, "tasks", { title: "外部任务", projectId: project.id });
  const personal = await call(a.token, "tasks", { title: "个人任务" });
  await call(a.token, "notes", { title: "记录" });
  await call(a.token, "tasks/" + task.id + "/comments", { content: "进展" });
  const global = await call(admin, "bootstrap");
  assert.equal(global.projects.length, 1);
  assert.equal(global.tasks.length, 2);
  assert.equal(global.notes.length, 1);
  assert.equal(global.comments.length, 1);
  assert(!global.projects[0].permissions.edit && !global.projects[0].permissions.createTask);
  assert(global.tasks.every(t => !Object.values(t.permissions).some(Boolean)));
  const outside = await call(b.token, "bootstrap");
  for (const key of ["projects", "notes", "tasks", "comments"]) assert.equal(outside[key].length, 0);
  assert(!JSON.stringify(outside.allUsers).includes(a.user.username));
  const users = await call(admin, "users");
  assert.equal(users.length, 4);
  assert(!/password|salt|calendarKey|sessionVersion|revoked/i.test(JSON.stringify(users)));
  await call(admin, "projects/" + project.id, { name: "修改" }, 403, "PUT");
  for (const t of [task, personal]) {
    await call(admin, "tasks/" + t.id, { title: "修改" }, 403, "PUT");
    await call(admin, "tasks/" + t.id + "/transition", { action: "approve" }, 403);
  }
  await change({ username: b.user.username, expectedRevision: 0 }, 409);
  await change({ username: "错误", expectedRevision: 0 }, 400);
  const updated = await change({ username: "18900000009", displayName: "新昵称", email: "member@example.org", expectedRevision: 0 });
  await call(a.token, "me", null, 401);
  const s1 = await login(updated.username, password);
  await change({ disabled: true, expectedRevision: 0 }, 409);
  await change({ disabled: true, expectedRevision: updated.revision });
  await call(s1.token, "me", null, 401);
  await login(updated.username, password, 401);
  await call(b.token, "projects", { name: "新项目", ccIds: [a.user.id] }, 400);
  await change({ disabled: false, expectedRevision: 2 });
  await call(s1.token, "me", null, 401);
  const s2 = await login(updated.username, password);
  const newPassword = randomUUID();
  await change({ newPassword, expectedRevision: 3 });
  await stop();
  await start();
  await call(s2.token, "me", null, 401);
  await login(updated.username, password, 401);
  const fresh = await login(updated.username, newPassword);
  assert.equal((await call(fresh.token, "projects"))[0].id, project.id);
  console.log("账号管理、全局只读、人员隔离、手机号与凭据失效验证通过");
}
test().catch(e => { console.error(e); process.exitCode = 1; }).finally(stop.bind(null, "SIGTERM"));
