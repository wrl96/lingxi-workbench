"use strict";

const WorkflowUI = (() => {
  const state = () => App.DB.state;
  const esc = App.escapeHtml;
  const names = ids => ids.map(id => state().allUsers.find(u => u.id === id)?.displayName || "未分配").map(esc).join("、");
  const status = task => ({ col_review: "待验收", col_done: "已完成" })[task.colId] || "执行中";
  const byDeadline = (a, b) => (a.dueDate || "9999").localeCompare(b.dueDate || "9999") || a.createdAt - b.createdAt;
  const memberIds = (projectId, role) => state().members.filter(m => m.projectId === projectId && m.role === role).map(m => m.userId);
  const options = users => users.map(u => ({ value: u.id, label: u.displayName + (u.id === state().user.id ? "（我）" : "") }));

  function choose(name, users, selected = []) {
    return `<div class="people-list">${users.map(u =>
      `<label><input type="checkbox" name="${name}" value="${esc(u.id)}" ${selected.includes(u.id) ? "checked" : ""}>${esc(u.displayName)}</label>`
    ).join("") || '<span class="small muted">暂无其他可选人员</span>'}</div>`;
  }
  function selected(root, name) {
    return Array.from(root.querySelectorAll(`input[name="${name}"]:checked`), el => el.value);
  }
  function personSelect(name, users, id) {
    return App.UI.selectHtml(name, options(users), id);
  }

  function configureTask(root, task) {
    const project = root.querySelector("[name=projectId]");
    const people = root.querySelector("[data-people]");
    project.disabled = Boolean(task);
    function render() {
      const id = project.value;
      root.querySelector("[data-personal-status]").hidden = Boolean(id);
      people.hidden = !id;
      if (!id) { people.innerHTML = ""; return; }
      const team = state().members.filter(m => m.projectId === id && m.role !== "viewer").map(m => m.user).filter(Boolean);
      const owner = state().projects.find(p => p.id === id)?.ownerId;
      const copies = memberIds(id, "viewer");
      const dispatcher = task?.dispatcherId || state().user.id;
      people.innerHTML = `
        <div class="form-grid">
          <div class="field"><label>派发人</label><div class="input">${names([dispatcher])}</div></div>
          <div class="field"><label>责任人</label>${personSelect("assigneeId", team, task?.assigneeId || state().user.id)}</div>
        </div>
        <div class="field"><label>协同人</label>${choose("collaboratorIds", team, task?.collaboratorIds)}</div>
        <div class="field"><label>抄送人（只读）</label>
          ${copies.length ? `<div class="hint">项目已抄送 ${names(copies)}</div>` : ""}
          ${choose("ccIds", state().allUsers.filter(u => ![dispatcher, owner, ...copies].includes(u.id)), task?.ccIds)}
        </div>`;
      const assignee = people.querySelector("[name=assigneeId]");
      function reconcile() {
        const collaborators = selected(people, "collaboratorIds");
        for (const input of people.querySelectorAll("input")) {
          input.disabled = input.value === assignee.value || (input.name === "ccIds" && collaborators.includes(input.value));
          if (input.disabled) input.checked = false;
        }
      }
      people.onchange = reconcile;
      reconcile();
    }
    project.addEventListener("change", render);
    render();
  }

  function projectHeader(p) {
    const list = memberIds(p.id, "editor");
    const copies = memberIds(p.id, "viewer");
    return `<div class="project-summary">
      <button class="btn btn-sm" data-back>全部项目</button>
      <h2>${esc(p.name)}</h2>
      ${p.desc ? `<p>${esc(p.desc)}</p>` : ""}
      <div class="flex gap-12 flex-wrap">
        <span>负责人 · ${names([p.ownerId])}</span>
        <span>${p.startDate || p.endDate ? esc(p.startDate || "未定") + " 至 " + esc(p.endDate || "未定") : "尚未排期"}</span>
        <span>完成率 · ${App.Stats.projectProgress(p.id)}%</span>
      </div>
      ${list.length ? `<p>团队成员 · ${names(list)}</p>` : ""}
      ${copies.length ? `<p>抄送 · ${names(copies)}</p>` : ""}
    </div>`;
  }

  function taskDetails(task) {
    const rights = task.permissions;
    const project = state().projects.find(p => p.id === task.projectId);
    const copies = [...new Set([...memberIds(task.projectId, "viewer"), ...task.ccIds])];
    const comments = state().comments.filter(c => c.taskId === task.id);
    const history = [...task.history, ...comments.map(c => ({ ...c, action: "评论" }))].sort((a, b) => b.createdAt - a.createdAt);
    const actionButton = (action, label, primary = false) =>
      `<button class="btn ${primary ? "btn-primary" : ""}" data-action="${action}">${label}</button>`;
    const body = `<section class="task-detail">
      <div class="flex gap-8 flex-wrap"><span class="tag tag-accent">${status(task)}</span>
      ${esc(project?.name || "抄送我的任务")} · ${esc(task.startDate || "未定")} 至 ${esc(task.dueDate || "未定")}</div>
      <dl><dt>派发人</dt><dd>${names([task.dispatcherId])}</dd><dt>责任人</dt><dd>${names([task.assigneeId])}</dd>
      <dt>协同人</dt><dd>${names(task.collaboratorIds) || "无"}</dd><dt>抄送人</dt><dd>${names(copies) || "无"}</dd></dl>
      <h3>工作要求</h3><p>${esc(task.desc || "暂无工作要求")}</p>
      ${task.subtasks.length ? `<h3>子任务</h3>${task.subtasks.map(s => `<p>${s.done ? "已完成" : "未完成"} · ${esc(s.title)}</p>`).join("")}` : ""}
      <h3>最新进展${task.percent != null ? " · " + task.percent + "%" : ""}</h3><p>${esc(task.progress || "暂无进展")}</p>
      ${rights.comment ? `<textarea class="textarea" rows="2" data-message aria-label="任务反馈" placeholder="${rights.review ? "填写验收意见，退回时请说明原因" : "填写评论或本次进展"}"></textarea>
        <div class="flex flex-wrap gap-8 mt-8">${actionButton("comment", "评论")}
        ${rights.progress ? `<input class="input" type="number" data-percent min="0" max="100" aria-label="实际进度百分比" placeholder="进度 %" value="${task.percent ?? ""}">${actionButton("progress", "更新进展")}` : ""}</div>` : '<p class="muted">你是抄送人，可查看任务和全部动态。</p>'}
      <h3>任务动态</h3>
      ${history.map(h => `<div class="task-event"><span>${names([h.userId])} · ${esc(h.action)}</span>
        <time>${new Date(h.createdAt).toLocaleString("zh-CN", { hour12: false })}</time>
        ${h.content ? `<p>${esc(h.content)}</p>` : ""}${h.id && rights.comment && (h.userId === state().user.id || project?.myRole === "owner") ? `<button class="btn btn-sm" data-delete-comment="${h.id}">删除评论</button>` : ""}</div>`).join("") || '<p>暂无动态</p>'}
    </section>`;
    const footer = `${rights.edit ? actionButton("edit", "编辑任务") : ""}
      ${rights.review ? actionButton("reject", "退回修改") + actionButton("approve", "确认完成", true) : ""}
      ${rights.submit ? actionButton("submit", "提交验收", true) : ""}
      ${!rights.submit && !rights.review ? actionButton("close", "关闭") : ""}`;
    const modal = App.UI.modal({ title: task.title, body, footer, width: "wide" });
    modal.el.addEventListener("click", async event => {
      const button = event.target.closest("[data-action],[data-delete-comment]");
      if (!button || button.disabled) return;
      const action = button.dataset.action;
      if (action === "close") return modal.close();
      if (action === "edit") { modal.close(); return openTaskModal(task, { edit: true }); }
      const content = modal.body.querySelector("[data-message]")?.value.trim();
      const value = modal.body.querySelector("[data-percent]")?.value;
      if (["progress", "comment", "reject"].includes(action) && !content) {
        App.UI.toast(action === "reject" ? "请填写退回原因" : "请先填写内容", "error");
        return;
      }
      const controls = modal.el.querySelectorAll("button[data-action],button[data-delete-comment]");
      controls.forEach(control => control.disabled = true);
      try {
        if (button.dataset.deleteComment) await App.DB.deleteComment(button.dataset.deleteComment);
        else if (action === "comment") await App.DB.createComment(task.id, content);
        else await App.API.post(`/api/tasks/${task.id}/transition`, { action, content, percent: value ? Number(value) : null });
        await App.DB.bootstrap();
        modal.close();
        App.render();
        const updated = state().tasks.find(t => t.id === task.id);
        if (updated) taskDetails(updated);
      } catch (err) {
        App.UI.toast(err.message, "error");
        controls.forEach(control => control.disabled = false);
      }
    });
  }

  // Calendar days are inclusive of the deadline, independent of DST.
  function schedule(task, today = App.todayStr()) {
    if (task.colId === "col_done") return { index: 6, label: "已完成" };
    if (task.colId === "col_review") return { index: 5, label: "待验收" };
    const end = Date.parse(task.dueDate);
    const start = Date.parse(task.startDate || App.dateStr(new Date(task.createdAt)));
    const current = Date.parse(today);
    const day = 86400000;
    if (current > end) return { index: 4, label: `逾期 ${(current - end) / day} 天` };
    if (!Number.isFinite(end - start) || end < start) return { index: 7, label: "未排期" };
    const elapsed = Math.max(0, (current - start) / (end - start + day) * 100);
    const index = elapsed < 30 ? 0 : elapsed < 60 ? 1 : elapsed < 90 ? 2 : 3;
    return { index, label: `已用 ${Math.floor(elapsed)}%` };
  }

  return { schedule, names, status, byDeadline, memberIds, personSelect, choose, selected, configureTask, projectHeader, taskDetails };
})();
