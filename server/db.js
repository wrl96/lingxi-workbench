"use strict";
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const storage = require("./storage");
const { db, dataDir: DATA_DIR } = storage;
const scrypt = require("node:util").promisify(crypto.scrypt);

/* ---------- 初始化 ---------- */
function defaultData() {
  const t = Date.now();
  return {
    users: [],
    projects: [],
    projectMembers: [],
    columns: [
      { id: "col_todo", name: "待办", color: "#9aa0b0", order: 0 },
      { id: "col_doing", name: "进行中", color: "#4f6bff", order: 1 },
      { id: "col_done", name: "已完成", color: "#16a34a", order: 2 },
    ],
    tasks: [],
    timeLogs: [],
    goals: [],
    notes: [],
    clients: [],
    ideas: [],
    canvas: [],
    milestones: [],
    events: [],
    comments: [],
    files: [],
    retros: [],
    notifications: [],
    agentRules: [],
    agentLogs: [],
    agentConfig: null,
    mailConfig: null,
    meta: { createdAt: t },
  };
}

function migrate(state) {
  const admin = state.users.find(u => u.role === "owner")?.id;
  const projects = new Map(state.projects.map(p => [p.id, p]));
  for (const task of state.tasks) {
    const project = projects.get(task.projectId);
    task.dispatcherId ||= task.userId || project?.ownerId || task.assigneeId || admin;
    task.assigneeId ||= task.dispatcherId;
    task.collaboratorIds ||= [];
    task.ccIds ||= [];
    task.history ||= [];
    if (project && task.colId !== "col_done") task.colId = "col_doing";
  }
  for (const key of ["clients", "ideas", "canvas", "milestones", "events", "retros", "files"]) {
    for (const item of state[key]) {
      if (!item.projectId) item.userId ||= item.uploadedBy || admin;
    }
  }
  state.meta.schemaVersion = 1;
}

const initialize = () => storage.initialize(defaultData, migrate);
const uid = (prefix = "") => prefix + crypto.randomUUID();
const now = () => Date.now();
const dayStr = () => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

/* ---------- 密码 & 令牌 ---------- */
async function hashPassword(password, salt) {
  const key = await scrypt(password, salt, 64);
  return "scrypt:" + key.toString("hex");
}

function equal(a, b) {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

async function verifyPassword(user, password) {
  const legacy = !user.passwordHash.startsWith("scrypt:");
  const hash = legacy ? crypto.createHash("sha256").update(user.salt + password).digest("hex")
    : await hashPassword(password, user.salt);
  if (!equal(user.passwordHash, hash)) return false;
  if (legacy) user.passwordHash = await hashPassword(password, user.salt);
  return true;
}
function makeSalt() { return crypto.randomBytes(16).toString("hex"); }

function getSecret() {
  const keyFile = path.join(DATA_DIR, "secret.key");
  if (fs.existsSync(keyFile)) {
    const key = fs.readFileSync(keyFile, "utf8").trim();
    if (key.length < 32) throw new Error("签名密钥无效");
    return key;
  }
  fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  const key = crypto.randomBytes(32).toString("hex");
  fs.writeFileSync(keyFile, key, { flag: "wx", mode: 0o600 });
  return key;
}
let secret;
function signingKey() { return secret ||= getSecret(); }

const enc = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
function signToken(payload, ttlMs = 1000 * 60 * 60 * 24 * 30) {
  const p = Object.assign({ jti: uid(), iat: now(), exp: now() + ttlMs }, payload);
  const h = enc({ alg: "HS256", typ: "JWT" });
  const body = enc(p);
  const sig = crypto.createHmac("sha256", signingKey()).update(h + "." + body).digest("base64url");
  return `${h}.${body}.${sig}`;
}
function verifyToken(token) {
  try {
    const parts = String(token).split(".");
    if (parts.length !== 3) return null;
    const [h, body, sig] = parts;
    const expect = crypto.createHmac("sha256", signingKey()).update(h + "." + body).digest("base64url");
    if (!equal(sig, expect)) return null;
    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    if (!Number.isFinite(payload.exp) || payload.exp < now()) return null;
    return payload;
  } catch (e) { return null; }
}

/* ---------- 权限辅助 ---------- */
function findUser(id) { return db.users.find((u) => u.id === id); }
function findUserByName(name) { return db.users.find((u) => u.username === String(name).toLowerCase()); }

const projectMember = (userId, projectId) => db.projectMembers.find(m => m.projectId === projectId && m.userId === userId);
// Older projects stored an exclusive copy as a viewer. An owner or editor
// can also receive a copy without losing their original role.
const isProjectCopy = m => m?.role === "viewer" || m?.isCc === true;
const projectMemberRole = (userId, projectId) => projectMember(userId, projectId)?.role ?? null;
const projectStatus = id => db.projects.find(p => p.id === id)?.status || "active";
const projectOpen = id => !id || projectStatus(id) === "active";
// Only explicit read requests use the wider scope. Mutations and Agent jobs
// always receive the original account and its normal project memberships.
function reader(user) {
  return user.role === "owner" ? { ...user, globalRead: true } : user;
}
function canReadProject(user, projectId) {
  return Boolean(projectId && (user.globalRead || projectMemberRole(user.id, projectId)));
}
function canWriteProject(user, projectId) {
  const member = projectMember(user.id, projectId);
  return Boolean(member && projectOpen(projectId) && (["owner", "editor"].includes(member.role) || isProjectCopy(member)));
}
function isProjectAdmin(user, projectId) {
  const member = projectMember(user.id, projectId);
  return member?.role === "owner" || isProjectCopy(member);
}
function canEditItem(user, item) {
  return item.projectId ? canWriteProject(user, item.projectId) : item.userId === user.id;
}
function canReadItem(user, item) {
  return user.globalRead || (item.projectId ? canReadProject(user, item.projectId) : item.userId === user.id);
}
function visibleProjectIds(user) {
  if (user.globalRead) return db.projects.map(p => p.id);
  return db.projectMembers.filter(m => m.userId === user.id).map(m => m.projectId);
}
function canReadTask(user, task) {
  if (!task) return false;
  if (user.globalRead) return true;
  if (!task.projectId) return task.dispatcherId === user.id;
  return canReadProject(user, task.projectId) || task.ccIds.includes(user.id);
}
function visibleTasks(user) {
  if (user.globalRead) return db.tasks;
  const projects = new Set(visibleProjectIds(user));
  return db.tasks.filter(t => t.projectId ? projects.has(t.projectId) || t.ccIds.includes(user.id) : t.dispatcherId === user.id);
}
function visibleItems(user, collection) {
  if (user.globalRead) return db[collection];
  if (collection === "comments") {
    const ids = new Set(visibleTasks(user).map(t => t.id));
    return db.comments.filter(c => ids.has(c.taskId));
  }
  const projects = new Set(visibleProjectIds(user));
  if (collection === "events") {
    return db.events.filter(e => e.projectId ? projects.has(e.projectId) :
      e.userId === user.id || e.participantIds?.includes(user.id));
  }
  return db[collection].filter(item => item.projectId ? projects.has(item.projectId) : item.userId === user.id);
}

module.exports = {
  ...storage, initialize, reader, uid, now, dayStr, hashPassword, verifyPassword, makeSalt, signToken, verifyToken,
  findUser, findUserByName, projectMember, projectMemberRole, projectStatus, projectOpen, isProjectCopy, canReadProject, canWriteProject, isProjectAdmin,
  canReadItem, canEditItem, canReadTask, visibleProjectIds, visibleTasks, visibleItems,
};
