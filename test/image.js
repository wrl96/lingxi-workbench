"use strict";
// Receives only this test script via stdin. No volumes or network are attached.
const fs = require("node:fs");
const assert = require("node:assert/strict");
assert.notEqual(process.getuid(), 0);
for (const file of ["server/schema.sql", "server/server.js", "public/js/workflow.js", "public/js/project-workflow.js",
  "public/js/agenda.js", "public/js/calendar.js", "public/js/accounts.js", "public/index.html"]) {
  assert(fs.existsSync(file), file);
}
for (const file of [".env", ".git", "server/_apitest.js", "server/secret.key"]) {
  assert(!fs.existsSync(file), file);
}
assert.deepEqual(fs.readdirSync("server/data"), []);
require("pg");
require("nodemailer");
assert.equal(typeof require("./server/calendar").feed, "function");
assert.equal(typeof require("./js/schedule"), "function");
assert.equal(typeof require("./js/attachments").validate, "function");
console.log("应用镜像通过运行身份、文件与依赖检查");
