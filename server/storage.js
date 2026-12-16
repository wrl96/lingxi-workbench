"use strict";

const { Client } = require("pg");
const { AsyncLocalStorage } = require("node:async_hooks");
const { isDeepStrictEqual } = require("node:util");
const fs = require("node:fs");
const path = require("node:path");

const config = {
  host: process.env.PGHOST || "127.0.0.1",
  port: Number(process.env.PGPORT || 55439),
  database: process.env.PGDATABASE || "lingxi",
  user: process.env.PGUSER || "lingxi",
  connectionTimeoutMillis: 5000,
};
const dataDir = process.env.LINGXI_DATA_DIR || path.join(__dirname, "data");
const tables = {
  users: "users", projects: "projects", projectMembers: "project_members", tasks: "tasks",
  columns: "board_columns", comments: "comments", notifications: "notifications", timeLogs: "time_logs",
  goals: "goals", notes: "notes", clients: "clients", ideas: "ideas", canvas: "canvas",
  milestones: "milestones", events: "events", files: "files", retros: "retros",
  agentRules: "agent_rules", agentLogs: "agent_logs",
};
const settings = ["agentConfig", "mailConfig", "meta"];
const client = new Client(config);
const context = new AsyncLocalStorage();
let committed;
let pending = Promise.resolve();

// All existing views share a stable handle. Reads never see another request's draft.
const db = new Proxy({}, {
  get(_, key) {
    const tx = context.getStore();
    if (!tx) return committed[key];
    // Hand mutable handlers a private copy only for collections they touch.
    if (tx.draft[key] === committed[key] && committed[key] != null) {
      tx.draft[key] = structuredClone(committed[key]);
    } else if (tx.partial.delete(key)) {
      // A bulk handler after a targeted write may mutate any row. Keep already
      // edited objects stable and detach the remaining shared rows first.
      tx.draft[key].forEach((row, i, list) => {
        if (row === committed[key][i]) list[i] = structuredClone(row);
      });
    }
    return tx.draft[key];
  },
  set(_, key, value) {
    const tx = context.getStore();
    tx.partial.delete(key);
    tx.draft[key] = value;
    return true;
  },
});

// Targeted writes only append or replace a row, so indices of untouched rows
// stay stable. Never hand out a mutable reference to the committed snapshot.
function writableList(key) {
  const tx = context.getStore();
  if (!tx) throw new Error("写入必须在事务内执行");
  if (tx.draft[key] === committed[key]) {
    tx.draft[key] = committed[key].slice();
    tx.partial.add(key);
  }
  return tx.draft[key];
}

function append(key, item) {
  writableList(key).push(item);
}

function editOne(key, id) {
  const list = writableList(key);
  const i = list.findIndex(item => item.id === id);
  if (i < 0) return null;
  if (list[i] === committed[key][i]) list[i] = structuredClone(list[i]);
  return list[i];
}

function rows(state, name) {
  if (!state) return new Map();
  if (name === "settings") return new Map(settings.map(key => [key, state[key]]));
  const result = new Map();
  for (const record of state[name]) {
    const key = name === "projectMembers" ? record.projectId + ":" + record.userId : record.id;
    if (!key || result.has(key)) throw new Error("缺失或重复的记录 ID · " + name);
    result.set(key, record);
  }
  return result;
}

async function save(before, after) {
  const changes = [];
  for (const [name, table] of Object.entries({ ...tables, settings: "settings" })) {
    if (before && name !== "settings" && before[name] === after[name]) continue;
    const previous = rows(before, name);
    const changed = [];
    for (const [id, data] of rows(after, name)) {
      if (!isDeepStrictEqual(previous.get(id), data)) changed.push({ id, data });
      previous.delete(id);
    }
    if (previous.size || changed.length) changes.push({ table, removed: [...previous.keys()], changed });
  }
  if (!changes.length) return;
  await client.query("BEGIN");
  try {
    for (const { table, removed, changed } of changes) {
      if (removed.length) await client.query(`DELETE FROM ${table} WHERE id = ANY($1::text[])`, [removed]);
      if (changed.length) {
        await client.query(`INSERT INTO ${table} (id, data)
          SELECT item->>'id', item->'data' FROM jsonb_array_elements($1::jsonb) item
          ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data`, [JSON.stringify(changed)]);
      }
    }
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  }
}

async function initialize(defaults, migrate) {
  client.on("error", err => {
    console.error("数据库连接中断，停止服务以避免读取旧数据", err.code);
    process.exit(1);
  });
  await client.connect();
  // Session lease protects the single-process compatibility cache.
  const lock = await client.query("SELECT pg_try_advisory_lock(7102026) AS acquired");
  if (!lock.rows[0].acquired) throw new Error("该数据库已有工作台实例，请勿重复启动");
  for (const table of [...Object.values(tables), "settings"]) {
    await client.query(`CREATE TABLE IF NOT EXISTS ${table} (
      id text PRIMARY KEY, data jsonb NOT NULL, seq bigint GENERATED ALWAYS AS IDENTITY
    )`);
  }
  await client.query(fs.readFileSync(path.join(__dirname, "schema.sql"), "utf8"));
  const saved = await client.query("SELECT id, data FROM settings");
  const state = defaults();
  if (!saved.rows.length) {
    const legacy = path.join(dataDir, "db.json");
    if (fs.existsSync(legacy)) {
      const old = JSON.parse(fs.readFileSync(legacy, "utf8"));
      if (!Array.isArray(old.users) || !Array.isArray(old.tasks)) throw new Error("旧数据格式不正确");
      Object.assign(state, old);
    }
    migrate(state);
    await save(null, state);
  } else {
    for (const { id, data } of saved.rows) state[id] = data;
    for (const [key, table] of Object.entries(tables)) {
      const result = await client.query(`SELECT data FROM ${table} ORDER BY seq`);
      state[key] = result.rows.map(row => row.data);
    }
  }
  committed = state;
}

// Serialize mutations, including scheduled actions. Side effects run only after COMMIT.
function write(action) {
  const run = pending.then(async () => {
    const transaction = { draft: { ...committed }, partial: new Set(), effects: [], rollback: [] };
    try {
      const result = await context.run(transaction, action);
      await save(committed, transaction.draft);
      committed = transaction.draft;
      for (const effect of transaction.effects) {
        Promise.resolve().then(effect).catch(err => console.error("后台操作失败", err.code));
      }
      return result;
    } catch (err) {
      for (const undo of transaction.rollback) await undo();
      throw err;
    }
  });
  pending = run.catch(() => {});
  return run;
}

function afterCommit(effect) { context.getStore().effects.push(effect); }
function onRollback(effect) { context.getStore().rollback.push(effect); }
module.exports = { db, config, dataDir, initialize, write, editOne, append, afterCommit, onRollback, close: () => client.end() };
