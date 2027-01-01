"use strict";
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { readdir } = require("node:fs/promises");
const { join } = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { Client } = require("pg");
const { config } = require("../server/storage");
const { start, stop, call, base } = require("./fixture");

const name = "样品核对 (01).txt";
const other = "验收清单.csv";
const bytes = Buffer.from([0, 1, 2, 128, 255]);
const csv = Buffer.from("名称,数量\n样品,12");
function form(data = bytes, content = "", requestId = randomUUID(), extra = csv) {
  const body = new FormData();
  body.set("content", content);
  body.set("requestId", requestId);
  body.append("attachments", new Blob([data]), name);
  if (extra) body.append("attachments", new Blob([extra]), other);
  return body;
}
async function upload(token, task, body, expected = 200) {
  const r = await fetch(base + "/api/tasks/" + task.id + "/comments", {
    method: "POST", headers: { Authorization: "Bearer " + token }, body,
  });
  const comment = await r.json();
  assert.equal(r.status, expected, comment.error);
  return comment;
}
async function download(token, comment, expected = 200, index = 0) {
  const r = await fetch(base + "/api/comments/" + comment.id + "/attachments/" + comment.attachments[index].id, {
    headers: token ? { Authorization: "Bearer " + token } : {},
  });
  assert.equal(r.status, expected);
  if (expected !== 200) return;
  assert.equal(r.headers.get("Content-Type"), "application/octet-stream");
  assert.equal(r.headers.get("X-Content-Type-Options"), "nosniff");
  assert.equal(decodeURIComponent(r.headers.get("Content-Disposition")), "attachment; filename*=UTF-8''" + (index ? other : name));
  assert.deepEqual(Buffer.from(await r.arrayBuffer()), index ? csv : bytes);
}
async function checkFiles(...comments) {
  const expected = comments.flatMap(c => c.attachments.map(f => f.id + ".bin")).sort();
  const list = () => readdir(join(process.env.LINGXI_DATA_DIR, "files"));
  for (let i = 0; i < 30; i++) {
    if ((await list()).length === expected.length) break;
    await delay(20);
  }
  assert.deepEqual((await list()).sort(), expected);
}
async function test() {
  assert(/^lingxi_test_[0-9a-f]{32}$/.test(config.database) && ["localhost", "127.0.0.1"].includes(config.host));
  await start();
  let nextPhone = 13900000000;
  const register = displayName => call(null, "auth/register", { username: String(++nextPhone), displayName, password: randomUUID() });
  await register("admin");
  const [owner, worker, copy, stranger] = await Promise.all(["owner", "worker", "copy", "stranger"].map(register));
  const project = await call(owner.token, "projects", { name: "交付", memberIds: [worker.user.id] });
  const task = await call(owner.token, "tasks", { projectId: project.id, title: "核对样品",
    assigneeId: worker.user.id, ccIds: [copy.user.id] });
  const url = "tasks/" + task.id;
  const personal = await call(owner.token, "tasks", { title: "个人" });
  await upload(owner.token, personal, form(), 400);
  await upload(stranger.token, task, form(), 403);
  await upload(worker.token, task, form(""), 400);
  await upload(worker.token, task, form(bytes, "字".repeat(2001)), 400);
  const half = Buffer.alloc(10 * 1024 * 1024);
  await upload(worker.token, task, form(half, "", randomUUID(), Buffer.alloc(half.length + 1)), 413);
  const multiple = form();
  for (let i = 0; i < 9; i++) multiple.append("attachments", new Blob([bytes]), i + ".txt");
  await upload(worker.token, task, multiple, 400);
  const invalid = form();
  invalid.append("attachments", "伪造附件");
  await upload(worker.token, task, invalid, 400);
  await call(worker.token, url + "/comments", { content: "无效关联", attachments: [{ id: "x" }] }, 400);

  // Force an actual PostgreSQL failure after the file write. No comment, receipt or file should survive.
  const sql = new Client(config);
  const requestId = randomUUID();
  await sql.connect();
  try {
    await sql.query("ALTER TABLE comments ADD CONSTRAINT reject_write CHECK (false) NOT VALID");
    await upload(worker.token, task, form(bytes, "请验收", requestId), 500);
    await sql.query("ALTER TABLE comments DROP CONSTRAINT reject_write");
  } finally { await sql.end(); }
  await checkFiles();
  assert.deepEqual(await call(worker.token, url + "/comments"), []);
  const atLimit = await upload(worker.token, task, form(half, "", randomUUID(), half));
  assert.equal(atLimit.attachments.reduce((total, f) => total + f.size, 0), 20 * 1024 * 1024);
  await call(worker.token, "comments/" + atLimit.id, null, 200, "DELETE");
  await checkFiles();
  const first = await upload(worker.token, task, form(bytes, "请验收", requestId));
  assert.deepEqual(first.attachments.map(f => [f.name, f.size]), [[name, bytes.length], [other, csv.length]]);
  assert.equal(first.content, "请验收");
  assert.equal((await upload(worker.token, task, form(bytes, "请验收", requestId))).id, first.id);
  await upload(worker.token, task, form("不同内容", "请验收", requestId), 409);
  await upload(worker.token, task, form(bytes, "请验收", requestId, "不同内容"), 409);
  await checkFiles(first);

  const second = await upload(copy.token, task, form(bytes, "", randomUUID(), null));
  assert.equal(second.content, "");
  assert.equal(second.attachments.length, 1);
  await stop();
  await start();
  const inbox = await call(copy.token, "bootstrap");
  assert.deepEqual(inbox.comments.find(c => c.id === first.id).attachments, first.attachments);
  assert(!inbox.files.some(f => [name, other].includes(f.name)));
  await download(worker.token, { ...first, attachments: second.attachments }, 404);
  await download(null, first, 401);
  await download(stranger.token, first, 403);
  await download(copy.token, first);
  await download(copy.token, first, 200, 1);
  await download(worker.token, second);
  await download(owner.token, first);
  await call(worker.token, "comments/" + second.id, null, 403, "DELETE");
  await call(owner.token, url, { ccIds: [] }, 200, "PUT");
  await download(copy.token, second, 403);
  await download(copy.token, first, 403);
  await call(worker.token, "comments/" + first.id, null, 200, "DELETE");
  await download(owner.token, first, 404);
  await checkFiles(second);
  await call(owner.token, url, null, 200, "DELETE");
  await checkFiles();
  const last = await call(owner.token, "tasks", { projectId: project.id, title: "最后一项" });
  const third = await upload(owner.token, last, form());
  await call(owner.token, "projects/" + project.id, null, 200, "DELETE");
  await download(owner.token, third, 404);
  await checkFiles();
  console.log("评论附件 · 上传、权限、重试、回滚、重启和级联删除通过");
}
test().catch(err => { console.error(err); process.exitCode = 1; }).finally(() => stop());
