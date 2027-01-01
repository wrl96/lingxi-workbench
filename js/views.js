/* ============================================================
   灵犀工作台 · 视图层：8 个核心视图 + 笔记详情
   ============================================================ */
"use strict";

/* ---------- 全局计时器 ---------- */
const Timer = (() => {
  const KEY = "lingxi-timer";
  let taskId = null, running = false, startTs = 0, accMs = 0, tickId = null, el = null;

  function persist() {
    try { localStorage.setItem(KEY, JSON.stringify({ taskId, running, startTs, accMs })); } catch (e) {}
  }
  function restore() {
    try {
      const d = JSON.parse(localStorage.getItem(KEY));
      if (d) { taskId = d.taskId; running = d.running; startTs = d.startTs; accMs = d.accMs; }
    } catch (e) {}
  }
  restore();

  function elapsed() { return accMs + (running ? Date.now() - startTs : 0); }
  function fmt() {
    const s = Math.floor(elapsed() / 1000);
    return `${String(Math.floor(s / 3600)).padStart(2, "0")}:${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
  }
  function tick() {
    if (el) el.textContent = fmt();
  }
  function start(id) {
    if (id !== undefined) taskId = id;
    if (running) return;
    running = true; startTs = Date.now();
    tickId = setInterval(tick, 500);
    persist();
  }
  function pause() {
    if (!running) return;
    accMs += Date.now() - startTs; running = false;
    clearInterval(tickId); tickId = null;
    persist();
  }
  function stop() {
    const total = elapsed();
    if (total >= 1000) {
      const minutes = Math.max(1, Math.round(total / 60000));
      // 异步落库，不阻塞
      App.DB.createTimeLog({ taskId: taskId || null, minutes, date: App.todayStr(), note: "专注计时" }).catch(() => {});
    }
    accMs = 0; running = false; taskId = null; startTs = 0;
    clearInterval(tickId); tickId = null;
    persist();
    return total;
  }
  function bindEl(displayEl) { el = displayEl; tick(); }
  return { start, pause, stop, fmt, get running() { return running; }, get taskId() { return taskId; }, bindEl };
})();

/* ---------- 公共渲染辅助 ---------- */
const v = {
  pri(level) {
    const p = App.PRIORITY[level] || App.PRIORITY.mid;
    return `<span class="pri ${p.cls}">${p.label}</span>`;
  },
  due(s, active) {
    if (!s) return "";
    const d = active ? App.daysUntil(s) : null;
    let cls = "";
    if (d !== null && d < 0) cls = "overdue";
    return `<span class="k-due ${cls}">${App.ICONS.calendar}<span>${App.fmtDate(s)}${d !== null && d < 0 ? " · 已逾期" : ""}</span></span>`;
  },
  proj(p) {
    if (!p) return "";
    return `<span class="k-proj"><span class="proj-dot" style="background:${p.color}"></span><span>${App.escapeHtml(p.name)}</span></span>`;
  },
  empty(icon, title, desc, btnHtml = "") {
    return `<div class="empty pop-in">${App.ICONS[icon] || App.ICONS.inbox}<div class="empty-title">${App.escapeHtml(title)}</div><div class="empty-desc">${App.escapeHtml(desc)}</div>${btnHtml}</div>`;
  },
  avatar(name) {
    return `<span class="avatar">${App.escapeHtml((name || "我").slice(0, 1))}</span>`;
  },
};
window.App.v = v;

/* 任务勾选切换（跨视图复用） */
async function toggleTaskDone(taskId) {
  const S = App.DB.state;
  const t = S.tasks.find((x) => x.id === taskId);
  if (!t) return;
  if (t.projectId) return openTaskModal(t);
  let colId;
  if (t.colId === "col_done") {
    colId = (S.columns[1] || S.columns[0]).id;
  } else {
    colId = "col_done";
  }
  try {
    await App.DB.updateTask(t.id, { colId }, t.revision ?? 0);
    App.UI.toast(colId === "col_done" ? "任务已完成" : "已恢复为进行中");
  } catch (e) { App.UI.toast(e.message, "error"); }
  App.render();
}

/* ============================================================
   视图：我的工作台
   ============================================================ */
const dashboardView = {
  render() {
    const S = App.DB.state;
    const today = App.todayStr();
    const todayTasks = S.tasks.filter((t) => t.dueDate === today && App.isActiveTask(t));
    const doingTasks = S.tasks.filter(App.isActiveTask).sort(WorkflowUI.byDeadline);
    const overdue = S.tasks.filter((t) => t.dueDate && t.dueDate < today && App.isActiveTask(t));
    const doneCnt = S.tasks.filter((t) => t.colId === "col_done").length;
    const week = App.Stats.weekTime();
    const weekMin = week.reduce((s, x) => s + x.minutes, 0);
    const todayMin = App.Stats.timeOn(today);
    const goals = S.goals.map((g) => ({ g, p: App.Stats.goalProgress(g) })).sort((a, b) => b.p - a.p).slice(0, 3);
    const userName = (S.user && S.user.displayName) || "朋友";
    const hour = new Date().getHours();
    const greet = hour < 6 ? "夜深了" : hour < 12 ? "早上好" : hour < 14 ? "中午好" : hour < 18 ? "下午好" : "晚上好";

    const todayList = todayTasks.length
      ? todayTasks.map((t) => taskRowHtml(t, true)).join("")
      : `<div class="muted small" style="padding:14px 4px">今天没有到期的任务，享受从容的一天 ☕</div>`;

    const doingList = doingTasks.length
      ? doingTasks.slice(0, 6).map((t) => taskRowHtml(t)).join("")
      : `<div class="muted small" style="padding:14px 4px">没有进行中的任务，开始第一件事吧</div>`;

    const goalHtml = goals.length ? goals.map(({ g, p }) => `
      <div class="list-item" data-goal="${g.id}">
        <span class="goal-icon" style="background:var(--accent-soft);color:${g.color}">${App.ICONS.target}</span>
        <div class="flex-1" style="min-width:0">
          <div class="li-title ellipsis">${App.escapeHtml(g.title)}</div>
          <div class="flex gap-8 mt-4">
            <div class="progress flex-1" style="min-width:70px"><i style="width:${p}%"></i></div>
            <span class="small muted mono">${p}%</span>
          </div>
        </div>
      </div>`).join("")
      : `<div class="muted small" style="padding:14px 4px">还没有目标，去设立一个吧</div>`;

    const notes = S.notes.slice().sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || b.updatedAt - a.updatedAt).slice(0, 3);

    return `
    <div class="view">
      <div class="page-head">
        <div>
          <div class="page-title">${greet}，${App.escapeHtml(userName)} 👋</div>
          <div class="page-desc">${App.fmtDate(today)} · 把今天最重要的事，做成今天完成的事</div>
        </div>
        <div class="page-actions">
          <button class="btn" data-act="new-log">${App.ICONS.clock}记录时间</button>
          <button class="btn" data-act="new-note">${App.ICONS.note}记笔记</button>
        </div>
      </div>

      <div class="grid grid-4 mb-16">
        <div class="card card-hover stat-card" style="--glow:var(--primary-soft)">
          <div class="stat-icon" style="background:var(--primary-soft);color:var(--primary)">${App.ICONS.task}</div>
          <div class="stat-num">${todayTasks.length}</div>
          <div class="stat-label">今日待办</div>
          ${overdue.length ? `<div class="stat-trend trend-down">${overdue.length} 项已逾期</div>` : `<div class="stat-trend trend-up">没有逾期 · 很好</div>`}
        </div>
        <div class="card card-hover stat-card" style="--glow:var(--success-soft)">
          <div class="stat-icon" style="background:var(--success-soft);color:var(--success)">${App.ICONS.check}</div>
          <div class="stat-num">${doneCnt}</div>
          <div class="stat-label">累计完成</div>
          <div class="stat-trend trend-up">${S.tasks.length ? Math.round(doneCnt / S.tasks.length * 100) : 0}% 完成率</div>
        </div>
        <div class="card card-hover stat-card" style="--glow:var(--warning-soft)">
          <div class="stat-icon" style="background:var(--warning-soft);color:var(--warning)">${App.ICONS.timer}</div>
          <div class="stat-num">${App.fmtDurShort(weekMin)}</div>
          <div class="stat-label">本周专注</div>
          <div class="stat-trend trend-up">今日 ${App.fmtDurShort(todayMin)}</div>
        </div>
        <div class="card card-hover stat-card" style="--glow:var(--accent-soft)">
          <div class="stat-icon" style="background:var(--accent-soft);color:var(--accent)">${App.ICONS.award}</div>
          <div class="stat-num">${goals.length}</div>
          <div class="stat-label">进行中目标</div>
          <div class="stat-trend">${goals.length ? "平均 " + Math.round(goals.reduce((s, x) => s + x.p, 0) / goals.length) + "% 进度" : "去设立目标"}</div>
        </div>
      </div>

      <div class="grid" style="grid-template-columns:1.6fr 1fr;gap:16px">
        <div>
          <div class="section">
            <div class="section-head">
              <span class="section-title">今日任务</span>
              <span class="section-sub">今天到期 · ${todayTasks.length} 项</span>
              <span class="section-more" data-act="go-tasks">查看全部 →</span>
            </div>
            <div class="card card-pad">
              <div class="list">${todayList}</div>
            </div>
          </div>
          <div class="section">
            <div class="section-head">
              <span class="section-title">进行中</span>
              <span class="section-sub">未完成任务</span>
              <span class="section-more" data-act="go-tasks">全部任务 →</span>
            </div>
            <div class="card card-pad">
              <div class="list">${doingList}</div>
            </div>
          </div>
        </div>
        <div>
          <div class="section">
            <div class="section-head">
              <span class="section-title">本周专注</span>
              <span class="section-sub">最近 7 天</span>
              <span class="section-more" data-act="go-timetrack">详情 →</span>
            </div>
            <div class="card card-pad">
              ${weekBarsHtml(week, "slim")}
              <div class="flex mt-12" style="justify-content:space-between">
                <span class="small muted">本周累计 <b class="mono">${App.fmtDur(weekMin)}</b></span>
                <button class="btn btn-sm" data-act="go-timetrack">${App.ICONS.play}开始专注</button>
              </div>
            </div>
          </div>
          <div class="section">
            <div class="section-head">
              <span class="section-title">目标进度</span>
              <span class="section-more" data-act="go-goals">全部 →</span>
            </div>
            <div class="card card-pad">
              <div class="list">${goalHtml}</div>
            </div>
          </div>
          <div class="section">
            <div class="section-head">
              <span class="section-title">最近笔记</span>
              <span class="section-more" data-act="go-notes">知识库 →</span>
            </div>
            <div class="card card-pad">
              ${notes.length ? notes.map((n) => `
                <div class="list-item" data-note="${n.id}">
                  <span class="proj-dot" style="background:${n.pinned ? "var(--warning)" : "var(--primary)"}"></span>
                  <div class="flex-1" style="min-width:0">
                    <div class="li-title ellipsis">${App.escapeHtml(n.title)}</div>
                    <div class="li-sub">${App.escapeHtml(n.category)} · 更新于 ${App.fmtDate(App.dateStr(new Date(n.updatedAt || n.createdAt)))}</div>
                  </div>
                </div>`).join("") : `<div class="muted small" style="padding:10px 4px">知识库空空如也</div>`}
            </div>
          </div>
        </div>
      </div>
    </div>`;
  },

  bind(el) {
    el.querySelectorAll("[data-task]").forEach((row) => {
      row.addEventListener("click", (e) => {
        if (e.target.closest("[data-check]")) { toggleTaskDone(row.dataset.task); return; }
        const t = App.DB.state.tasks.find((x) => x.id === row.dataset.task);
        if (t) openTaskModal(t);
      });
    });
    el.querySelectorAll("[data-goal]").forEach((row) => row.addEventListener("click", () => App.Router.go("goals")));
    el.querySelectorAll("[data-note]").forEach((row) => row.addEventListener("click", () => App.Router.go("note", row.dataset.note)));
    el.querySelectorAll("[data-act]").forEach((b) => b.addEventListener("click", () => {
      const a = b.dataset.act;
      if (a === "new-note") openNoteModal(null);
      else if (a === "new-log") openLogModal();
      else if (a === "go-tasks") App.Router.go("tasks");
      else if (a === "go-timetrack") App.Router.go("timetrack");
      else if (a === "go-goals") App.Router.go("goals");
      else if (a === "go-notes") App.Router.go("notes");
    }));
  },
};

/* 任务行（dashboard / tasks 复用） */
function taskRowHtml(t, showDue = false) {
  const S = App.DB.state;
  const p = S.projects.find((x) => x.id === t.projectId);
  const done = t.colId === "col_done";
  const mins = App.Stats.taskTime(t);
  return `
    <div class="list-item" role="button" tabindex="0" data-task="${t.id}">
      ${t.projectId || t.dispatcherId !== S.user.id ? `<span class="tag ${done ? "tag-teal" : t.colId === "col_review" ? "tag-accent" : "tag-gray"}">${WorkflowUI.status(t)}</span>` : `<span class="check ${done ? "on" : ""}" data-check>${App.ICONS.check}</span>`}
      <div class="flex-1" style="min-width:0">
        <div class="li-title ellipsis" style="${done ? "text-decoration:line-through;color:var(--text-3)" : ""}">${App.escapeHtml(t.title)}</div>
        <div class="li-sub flex gap-8 flex-wrap" style="margin-top:2px">
          ${p ? `<span class="flex gap-4"><span class="proj-dot" style="background:${p.color}"></span>${App.escapeHtml(p.name)}</span>` : ""}
          ${t.projectId ? `<span>责任人 ${WorkflowUI.names([t.assigneeId])}</span><span>派发人 ${WorkflowUI.names([t.dispatcherId])}</span>${t.progress ? `<span class="ellipsis">${App.escapeHtml(t.progress.slice(0, 55))}</span>` : ""}` : ""}
          ${t.projectId && !done ? `<span>${WorkflowUI.timeLabel(t)}</span>` : ""}
          ${t.tags && t.tags.length ? t.tags.map((g) => `<span class="tag tag-gray">#${App.escapeHtml(g)}</span>`).join("") : ""}
        </div>
      </div>
      ${showDue ? v.due(t.dueDate, App.isActiveTask(t)) : ""}
      ${mins ? `<span class="small muted mono">${App.fmtDurShort(mins)}</span>` : ""}
      ${v.pri(t.priority)}
    </div>`;
}

/* 周条形图（timetrack / dashboard 复用） */
function weekBarsHtml(week, mode = "") {
  const max = Math.max(...week.map((x) => x.minutes), 1);
  return `<div class="bars">
    ${week.map((x) => {
      const h = Math.round((x.minutes / max) * 100);
      return `<div class="bar-col">
        <span class="bar-val">${x.minutes ? Math.round(x.minutes / 60 * 10) / 10 : ""}</span>
        <div class="bar ${x.minutes ? "" : "empty-bar"}" style="height:${Math.max(h, x.minutes ? 8 : 3)}%"></div>
        <span class="bar-label">${x.label}</span>
      </div>`;
    }).join("")}
  </div>`;
}

/* ============================================================
   视图：项目
   ============================================================ */
function byPerson(items, field) {
  const directory = new Map(App.DB.state.allUsers.map(u => [u.id, u.displayName]));
  const groups = new Map();
  for (const item of items) {
    const id = item[field];
    if (!groups.has(id)) groups.set(id, { name: directory.get(id) || "未分配", items: [] });
    groups.get(id).items.push(item);
  }
  return Array.from(groups.values()).sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
}
function groupedList(groups, unit, render) {
  return groups.map(group => `
    <details class="owner-group" open>
      <summary>${App.ICONS.chevronDown}<strong>${App.escapeHtml(group.name)}</strong><span>${group.items.length} ${unit}</span></summary>
      ${render(group.items)}
    </details>`).join("");
}
function bindGrouping(el, key) {
  el.querySelector("[data-group-owner]").addEventListener("click", event => {
    localStorage.setItem(key, event.currentTarget.getAttribute("aria-pressed") === "true" ? "none" : "owner");
    App.render();
    document.querySelector("[data-group-owner]")?.focus();
  });
}
const projectsView = {
  status: "all",
  get groupingKey() { return "lingxi:group-projects:" + App.DB.state.user.id; },
  render() {
    const S = App.DB.state;
    const grouped = localStorage.getItem(this.groupingKey) === "owner";
    const filters = { all: "全部", ...ProjectUI.statuses };
    const counts = { all: S.projects.length };
    for (const p of S.projects) counts[p.status] = (counts[p.status] || 0) + 1;
    const tabs = Object.entries(filters).map(([key, label]) =>
      `<button class="filter-chip ${this.status === key ? "active" : ""}" aria-pressed="${this.status === key}" data-project-status="${key}">${label} ${counts[key] || 0}</button>`).join("");
    const cards = (list) => list.map((p) => {
      const canDel = p.permissions.remove;
      const tasks = S.tasks.filter((t) => t.projectId === p.id);
      const done = tasks.filter((t) => t.colId === "col_done").length;
      const prog = tasks.length ? Math.round(done * 100 / tasks.length) : 0;
      const mins = tasks.reduce((s, t) => s + App.Stats.taskTime(t), 0);
      return `
      <div class="card card-hover project-card" data-proj="${p.id}">
        <div class="flex">
          <span class="proj-dot" style="width:14px;height:14px;border-radius:5px;background:${p.color}"></span>
          <div class="flex-1" style="min-width:0">
            <a class="li-title project-link" href="#/tasks/proj:${p.id}">${App.escapeHtml(p.name)}</a>
          </div>
          <div class="row-actions">
            ${p.permissions.edit ? `<button class="row-btn" data-edit aria-label="编辑项目">${App.ICONS.edit}</button>` : ""}
            ${canDel ? `<button class="row-btn danger" aria-label="删除项目" data-del>${App.ICONS.trash}</button>` : ""}
          </div>
        </div>
        <div class="project-info">
          <span>负责人 ${WorkflowUI.names([p.ownerId])}</span>
          ${p.endDate ? `<span>${App.escapeHtml(p.endDate)} 截止</span>` : ""}
        </div>
        ${p.desc ? `<div class="small muted project-intro">${App.escapeHtml(p.desc)}</div>` : ""}
        <div>
          <div class="flex gap-12" style="justify-content:space-between">
            <span class="small muted">${tasks.length} 个任务 · ${done} 已完成</span>
            <span class="small mono" style="font-weight:700">${prog}%</span>
          </div>
          <div class="progress mt-8"><i style="width:${prog}%"></i></div>
        </div>
        <div class="flex">
          ${ProjectUI.badge(p)}
          ${mins ? `<span class="small muted">${App.fmtDurShort(mins)}</span>` : ""}
          <span class="right small muted">${p.acceptance ? App.dateStr(new Date(p.acceptance.createdAt)) + " 存档" : App.fmtDate(App.dateStr(new Date(p.createdAt))) + "创建"}</span>
        </div>
      </div>`;
    }).join("");

    const grid = list => `<div class="project-grid">${cards(list)}</div>`;
    const ordered = this.status === "all"
      ? S.projects.slice().sort((a, b) => (a.status === "archived") - (b.status === "archived"))
      : S.projects.filter(p => p.status === this.status);
    const list = grouped ? groupedList(byPerson(ordered, "ownerId"), "个项目", grid) : grid(ordered);
    return `
    <div class="view project-index">
      <div class="page-head">
        <div>
          <div class="page-title">项目</div>
        </div>
        <div class="page-actions">
          <button class="btn" data-group-owner aria-pressed="${grouped}">${App.ICONS.users}按负责人分组</button>
          <button class="btn btn-primary" data-act="new">${App.ICONS.plus}新建项目</button>
        </div>
      </div>
      ${S.projects.length ? `<div class="filter-bar">${tabs}</div>` : ""}
      ${ordered.length ? list : S.projects.length ? v.empty("project", `暂无${filters[this.status]}的项目`, "") : v.empty("project", "还没有项目", "创建项目后可以添加任务。")}
    </div>`;
  },

  bind(el) {
    el.querySelectorAll("[data-project-status]").forEach(button => button.addEventListener("click", () => {
      this.status = button.dataset.projectStatus;
      App.render();
      document.querySelector(`[data-project-status="${this.status}"]`)?.focus();
    }));
    bindGrouping(el, this.groupingKey);
    el.querySelectorAll("[data-act=new]").forEach((b) => b.addEventListener("click", () => openProjectModal(null)));
    el.querySelectorAll("[data-proj]").forEach((card) => {
      const p = App.DB.state.projects.find((x) => x.id === card.dataset.proj);
      card.querySelector("[data-edit]")?.addEventListener("click", (e) => { e.stopPropagation(); openProjectModal(p); });
      const delBtn = card.querySelector("[data-del]");
      if (delBtn) delBtn.addEventListener("click", async (e) => {
        e.stopPropagation();
        const ok = await App.UI.confirm({ title: "删除项目", text: `确定删除「${p.name}」吗？项目下的任务、评论、文件将全部删除。`, okText: "删除", danger: true });
        if (!ok) return;
        try {
          await App.DB.deleteProject(p.id, p.revision ?? 0);
          App.UI.toast("项目已删除"); App.render();
        } catch (err) {
          App.UI.toast(err.message || "删除失败", "error");
        }
      });
    });
  },
};

/* ============================================================
   视图：任务
   ============================================================ */
const tasksView = {
  get groupingKey() { return "lingxi:group-tasks:" + App.DB.state.user.id; },
  filter: { col: "all", proj: "all", pri: "all" },
  mode: "list",
  selected: new Set(),

  render(param) {
    const S = App.DB.state;
    if (param && param.startsWith("proj:") && this.projectRoute !== param) {
      this.filter.proj = param.slice(5);
      this.filter.col = "all";
      this.filter.pri = "all";
    }
    if (!param && this.projectRoute) this.filter.proj = "all";
    this.projectRoute = param;
    const f = this.filter;
    const project = S.projects.find(p => p.id === f.proj);
    let tasks = S.tasks.slice().sort(WorkflowUI.byDeadline);
    if (f.col === "mine") tasks = tasks.filter(t => t.permissions.review);
    else if (f.col !== "all") tasks = tasks.filter(t => t.colId === f.col);
    if (f.proj !== "all") tasks = tasks.filter((t) => (t.projectId || "none") === f.proj);
    if (f.pri !== "all") tasks = tasks.filter((t) => t.priority === f.pri);

    const visible = new Set(tasks.filter(t => t.permissions.edit).map(t => t.id));
    for (const id of this.selected) if (!visible.has(id)) this.selected.delete(id);
    const projChips = `<option value="all">全部项目</option><option value="none" ${f.proj === "none" ? "selected" : ""}>无项目</option>` +
      S.projects.map((p) => `<option value="${p.id}" ${f.proj === p.id ? "selected" : ""}>${App.escapeHtml(p.name)}</option>`).join("");

    const priName = { high: "高", mid: "中", low: "低" };
    const userSel = task => !task.permissions.assign ? `<option>${WorkflowUI.names([task.assigneeId])}</option>` :
      WorkflowUI.assigneeOptions([task]).map(o => `<option value="${escapeHtml(o.value)}" ${o.value === task.assigneeId ? "selected" : ""}>${escapeHtml(o.label)}</option>`).join("");
    const msName = (id) => { const ms = S.milestones.find((x) => x.id === id); return ms ? ms.title : ""; };

    const tableRows = items => items.map((t) => `
      <tr data-task="${t.id}">
        <td style="width:34px"><input type="checkbox" aria-label="选择 ${escapeHtml(t.title)}" data-batch="${t.id}" ${t.permissions.edit ? "" : "disabled"} ${this.selected.has(t.id) ? "checked" : ""} style="width:16px;height:16px;accent-color:var(--primary)"></td>
        <td class="ellipsis" style="max-width:230px;cursor:pointer;font-weight:500" data-open>
          ${escapeHtml(t.title)}
          ${(t.dependencies || []).length ? `<span class="tag tag-accent" title="有 ${t.dependencies.length} 个前置任务">${App.ICONS.link}${t.dependencies.length}</span>` : ""}
          ${t.projectId && t.colId !== "col_done" ? `<div class="li-sub">${WorkflowUI.timeLabel(t)}</div>` : ""}
        </td>
        <td><select data-f="priority" ${t.permissions.edit ? "" : "disabled"} data-id="${t.id}" class="select" style="padding:4px 24px 4px 8px;font-size:12px">${["high", "mid", "low"].map((p) => `<option value="${p}" ${t.priority === p ? "selected" : ""}>${priName[p]}</option>`).join("")}</select></td>
        <td>${t.projectId || t.dispatcherId !== S.user.id ? WorkflowUI.status(t) : App.UI.selectHtml("status", S.columns.map(c => ({ value: c.id, label: c.name })), t.colId).replace("<select", `<select data-f="colId" data-id="${t.id}"`)}</td>
        <td><select data-f="assigneeId" ${t.permissions.assign ? "" : "disabled"} data-id="${t.id}" class="select" style="padding:4px 24px 4px 8px;font-size:12px;max-width:110px">${userSel(t)}</select></td>
        <td><input type="date" data-f="dueDate" ${t.permissions.edit ? "" : "disabled"} data-id="${t.id}" value="${escapeHtml(t.dueDate || "")}" style="border:none;background:transparent;font-size:12px;color:var(--text);width:110px"></td>
        <td>${t.milestoneId ? `<span class="tag tag-teal">${escapeHtml(msName(t.milestoneId))}</span>` : `<span class="muted small">—</span>`}</td>
      </tr>`).join("");

    const batchBar = `
    <div class="batch-bar" data-batchbar ${this.selected.size ? "" : "hidden"}>
      <b style="color:var(--primary)">已选 <span data-batchcount>${this.selected.size}</span> 项</b>
      <span class="small muted">批量：</span>
      <select class="select" ${tasks.some(t => t.projectId) ? "hidden" : ""} data-batchact="colId" style="padding:5px 24px 5px 9px;font-size:12px"><option value="">状态…</option>${S.columns.map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join("")}</select>
      <select class="select" data-batchact="priority" style="padding:5px 24px 5px 9px;font-size:12px"><option value="">优先级…</option><option value="high">高</option><option value="mid">中</option><option value="low">低</option></select>
      <select class="select" data-batchact="assigneeId" aria-label="批量指定责任人" style="padding:5px 24px 5px 9px;font-size:12px"></select>
      <button class="btn btn-sm btn-danger" data-batchdel>${App.ICONS.trash}删除</button>
      <button class="btn btn-sm" data-batchclear>取消选择</button>
    </div>`;

    const grouped = localStorage.getItem(this.groupingKey) === "owner";
    const renderItems = items => this.mode === "table"
            ? `<div class="card" style="overflow-x:auto;padding:6px"><table class="table"><thead><tr><th></th><th>任务</th><th>优先级</th><th>状态</th><th>负责人</th><th>截止</th><th>里程碑</th></tr></thead><tbody>${tableRows(items)}</tbody></table></div>`
            : `<div class="card"><div class="list" style="padding:8px">${items.map(t => taskRowHtml(t, true)).join("")}</div></div>`;

    return `
    <div class="view">
      <div class="page-head${project ? " project-head" : ""}">
        <div>
          ${project ? WorkflowUI.projectHeader(project) : '<div class="page-title">任务</div>'}
          <div class="page-desc">共 ${tasks.length} 项 · 按截止日期排序</div>
        </div>
        <div class="page-actions">
          <button class="btn" data-group-owner aria-pressed="${grouped}">${App.ICONS.users}按负责人分组</button>
          <button class="btn" data-act="board">${App.ICONS.kanban}看板视图</button>
          ${!project || project.permissions.createTask ? `<button class="btn btn-primary" data-act="new">${App.ICONS.plus}新建任务</button>` : ""}
        </div>
      </div>
      ${project ? ProjectUI.progress(project) : ""}

      <div class="filter-bar">
        <button class="filter-chip ${this.mode === "list" ? "active" : ""}" data-mode="list">${App.ICONS.listIcon}列表</button>
        <button class="filter-chip ${this.mode === "table" ? "active" : ""}" data-mode="table">${App.ICONS.grid}${project && !project.permissions.createTask ? "表格" : "表格（批量）"}</button>
        <button class="filter-chip ${f.col === "all" ? "active" : ""}" data-col="all">全部</button>
        <button class="filter-chip ${f.col === "col_review" ? "active" : ""}" data-col="col_review">待验收</button>
        <button class="filter-chip ${f.col === "mine" ? "active" : ""}" data-col="mine">待我验收</button>
        <button class="filter-chip ${f.col === "col_done" ? "active" : ""}" data-col="col_done">已完成</button>
        <select class="select" data-proj>${projChips}</select>
        <select class="select" data-pri>
          <option value="all" ${f.pri === "all" ? "selected" : ""}>全部优先级</option>
          <option value="high" ${f.pri === "high" ? "selected" : ""}>高</option>
          <option value="mid" ${f.pri === "mid" ? "selected" : ""}>中</option>
          <option value="low" ${f.pri === "low" ? "selected" : ""}>低</option>
        </select>
      </div>

      ${this.mode === "table" ? batchBar : ""}
      ${tasks.length ? (grouped ? groupedList(byPerson(tasks, "assigneeId"), "项任务", renderItems) : renderItems(tasks))
        : v.empty("task", "没有符合条件的任务", project && !project.permissions.createTask ? "" : "换个筛选条件，或新建一个任务。")}
    </div>`;
  },

  bind(el) {
    const S = App.DB.state;
    const project = S.projects.find(p => p.id === this.filter.proj);
    if (project) ProjectUI.bind(el, project);
    bindGrouping(el, this.groupingKey);
    el.querySelector("[data-back]")?.addEventListener("click", () => {
      this.filter.proj = "all";
      App.Router.go("projects");
    });
    const updateBatchBar = () => {
      const bar = el.querySelector("[data-batchbar]");
      if (!bar) return;
      bar.hidden = this.selected.size === 0;
      const cnt = bar.querySelector("[data-batchcount]");
      if (cnt) cnt.textContent = this.selected.size;
      if (!this.selected.size) return;
      const selected = S.tasks.filter(task => this.selected.has(task.id));
      bar.querySelector("[data-batchdel]").disabled = selected.some(t => !t.permissions.remove);
      const people = WorkflowUI.assigneeOptions(selected);
      const select = bar.querySelector("[data-batchact=assigneeId]");
      select.disabled = !people.length;
      select.innerHTML = `<option value="">${people.length ? "责任人…" : "无共同可选成员"}</option>` +
        people.map(o => `<option value="${escapeHtml(o.value)}">${escapeHtml(o.label)}</option>`).join("");
    };
    updateBatchBar();
    el.querySelectorAll("[data-act]").forEach((b) => b.addEventListener("click", () => {
      const a = b.dataset.act;
      if (a === "new") openTaskModal(null, { defaults: { projectId: this.filter.proj === "all" ? null : this.filter.proj } });
      else if (a === "board") {
        kanbanView.project = ["all", "none"].includes(this.filter.proj) ? "" : this.filter.proj;
        kanbanView.role = "all";
        App.Router.go("kanban");
      }
    }));
    el.querySelectorAll("[data-mode]").forEach((c) => c.addEventListener("click", () => {
      this.mode = c.dataset.mode; this.selected.clear(); App.render();
    }));
    el.querySelectorAll("[data-col]").forEach((c) => c.addEventListener("click", () => {
      this.filter.col = c.dataset.col; App.render();
    }));
    el.querySelectorAll("[data-proj]").forEach((s) => s.addEventListener("change", () => {
      this.filter.proj = s.value;
      this.selected.clear();
      this.projectRoute = null;
      App.Router.go("tasks", s.value === "all" || s.value === "none" ? null : "proj:" + s.value);
      App.render();
    }));
    el.querySelectorAll("[data-pri]").forEach((s) => s.addEventListener("change", () => {
      this.filter.pri = s.value; App.render();
    }));
    el.querySelectorAll("[data-task]").forEach((row) => {
      if (row.tagName === "TR") {
        row.addEventListener("click", (e) => {
          if (e.target.closest("select,input,button")) return;
          const t = S.tasks.find((x) => x.id === row.dataset.task);
          if (t) openTaskModal(t);
        });
        return;
      }
      row.addEventListener("click", (e) => {
        if (e.target.closest("[data-check]")) { toggleTaskDone(row.dataset.task); return; }
        const t = S.tasks.find((x) => x.id === row.dataset.task);
        if (t) openTaskModal(t);
      });
    });

    /* 表格模式：单元格编辑 */
    el.querySelectorAll("[data-f]").forEach((c) => c.addEventListener("change", async () => {
      const id = c.dataset.id, f = c.dataset.f;
      const val = (f === "assigneeId" && !c.value) ? null : c.value;
      try {
        await App.DB.updateTask(id, { [f]: val });
        App.UI.toast("已更新");
      } catch (e) {
        if (e.stale) {
          try { await App.DB.bootstrap(); } catch { App.UI.toast("刷新失败，请重新加载页面", "error"); }
        }
        App.UI.toast(e.message, "error");
      }
      App.render();
    }));
    /* 批量选择与操作 */
    const runBatch = async (label, action) => {
      const items = S.tasks.filter(t => this.selected.has(t.id));
      el.querySelectorAll("[data-batch], [data-batchbar] button, [data-batchact]").forEach(control => control.disabled = true);
      const failures = [];
      for (const task of items) {
        try { await action(task.id, task.revision ?? 0); } catch (err) { failures.push(err); }
      }
      let message = `已${label} ${items.length - failures.length} 项`;
      if (failures.length) {
        message += `，${failures.length} 项需核对。${failures[0].message}`;
        try { await App.DB.bootstrap(); } catch { message += "，请刷新核对"; }
      }
      App.UI.toast(message, failures.length ? "error" : "success");
      this.selected.clear();
      App.render();
    };
    el.querySelectorAll("[data-batch]").forEach((c) => c.addEventListener("change", () => {
      if (c.checked) this.selected.add(c.dataset.batch); else this.selected.delete(c.dataset.batch);
      updateBatchBar();
    }));
    el.querySelectorAll("[data-batchact]").forEach((s) => s.addEventListener("change", async () => {
      const f = s.dataset.batchact;
      const val = s.value;
      if (!val) return;
      await runBatch("更新", (id, version) => App.DB.updateTask(id, { [f]: val }, version));
    }));
    const delBtn = el.querySelector("[data-batchdel]");
    if (delBtn) {
      delBtn.addEventListener("click", async () => {
        const n = this.selected.size;
        const ok = await App.UI.confirm({ title: "批量删除", text: `确定删除选中的 ${n} 个任务吗？关联评论、附件和时间记录将一并删除。`, okText: "删除", danger: true });
        if (!ok) return;
        await runBatch("删除", App.DB.deleteTask);
      });
    }
    const clearBtn = el.querySelector("[data-batchclear]");
    if (clearBtn) clearBtn.addEventListener("click", () => { this.selected.clear(); App.render(); });
  },
};

/* ============================================================
   视图：看板
   ============================================================ */
const kanbanView = {
  role: "all",
  project: "",
  render() {
    const S = App.DB.state;
    const id = S.user.id;
    const roles = { all: "与我相关", assignee: "我负责的", dispatcher: "我派发的", collaborator: "我协同的", cc: "抄送我的", review: "待我验收" };
    const projects = new Map(S.projects.map(p => [p.id, p]));
    if (!projects.has(this.project)) this.project = "";
    const tasks = S.tasks.filter(t => {
      if (this.project && this.project !== t.projectId) return false;
      if (!this.project && ["closed", "archived"].includes(t.projectStatus)) return false;
      const project = projects.get(t.projectId);
      const matches = {
        assignee: t.assigneeId === id, dispatcher: t.dispatcherId === id,
        collaborator: t.collaboratorIds.includes(id), cc: t.reviewerIds.includes(id),
        review: t.permissions.review,
      };
      if (this.role === "all") return project?.ownerId === id || Object.values(matches).some(Boolean);
      return matches[this.role];
    }).sort(WorkflowUI.byDeadline);
    const groups = [
      ["0–30%", "success"], ["30–60%", "teal"], ["60–90%", "warning"], ["90–100%", "danger"],
      ["已逾期", "danger"], ["待验收", "accent"], ["已完成", "success"], ["未排期", "text-2"],
      ["已暂停或存档", "text-2"],
    ].map(([title, color]) => ({ title, color, cards: [] }));
    for (const task of tasks) {
      const { index, label, percent } = WorkflowUI.schedule(task);
      const project = projects.get(task.projectId);
      const returned = WorkflowUI.returnNote(task);
      const showPercent = task.colId !== "col_done" && percent !== null;
      groups[index].cards.push(`<button class="k-card schedule-card" data-task="${task.id}">
        <span class="small">${App.escapeHtml(project?.name || (task.projectId ? "任务抄送" : "个人任务"))}</span>
        <strong>${App.escapeHtml(task.title)}</strong>
        <span>责任人 ${WorkflowUI.names([task.assigneeId])}</span>
        ${showPercent ? `<span class="progress thin" aria-hidden="true"><i style="width:${percent}%"></i></span>` : ""}
        ${task.colId === "col_review" && App.isProjectOpen(task) ? `<span class="task-review">${WorkflowUI.reviewLabel(task)}</span>` : ""}
        ${returned ? `<span class="task-return ellipsis">需修改 · ${App.escapeHtml(returned.content)}</span>` :
          task.progress ? `<span class="ellipsis">${App.escapeHtml(task.progress)}</span>` : ""}
        <span class="schedule-deadline">${App.escapeHtml(task.dueDate || "未设截止日")} · ${label}${showPercent && index >= 4 ? " · 时间进度 " + percent + "%" : ""}</span>
      </button>`);
    }
    const columns = groups.filter(group => group.cards.length).map(group => `
      <section class="kanban-col"><div class="kanban-col-head">
        <span class="proj-dot" style="background:var(--${group.color})"></span>
        <span class="col-name">${group.title}</span><span class="col-count">${group.cards.length}</span>
      </div><div class="kanban-col-body">${group.cards.join("")}</div></section>`).join("");
    return `<div class="view">
      <div class="page-head"><div><div class="page-title">时间进度看板</div>
        <div class="page-desc">${tasks.length} 项任务 · 按计划用时的 30%、60%、90% 和截止日分组</div></div>
      </div>
      <div class="filter-bar">${Object.entries(roles).map(([key, label]) => `<button class="filter-chip ${key === this.role ? "active" : ""}" aria-pressed="${key === this.role}" data-role="${key}">${label}</button>`).join("")}
      ${App.UI.selectHtml("project", [{ value: "", label: "全部项目" }, ...S.projects.map(p => ({ value: p.id, label: p.name }))], this.project, "筛选项目")}</div>
      ${columns ? `<div class="kanban-wrap">${columns}</div>` : v.empty("kanban", "没有符合条件的任务", "可切换角色或项目查看其他任务")}
    </div>`;
  },
  bind(el) {
    el.querySelectorAll("[data-role]").forEach(button => button.addEventListener("click", () => {
      this.role = button.dataset.role;
      App.render();
    }));
    el.querySelector("[name=project]").addEventListener("change", event => {
      this.project = event.target.value;
      App.render();
    });
    el.querySelectorAll("[data-task]").forEach(card => card.addEventListener("click", () => {
      openTaskModal(App.DB.state.tasks.find(t => t.id === card.dataset.task));
    }));
  },
};

/* ---------- 工时 ---------- */
const timetrackView = {
  render() {
    const S = App.DB.state;
    const week = App.Stats.weekTime();
    const today = App.todayStr();
    const todayMin = App.Stats.timeOn(today);
    const totalMin = App.Stats.totalTime();
    const runningTask = Timer.taskId ? S.tasks.find((t) => t.id === Timer.taskId) : null;

    const logs = S.timeLogs.slice().sort((a, b) => (b.date + b.id).localeCompare(a.date + a.id)).slice(0, 12);
    const taskName = (id) => { const t = S.tasks.find((x) => x.id === id); return t ? t.title : "未关联任务"; };

    return `
    <div class="view">
      <div class="page-head">
        <div>
          <div class="page-title">时间追踪</div>
          <div class="page-desc">记录专注时间 · 累计 ${App.fmtDur(totalMin)}</div>
        </div>
        <div class="page-actions">
          <button class="btn" data-act="new-log">${App.ICONS.plus}手动记录</button>
        </div>
      </div>

      <div class="grid" style="grid-template-columns:340px 1fr;gap:16px">
        <div class="card timer-card">
          <div class="stat-icon" style="width:44px;height:44px;border-radius:14px;background:var(--primary-soft);color:var(--primary);margin:0 auto;display:grid;place-items:center">${App.ICONS.timer}</div>
          <div class="timer-display" data-timer>${Timer.fmt()}</div>
          <div class="timer-label">
            ${Timer.running
              ? (runningTask ? `正在专注：「${App.escapeHtml(runningTask.title)}」` : "正在专注 · 未关联任务")
              : (Timer.taskId ? `已暂停 · 计时中` : "选择一个任务开始专注")}
          </div>
          <div class="timer-controls" style="flex-direction:column;gap:12px">
            <select class="select" data-timertask style="max-width:240px">
              <option value="">未关联任务</option>
              ${S.tasks.filter((t) => App.isActiveTask(t)).map((t) => `<option value="${t.id}" ${Timer.taskId === t.id ? "selected" : ""}>${App.escapeHtml(t.title.length > 20 ? t.title.slice(0, 20) + "…" : t.title)}</option>`).join("")}
            </select>
            <div class="flex gap-12">
              ${Timer.running
                ? `<button class="timer-btn stop" data-timerpause title="暂停">${App.ICONS.pause}</button>`
                : `<button class="timer-btn play" data-timerstart title="开始">${App.ICONS.play}</button>`}
              <button class="timer-btn stop" data-timerstop title="停止并记录">${App.ICONS.stop}</button>
            </div>
          </div>
        </div>

        <div class="card card-pad">
          <div class="section-head" style="margin-bottom:8px">
            <span class="section-title">本周专注趋势</span>
            <span class="section-sub right">共 ${App.fmtDur(week.reduce((s, x) => s + x.minutes, 0))}</span>
          </div>
          ${weekBarsHtml(week)}
          <div class="grid grid-2 mt-16" style="gap:10px">
            <div class="card card-pad" style="padding:14px 16px;background:var(--surface-2);border:none">
              <div class="small muted">今日专注</div>
              <div class="stat-num" style="font-size:20px">${App.fmtDurShort(todayMin)}</div>
            </div>
            <div class="card card-pad" style="padding:14px 16px;background:var(--surface-2);border:none">
              <div class="small muted">日均专注（近7天）</div>
              <div class="stat-num" style="font-size:20px">${App.fmtDurShort(Math.round(week.reduce((s, x) => s + x.minutes, 0) / 7))}</div>
            </div>
          </div>
        </div>
      </div>

      <div class="section mt-24">
        <div class="section-head">
          <span class="section-title">最近记录</span>
          <span class="section-sub">最近 12 条</span>
        </div>
        <div class="card card-pad">
          ${logs.length ? `<div>${logs.map((l) => `
            <div class="log-row">
              <span class="log-dur" style="color:var(--primary)">${App.fmtDurShort(l.minutes)}</span>
              <div class="flex-1" style="min-width:0">
                <div class="li-title ellipsis" style="font-size:13px;font-weight:500">${App.escapeHtml(taskName(l.taskId))}</div>
                ${l.note ? `<div class="li-sub">${App.escapeHtml(l.note)}</div>` : ""}
              </div>
              <span class="small muted">${App.fmtDate(l.date)}</span>
              ${l.userId === S.user.id && App.isProjectOpen(S.tasks.find(t => t.id === l.taskId)) ? `<button class="row-btn danger" data-dellog="${l.id}">${App.ICONS.trash}</button>` : ""}
            </div>`).join("")}</div>` : v.empty("timer", "暂无时间记录", "点击开始专注，或手动记录一笔时间。")}
        </div>
      </div>
    </div>`;
  },

  bind(el) {
    Timer.bindEl(el.querySelector("[data-timer]"));
    const taskSel = el.querySelector("[data-timertask]");

    // 注意：计时进行中时渲染的是「暂停」按钮，start 按钮不存在，需用可选链避免报错
    el.querySelector("[data-timerstart]")?.addEventListener("click", () => {
      Timer.start(taskSel.value || null);
      App.UI.toast("开始专注 ⏱️");
      App.render();
    });
    el.querySelector("[data-timerpause]")?.addEventListener("click", () => {
      Timer.pause();
      App.UI.toast("已暂停");
      App.render();
    });
    el.querySelector("[data-timerstop]").addEventListener("click", () => {
      const total = Timer.stop();
      App.UI.toast(total >= 60000 ? `已记录 ${App.fmtDur(Math.round(total / 60000))} 专注时间` : "计时太短，未记录");
      App.render();
    });
    taskSel.addEventListener("change", () => {
      if (!Timer.running) Timer.start(taskSel.value || null);
      else { Timer.pause(); Timer.start(taskSel.value || null); }
      App.render();
    });
    el.querySelector("[data-act=new-log]").addEventListener("click", () => openLogModal());
    el.querySelectorAll("[data-dellog]").forEach((b) => b.addEventListener("click", async () => {
      const ok = await App.UI.confirm({ title: "删除记录", text: "删除这条时间记录？", okText: "删除", danger: true });
      if (!ok) return;
      await App.DB.deleteTimeLog(b.dataset.dellog);
      App.UI.toast("已删除"); App.render();
    }));
  },
};

/* ============================================================
   视图：目标
   ============================================================ */
const goalsView = {
  render() {
    const S = App.DB.state;
    const cards = S.goals.map((g) => {
      const p = App.Stats.goalProgress(g);
      return `
      <div class="card card-hover goal-card" data-goal="${g.id}">
        <div class="goal-head">
          <span class="goal-icon" style="background:${g.color}1f;color:${g.color}">${App.ICONS.target}</span>
          <div class="flex-1" style="min-width:0">
            <div class="goal-title ellipsis">${App.escapeHtml(g.title)}</div>
            <div class="goal-meta">${g.dueDate ? "截止 " + App.fmtDate(g.dueDate) : "无截止日期"} · ${(g.krs || []).length} 个关键结果</div>
          </div>
          ${g.userId !== S.user.id ? `<span class="small muted">${WorkflowUI.names([g.userId])}</span>` : `<div class="row-actions">
            <button class="row-btn" data-edit>${App.ICONS.edit}</button>
            <button class="row-btn danger" data-del>${App.ICONS.trash}</button>
          </div>`}
        </div>
        <div class="small muted" style="margin-bottom:14px">${App.escapeHtml(g.desc || "暂无描述")}</div>
        <div class="goal-progress-row">
          <div class="progress flex-1 progress-teal"><i style="width:${p}%"></i></div>
          <span class="goal-progress-num" style="color:${p >= 100 ? "var(--success)" : "var(--primary)"}">${p}%</span>
        </div>
        ${(g.krs || []).slice(0, 4).map((k) => `
          <div class="kr-item">
            <span class="check ${k.value >= 100 ? "on" : ""}">${App.ICONS.check}</span>
            <span class="kr-title ${k.value >= 100 ? "done" : ""}">${App.escapeHtml(k.title)}</span>
            <span class="kr-val">${k.value}%</span>
          </div>`).join("")}
      </div>`;
    }).join("");

    return `
    <div class="view">
      <div class="page-head">
        <div>
          <div class="page-title">目标</div>
          <div class="page-desc">用 OKR 的方式，让努力有方向</div>
        </div>
        <div class="page-actions">
          <button class="btn btn-primary" data-act="new">${App.ICONS.plus}新建目标</button>
        </div>
      </div>
      ${S.goals.length ? `<div class="grid" style="grid-template-columns:repeat(auto-fill,minmax(360px,1fr));gap:16px">${cards}</div>` : v.empty("goal", "还没有目标", "设定一个目标，再拆解成可衡量的关键结果。", `<button class="btn btn-primary" data-act="new">${App.ICONS.plus}新建目标</button>`)}
    </div>`;
  },

  bind(el) {
    el.querySelectorAll("[data-act=new]").forEach((b) => b.addEventListener("click", () => openGoalModal(null)));
    el.querySelectorAll("[data-goal]").forEach((card) => {
      const g = App.DB.state.goals.find((x) => x.id === card.dataset.goal);
      if (g.userId !== App.DB.state.user.id) {
        card.onclick = () => showReadOnlyResource(g.title, `<p>${escapeHtml(g.desc)}</p>${(g.krs || []).map(k =>
          `<p>${escapeHtml(k.title)} · ${escapeHtml(String(k.value))}%</p>`).join("")}`);
        return;
      }
      card.querySelector("[data-edit]").addEventListener("click", (e) => { e.stopPropagation(); openGoalModal(g); });
      card.querySelector("[data-del]").addEventListener("click", async (e) => {
        e.stopPropagation();
        const ok = await App.UI.confirm({ title: "删除目标", text: `确定删除「${g.title}」吗？`, okText: "删除", danger: true });
        if (!ok) return;
        await App.DB.deleteGoal(g.id);
        App.UI.toast("目标已删除"); App.render();
      });
      card.addEventListener("click", (e) => {
        if (e.target.closest(".row-actions")) return;
        openGoalModal(g);
      });
    });
  },
};

/* ============================================================
   视图：知识库
   ============================================================ */
const notesView = {
  cat: "all",
  render() {
    const S = App.DB.state;
    let notes = S.notes.slice().sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || b.updatedAt - a.updatedAt);
    const cats = [...new Set(notes.map((n) => n.category).filter(Boolean))];
    if (this.cat !== "all") notes = notes.filter((n) => n.category === this.cat);

    const cardHtml = (n) => `
      <div class="card card-hover note-card" data-note="${n.id}">
        ${n.pinned ? `<span class="note-pin">${App.ICONS.pin}</span>` : ""}
        <div class="note-title ellipsis">${App.escapeHtml(n.title)}</div>
        <div class="note-preview">${App.escapeHtml(App.mdPreview(n.content))}</div>
        <div class="note-foot">
          <span class="tag tag-primary">${App.escapeHtml(n.category || "随笔")}</span>
          <span class="right">${App.fmtDate(App.dateStr(new Date(n.updatedAt || n.createdAt)))}</span>
          ${n.userId !== S.user.id ? `<span class="small muted">${WorkflowUI.names([n.userId])}</span>` : `<div class="row-actions">
            <button class="row-btn" data-edit>${App.ICONS.edit}</button>
            <button class="row-btn danger" data-del>${App.ICONS.trash}</button>
          </div>`}
        </div>
      </div>`;

    return `
    <div class="view">
      <div class="page-head">
        <div>
          <div class="page-title">知识库</div>
          <div class="page-desc">${S.notes.length} 篇笔记 · 支持 Markdown</div>
        </div>
        <div class="page-actions">
          <button class="btn btn-primary" data-act="new">${App.ICONS.plus}新建笔记</button>
        </div>
      </div>
      <div class="filter-bar">
        <span class="filter-chip ${this.cat === "all" ? "active" : ""}" data-cat="all">全部</span>
        ${cats.map((c) => `<span class="filter-chip ${this.cat === c ? "active" : ""}" data-cat="${App.escapeHtml(c)}">${App.escapeHtml(c)}</span>`).join("")}
      </div>
      ${notes.length ? `<div class="note-grid">${notes.map(cardHtml).join("")}</div>` : v.empty("note", "知识库空空如也", "把一闪而过的想法、读过的书、踩过的坑，都记在这里。", `<button class="btn btn-primary" data-act="new">${App.ICONS.plus}写下第一篇</button>`)}
    </div>`;
  },

  bind(el) {
    el.querySelectorAll("[data-act=new]").forEach((b) => b.addEventListener("click", () => openNoteModal(null)));
    el.querySelectorAll("[data-cat]").forEach((c) => c.addEventListener("click", () => {
      this.cat = c.dataset.cat; App.render();
    }));
    el.querySelectorAll("[data-note]").forEach((card) => {
      const n = App.DB.state.notes.find((x) => x.id === card.dataset.note);
      if (n.userId !== App.DB.state.user.id) {
        card.onclick = () => App.Router.go("note", n.id);
        return;
      }
      card.querySelector("[data-edit]").addEventListener("click", (e) => { e.stopPropagation(); openNoteModal(n); });
      card.querySelector("[data-del]").addEventListener("click", async (e) => {
        e.stopPropagation();
        const ok = await App.UI.confirm({ title: "删除笔记", text: `确定删除「${n.title}」吗？`, okText: "删除", danger: true });
        if (!ok) return;
        await App.DB.deleteNote(n.id);
        App.UI.toast("笔记已删除"); App.render();
      });
      card.addEventListener("click", (e) => {
        if (e.target.closest(".row-actions")) return;
        App.Router.go("note", n.id);
      });
    });
  },
};

/* ============================================================
   视图：笔记详情
   ============================================================ */
const noteView = {
  render(id) {
    const S = App.DB.state;
    const n = S.notes.find((x) => x.id === id);
    if (!n) return v.empty("note", "笔记不存在", "它可能已被删除。");
    return `
    <div class="view" style="max-width:860px">
      <div class="flex mb-16">
        <button class="btn btn-sm" data-back>${App.ICONS.chevronLeft}返回知识库</button>
        <span class="tag tag-primary">${App.escapeHtml(n.category || "随笔")}</span>
        ${n.pinned ? `<span class="tag tag-warning">${App.ICONS.pin}已置顶</span>` : ""}
        <div class="right flex gap-8" ${n.userId !== S.user.id ? "hidden" : ""}>
          <button class="btn btn-sm" data-pin>${App.ICONS.pin}${n.pinned ? "取消置顶" : "置顶"}</button>
          <button class="btn btn-sm" data-edit>${App.ICONS.edit}编辑</button>
          <button class="btn btn-sm btn-danger" data-del>${App.ICONS.trash}删除</button>
        </div>
      </div>
      <h1 style="font-size:24px;margin-bottom:6px">${App.escapeHtml(n.title)}</h1>
      <div class="small muted mb-16">更新于 ${App.fmtDate(App.dateStr(new Date(n.updatedAt || n.createdAt)))}</div>
      <div class="card card-pad">
        <div class="note-body">${App.mdRender(n.content)}</div>
      </div>
    </div>`;
  },
  bind(el, id) {
    const n = App.DB.state.notes.find((x) => x.id === id);
    el.querySelector("[data-back]").addEventListener("click", () => App.Router.go("notes"));
    if (!n || n.userId !== App.DB.state.user.id) return;
    el.querySelector("[data-edit]").addEventListener("click", () => openNoteModal(n));
    el.querySelector("[data-pin]").addEventListener("click", async () => {
      try { await App.DB.updateNote(n.id, { pinned: !n.pinned }); App.UI.toast(n.pinned ? "已置顶" : "已取消置顶"); } catch (e) { App.UI.toast(e.message, "error"); }
      App.render();
    });
    el.querySelector("[data-del]").addEventListener("click", async () => {
      const ok = await App.UI.confirm({ title: "删除笔记", text: `确定删除「${n.title}」吗？`, okText: "删除", danger: true });
      if (!ok) return;
      await App.DB.deleteNote(id);
      App.UI.toast("笔记已删除"); App.Router.go("notes");
    });
  },
};

/* ============================================================
   视图：设置
   ============================================================ */
function changePassword() {
  const modal = App.UI.modal({
    title: "修改密码",
    body: `<form id="change-password">
      <input type="hidden" autocomplete="username" value="${App.escapeHtml(App.DB.state.user.username)}">
      <div class="field"><label for="current-password">当前密码</label>
        <input class="input" type="password" id="current-password" name="currentPassword" autocomplete="current-password" maxlength="256" required></div>
      <div class="field"><label for="new-password">新密码</label>
        <input class="input" type="password" id="new-password" name="newPassword" autocomplete="new-password" placeholder="8–256 位" minlength="8" maxlength="256" required></div>
      <div class="field"><label for="repeat-password">确认新密码</label>
        <input class="input" type="password" id="repeat-password" name="repeatPassword" autocomplete="new-password" maxlength="256" required></div>
      <div class="hint">修改后，所有设备都需要用新密码重新登录。</div>
      <div class="hint" role="alert" style="color:var(--danger)"></div>
    </form>`,
    footer: `<button type="button" class="btn" data-cancel>取消</button>
      <button type="submit" form="change-password" class="btn btn-primary">确认修改</button>`,
  });
  const form = modal.body.querySelector("form");
  const error = form.querySelector("[role=alert]");
  const submit = modal.foot.querySelector("[type=submit]");
  modal.foot.querySelector("[data-cancel]").addEventListener("click", () => modal.close());
  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (submit.disabled) return;
    const { currentPassword, newPassword, repeatPassword } = form.elements;
    if (newPassword.value !== repeatPassword.value) {
      error.textContent = "两次输入的新密码不一致";
      repeatPassword.focus();
      return;
    }
    error.textContent = "";
    submit.disabled = true;
    try {
      await API.post("/api/profile/password", { currentPassword: currentPassword.value, newPassword: newPassword.value });
      form.reset();
      sessionStorage.setItem("lingxi-password-changed", "1");
      App.endSession();
    } catch (e) {
      error.textContent = e.message;
      submit.disabled = false;
    }
  });
}

const settingsView = {
  render() {
    const S = App.DB.state;
    const theme = localStorage.getItem("lingxi-theme") || "light";
    return `
    <div class="view" style="max-width:760px">
      <div class="page-head">
        <div>
          <div class="page-title">设置</div>
          <div class="page-desc">个性化、数据与偏好</div>
        </div>
      </div>

      <div class="section">
        <div class="section-head"><span class="section-title">个人</span></div>
        <div class="card card-pad">
          <div class="field" style="margin-bottom:14px">
            <label>你的称呼</label>
            <div class="flex" style="align-items:flex-start">
              <input class="input" data-user style="max-width:260px" value="${App.escapeHtml(S.user ? S.user.displayName : "")}">
              <button class="btn btn-primary" data-saveuser>保存</button>
            </div>
            <div class="hint">将用于工作台的问候语与头像显示，其他成员也能看到</div>
          </div>
          <div class="field" style="margin-bottom:0">
            <label>邮箱</label>
            <div class="flex" style="align-items:flex-start">
              <input class="input" data-email style="max-width:260px" type="email" placeholder="you@example.com" value="${App.escapeHtml(S.user ? S.user.email || "" : "")}">
              <button class="btn btn-primary" data-saveemail>保存</button>
            </div>
            <div class="hint">填写后，配置 SMTP 的服务器会向该邮箱发送任务分配、评论等邮件通知</div>
          </div>
          <button class="btn mt-12" data-change-password>修改密码</button>
        </div>
      </div>

      <div class="section">
        <div class="section-head"><span class="section-title">外观</span></div>
        <div class="card card-pad">
          <div class="flex gap-12">
            <div class="flex gap-4">
              <span class="filter-chip ${theme !== "dark" ? "active" : ""}" data-theme="light">${App.ICONS.sun}浅色</span>
              <span class="filter-chip ${theme === "dark" ? "active" : ""}" data-theme="dark">${App.ICONS.moon}深色</span>
            </div>
          </div>
        </div>
      </div>

      <div class="section">
        <div class="section-head"><span class="section-title">数据</span></div>
        <div class="card card-pad">
          <div class="flex gap-8 flex-wrap">
            <button class="btn" data-export>${App.ICONS.download}导出我的数据</button>
            <button class="btn" data-import>${App.ICONS.upload}导入我的数据</button>
            <button class="btn" data-importcsv>${App.ICONS.upload}导入任务 CSV</button>
            <button class="btn" data-exportcsv>${App.ICONS.download}导出任务 CSV</button>
            ${S.isAdmin ? `<button class="btn" data-seed>${App.ICONS.sparkles}填充示例数据</button>` : ""}
          </div>
          <div class="hint mt-8">CSV 表头格式：标题,描述,优先级,截止日期,开始日期,状态,负责人,标签,里程碑（优先级：高/中/低；状态：待办/进行中/已完成）</div>
        </div>
      </div>

      <div class="section">
        <div class="section-head"><span class="section-title">邮件通知</span><span class="section-sub">SMTP · ${S.mailEnabled ? "已启用" : "未启用"}</span></div>
        <div class="card card-pad">
          ${S.isAdmin ? `
          <div class="form-grid">
            <div class="field"><label>SMTP 服务器</label><input class="input" data-sm-host placeholder="smtp.example.com"></div>
            <div class="field"><label>端口</label><input class="input" data-sm-port type="number" placeholder="25 / 465 / 587"></div>
            <div class="field"><label>用户名</label><input class="input" data-sm-user placeholder="登录账号"></div>
            <div class="field"><label>密码</label><input class="input" data-sm-pass type="password" placeholder="（留空不修改）"></div>
            <div class="field"><label>发件人地址</label><input class="input" data-sm-from placeholder="no-reply@example.com"></div>
            <div class="field"><label>加密</label>
              <div class="flex gap-8"><span class="filter-chip" data-sm-ssl="0">STARTTLS (25/587)</span><span class="filter-chip active" data-sm-ssl="1">SSL(465)</span></div>
            </div>
          </div>
          <div class="flex flex-wrap gap-8">
            <span class="filter-chip" data-sm-enable>启用邮件通知</span>
            <button class="btn btn-primary" data-sm-save>${App.ICONS.check}保存 SMTP</button>
            <button class="btn" data-sm-test>${App.ICONS.send || App.ICONS.check}发送测试邮件</button>
          </div>
          <div class="hint mt-8">配置后，任务分配、评论、项目邀请会通过 SMTP 发邮件（收件人需填写邮箱）。未配置时仅站内通知。</div>` : `<div class="muted small">仅管理员可配置 SMTP。配置后所有成员都能收到邮件通知。</div>`}
        </div>
      </div>

      <div class="section">
        <div class="section-head"><span class="section-title">关于</span></div>
        <div class="card card-pad">
          <div class="flex">
            <span class="brand-logo" style="width:42px;height:42px">${App.ICONS.logo}</span>
            <div>
              <div class="li-title" style="font-size:15px">灵犀工作台 <span class="tag tag-primary" style="vertical-align:2px">v2.2</span></div>
              <div class="small muted">多用户协作 · 本地数据存储 · <a href="https://github.com/wrl96/lingxi-workbench" target="_blank" rel="noopener noreferrer">查看源代码</a></div>
            </div>
          </div>
        </div>
      </div>
    </div>`;
  },

  bind(el) {
    const S = App.DB.state;
    el.querySelectorAll("[data-theme]").forEach((c) => c.addEventListener("click", () => {
      localStorage.setItem("lingxi-theme", c.dataset.theme);
      document.documentElement.dataset.theme = c.dataset.theme;
      App.render();
    }));
    el.querySelector("[data-saveuser]").addEventListener("click", async () => {
      const v = el.querySelector("[data-user]").value.trim();
      if (!v) { App.UI.toast("称呼不能为空", "error"); return; }
      try {
        await API.post("/api/profile", { displayName: v });
        App.UI.toast("已保存");
        await App.DB.bootstrap();
        App.render();
      } catch (e) { App.UI.toast(e.message, "error"); }
    });
    el.querySelector("[data-change-password]").addEventListener("click", changePassword);
    const emailInput = el.querySelector("[data-email]");
    if (emailInput) {
      el.querySelector("[data-saveemail]").addEventListener("click", async () => {
        try {
          await API.post("/api/profile", { email: emailInput.value.trim() });
          App.UI.toast("邮箱已保存");
          await App.DB.bootstrap();
        } catch (e) { App.UI.toast(e.message, "error"); }
      });
    }

    /* CSV 导入导出 */
    const importCsvBtn = el.querySelector("[data-importcsv]");
    if (importCsvBtn) {
      importCsvBtn.addEventListener("click", () => {
        const input = document.createElement("input");
        input.type = "file"; input.accept = ".csv,text/csv";
        input.onchange = () => {
          const file = input.files[0];
          if (!file) return;
          const reader = new FileReader();
          reader.onload = async () => {
            try {
              const r = await App.DB.importCsv(reader.result, null);
              App.UI.toast(`导入完成：创建 ${r.created} 个任务${r.errors && r.errors.length ? "，跳过 " + r.errors.length + " 行" : ""}`);
              await App.DB.bootstrap();
              App.render();
            } catch (e) { App.UI.toast("导入失败：" + e.message, "error"); }
          };
          reader.readAsText(file);
        };
        input.click();
      });
    }
    const exportCsvBtn = el.querySelector("[data-exportcsv]");
    if (exportCsvBtn) {
      exportCsvBtn.addEventListener("click", async () => {
        try {
          const csv = await App.DB.exportCsv();
          const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
          const a = document.createElement("a");
          a.href = URL.createObjectURL(blob);
          a.download = `任务导出-${App.todayStr()}.csv`;
          a.click();
          URL.revokeObjectURL(a.href);
          App.UI.toast("已导出 CSV");
        } catch (e) { App.UI.toast(e.message, "error"); }
      });
    }

    /* SMTP 邮件配置 */
    const smHost = el.querySelector("[data-sm-host]");
    if (smHost) {
      let ssl = 1, enabled = false;
      el.querySelectorAll("[data-sm-ssl]").forEach((c) => c.addEventListener("click", () => {
        ssl = +c.dataset.smSsl;
        el.querySelectorAll("[data-sm-ssl]").forEach((x) => x.classList.toggle("active", +x.dataset.smSsl === ssl));
      }));
      const enableChip = el.querySelector("[data-sm-enable]");
      enableChip.addEventListener("click", () => { enabled = !enabled; enableChip.classList.toggle("active", enabled); });
      const saveButton = el.querySelector("[data-sm-save]");
      saveButton.disabled = true;
      App.DB.getMailConfig().then(cfg => {
        if (!cfg.host) return;
        smHost.value = cfg.host;
        for (const key of ["port", "user", "from"]) el.querySelector(`[data-sm-${key}]`).value = cfg[key] || "";
        enabled = !!cfg.enabled;
        enableChip.classList.toggle("active", enabled);
        el.querySelector(`[data-sm-ssl="${cfg.ssl ? 1 : 0}"]`).click();
      }).catch(e => App.UI.toast(e.message, "error")).finally(() => { saveButton.disabled = false; });
      saveButton.addEventListener("click", async () => {
        try {
          await App.DB.saveMailConfig({
            enabled, host: smHost.value.trim(), port: el.querySelector("[data-sm-port]").value || (ssl ? 465 : 25),
            user: el.querySelector("[data-sm-user]").value.trim(), pass: el.querySelector("[data-sm-pass]").value,
            from: el.querySelector("[data-sm-from]").value.trim() || "no-reply@localhost", ssl,
          });
          App.UI.toast("SMTP 配置已保存");
          await App.DB.bootstrap();
          App.render();
        } catch (e) { App.UI.toast(e.message, "error"); }
      });
      el.querySelector("[data-sm-test]").addEventListener("click", async () => {
        try { await App.DB.testMail(); App.UI.toast("测试邮件已发送，请查收"); } catch (e) { App.UI.toast(e.message, "error"); }
      });
    }
    el.querySelector("[data-export]").addEventListener("click", () => {
      const dump = { version: 2, exportedAt: new Date().toISOString(), data: {
        goals: S.goals.filter((g) => g.userId === S.user.id),
        notes: S.notes.filter((n) => n.userId === S.user.id),
        clients: S.clients.filter((c) => c.userId === S.user.id && !c.projectId),
        tasks: S.tasks.filter((t) => !t.projectId && t.dispatcherId === S.user.id),
        timeLogs: S.timeLogs.filter((l) => !l.taskId && l.userId === S.user.id),
        events: S.events.filter((e) => !e.projectId && e.userId === S.user.id),
      } };
      const blob = new Blob([JSON.stringify(dump, null, 2)], { type: "application/json" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `灵犀工作台-我的数据-${App.todayStr()}.json`;
      a.click();
      URL.revokeObjectURL(a.href);
      App.UI.toast("已导出备份文件");
    });
    el.querySelector("[data-import]").addEventListener("click", () => {
      const input = document.createElement("input");
      input.type = "file"; input.accept = ".json,application/json";
      input.onchange = () => {
        const file = input.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = async () => {
          try {
            const parsed = JSON.parse(reader.result);
            const data = parsed.data || parsed;
            const r = await API.post("/api/import", { data });
            App.UI.toast(`导入完成：新增 ${r.count} 条数据`);
            await App.DB.bootstrap();
            App.render();
          } catch (e) {
            App.UI.toast("导入失败：" + (e.message || "文件格式不正确"), "error");
          }
        };
        reader.readAsText(file);
      };
      input.click();
    });
    const seedBtn = el.querySelector("[data-seed]");
    if (seedBtn) {
      seedBtn.addEventListener("click", async () => {
        const ok = await App.UI.confirm({ title: "填充示例数据", text: "将生成一个示例项目与若干任务、目标、笔记，方便体验。", okText: "填充" });
        if (!ok) return;
        try {
          await API.post("/api/seed");
          App.UI.toast("示例数据已填充");
          await App.DB.bootstrap();
          App.render();
        } catch (e) { App.UI.toast(e.message, "error"); }
      });
    }
  },
};

/* ---------- 视图注册表（基础视图；扩展视图由 views-extra.js 注册） ---------- */
const Views = {
  dashboard: { title: "我的工作台", view: dashboardView },
  projects: { title: "项目", view: projectsView },
  tasks: { title: "任务", view: tasksView },
  kanban: { title: "看板", view: kanbanView },
  timetrack: { title: "时间追踪", view: timetrackView },
  goals: { title: "目标", view: goalsView },
  notes: { title: "知识库", view: notesView },
  settings: { title: "设置", view: settingsView },
  note: { title: "笔记", view: noteView },
};
