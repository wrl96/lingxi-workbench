"use strict";
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { setTimeout: delay } = require("node:timers/promises");

const port = process.env.TEST_PORT;
assert(port && process.env.LINGXI_DATA_DIR && /^lingxi_test_[0-9a-f]{32}$/.test(process.env.PGDATABASE));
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

async function stop(signal = "SIGTERM") {
  if (server && server.exitCode === null && !server.killed) {
    server.kill(signal);
    await once(server, "exit");
  }
}

async function request(token, url, body, method = body ? "POST" : "GET") {
  const response = await fetch(base + "/api/" + url, {
    method, signal: AbortSignal.timeout(15000), headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json();
  return { status: response.status, data };
}

async function call(token, url, body, status = 200, method) {
  const { status: actual, data } = await request(token, url, body, method);
  assert.equal(actual, status, `${url} · ${data.error || actual}`);
  return data;
}

module.exports = { start, stop, call, request, base };
