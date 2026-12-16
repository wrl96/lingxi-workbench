"use strict";
const assert = require("node:assert/strict");
const { Client } = require("pg");
const DB = require("../server/db");

async function test() {
  assert(/^lingxi_test_[0-9a-f]{32}$/.test(DB.config.database));
  assert(["127.0.0.1", "localhost"].includes(DB.config.host));
  assert(process.env.LINGXI_DATA_DIR && process.env.TEST_PORT);
  const reader = new Client(DB.config);
  await reader.connect();
  try {
    await DB.initialize();
    await DB.write(() => {
      DB.append("tasks", { id: "A", history: [] });
      DB.append("tasks", { id: "B", history: [] });
    });
    const read = async () => (await reader.query("SELECT data FROM tasks ORDER BY id")).rows.map(row => row.data);
    const original = await read();
    let notified = false;
    let resume, ready;
    const wait = new Promise(resolve => { resume = resolve; });
    const started = new Promise(resolve => { ready = resolve; });
    const pending = DB.write(async () => {
      const task = DB.editOne("tasks", "A");
      task.history.push("进展");
      DB.append("tasks", { id: "C", history: [] });
      DB.db.tasks[1].history.push("批量编辑");
      assert.equal(DB.db.tasks[0], task);
      // Force PostgreSQL's deferred reference check to fail at COMMIT.
      DB.append("comments", { id: "invalid", taskId: "missing" });
      DB.afterCommit(() => { notified = true; });
      ready();
      await wait;
    });
    await Promise.race([started, pending]);
    try {
      assert.deepEqual(DB.db.tasks, original);
      assert.deepEqual(await read(), original);
    } finally {
      resume();
    }
    await assert.rejects(pending, { code: "23503" });
    assert.deepEqual(DB.db.tasks, original);
    assert.deepEqual(await read(), original);
    assert.deepEqual(DB.db.comments, []);
    assert.equal(notified, false);
    await DB.write(() => DB.editOne("tasks", "A").history.push("重试成功"));
    assert.deepEqual((await read())[0].history, ["重试成功"]);
    assert.deepEqual(DB.db.tasks, await read());
    console.log("事务隔离、提交失败回滚、通知取消及后续写入恢复通过");
  } finally {
    await reader.end();
    await DB.close();
  }
}
test().catch(err => { console.error(err); process.exitCode = 1; });
