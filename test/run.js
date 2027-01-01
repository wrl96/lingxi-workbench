"use strict";
const { Client } = require("pg");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { createServer } = require("node:net");
const { config } = require("../server/storage");

async function suite(file) {
  if (!["127.0.0.1", "localhost"].includes(config.host)) throw new Error("测试仅允许本机 PostgreSQL");
  const db = new Client(config);
  const name = "lingxi_test_" + randomUUID().replaceAll("-", "");
  const dir = await fs.mkdtemp(join(tmpdir(), "lingxi-test-"));
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  await db.connect();
  try {
    await db.query("CREATE DATABASE " + name);
    const child = spawn(process.execPath, [file], {
      stdio: "inherit",
      env: { ...process.env, PGDATABASE: name, LINGXI_DATA_DIR: dir, HOST: "127.0.0.1", TEST_PORT: String(port) },
    });
    const [code] = await once(child, "exit");
    if (code !== 0) process.exitCode = 1;
  } finally {
    await db.query("DROP DATABASE IF EXISTS " + name + " WITH (FORCE)");
    await db.end();
    await fs.rm(dir, { recursive: true, force: true });
  }
}

(async () => {
  const files = ["server/_apitest.js", "_regression.js", "_llmtest.js", "test/workflow.js", "test/attachments.js", "test/collaboration.js", "test/projects.js", "test/accounts.js", "test/calendar.js", "test/transactions.js"];
  if (process.argv[2] === "--load") return suite("test/load.js");
  if (process.argv[2] === "--collaboration") return suite("test/collaboration.js");
  for (const file of files) await suite(file);
})().catch(err => { console.error(err); process.exitCode = 1; });
