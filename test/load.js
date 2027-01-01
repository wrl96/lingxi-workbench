"use strict";

// Fixed-size local workload. The fixture starts only on the test runner's loopback port.
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { start, stop, call } = require("./fixture");
const parallel = 16, count = 400;
const groups = ["bootstrap", "reports", "project", "comments", "write"];

async function run() {
  await start();
  let nextPhone = 13900000000;
  const register = displayName => call(null, "auth/register", { username: String(++nextPhone), displayName, password: randomUUID() });
  const owner = await register("loadowner");
  const members = await Promise.all(Array.from({ length: 8 }, (_, i) => register("member" + i)));
  const tasks = [];
  for (let i = 0; i < 10; i++) {
    const project = await call(owner.token, "projects", { name: "并发测试" + i,
      startDate: "2028-01-01", endDate: "2028-03-01", memberIds: members.map(m => m.user.id) });
    const csv = ["标题,负责人,开始日期,截止日期", ...Array.from({length: 100}, (_, j) =>
      `任务-${i}-${j},member${j % members.length},2028-01-01,2028-02-29`)].join("\n");
    const imported = await call(owner.token, "import-csv", { projectId: project.id, csv });
    assert.equal(imported.created, 100);
    const items = await call(owner.token, "tasks?projectId=" + project.id);
    assert.equal(items.length, 100);
    tasks.push(...items);
  }

  const results = [];
  const writes = new Map();
  let next = 0;
  async function client() {
    while (next < count) {
      const n = next++;
      const group = groups[n % groups.length];
      const task = tasks[n * 37 % tasks.length]; // Unique for this workload.
      const actor = members.find(m => m.user.id === task.assigneeId);
      const route = "tasks/" + task.id;
      const begin = performance.now();
      switch (group) {
        case "bootstrap":
          assert.equal((await call(actor.token, "bootstrap")).tasks.length, tasks.length);
          break;
        case "reports":
          assert.equal((await call(actor.token, "reports")).totals.tasks, tasks.length);
          break;
        case "project":
          assert.equal((await call(actor.token, "tasks?projectId=" + task.projectId)).length, 100);
          break;
        case "comments":
          assert(Array.isArray(await call(actor.token, route + "/comments")));
          break;
        case "write": {
          const content = "进展-" + n;
          if (n % 2) {
            await call(actor.token, route + "/comments", { content, requestId: randomUUID() });
          } else {
            await call(actor.token, route + "/transition", { action: "progress", content,
              expectedRevision: task.revision });
          }
          writes.set(task.id, content);
          break;
        }
      }
      results.push({ group, elapsed: performance.now() - begin });
    }
  }
  const startTime = performance.now();
  const settled = await Promise.allSettled(Array.from({length: parallel}, client));
  const elapsed = performance.now() - startTime;
  const failure = settled.find(result => result.status === "rejected");
  if (failure) throw failure.reason;
  assert.equal(results.length, count);
  console.log(`并发 ${parallel}，10 项目，${tasks.length} 任务，${count} 请求，${(1000 * count / elapsed).toFixed(1)} 请求/秒`);
  for (const group of ["all", ...groups]) {
    const times = results.filter(r => group === "all" || r.group === group).map(r => r.elapsed).sort((a, b) => a - b);
    const p = value => Math.ceil(times[Math.ceil(times.length * value) - 1]);
    console.log(`${group} n=${times.length} p50=${p(.5)}ms p95=${p(.95)}ms max=${p(1)}ms`);
  }
  await stop();
  await start();
  const persisted = await call(owner.token, "bootstrap");
  assert.equal(persisted.tasks.length, tasks.length);
  assert.equal(writes.size, 80);
  assert.equal(persisted.comments.length, 40);
  const updates = persisted.tasks.filter(t => t.progress);
  assert.equal(updates.length, 40);
  for (const [key, text] of [...persisted.comments.map(c => [c.taskId, c.content]), ...updates.map(t => [t.id, t.progress])]) {
    assert.equal(writes.get(key), text);
    writes.delete(key);
  }
  assert.equal(writes.size, 0);
  console.log("重启后 40 条进展和 40 条评论全部匹配");
}

run().catch(err => { console.error(err); process.exitCode = 1; }).finally(() => stop());
