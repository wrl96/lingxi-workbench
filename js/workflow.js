"use strict";

const WorkflowUI = (() => {
  const state = () => App.DB.state;
  const esc = App.escapeHtml;
  // Leave the draft intact until the editor chooses to discard it.
  function handleConflict(err, modal, reopen) {
    if (!err.stale || !modal.el.isConnected) return App.UI.toast(err.message, "error");
    const prompt = App.UI.modal({
      title: "内容已更新",
      body: "这次操作未生效。可以先返回复制你的输入，查看最新版本会放弃本次未保存的内容。",
      footer: '<button class="btn" data-keep>保留输入</button><button class="btn btn-primary" data-latest>查看最新版本</button>',
      width: "narrow",
    });
    const keep = prompt.foot.querySelector("[data-keep]");
    keep.focus();
    keep.addEventListener("click", () => prompt.close());
    prompt.foot.querySelector("[data-latest]").addEventListener("click", async event => {
      const button = event.currentTarget;
      button.disabled = true;
      try {
        await App.DB.bootstrap();
        if (!prompt.el.isConnected) return;
        prompt.close();
        modal.close();
        App.render();
        reopen();
      } catch (e) {
        App.UI.toast(e.message, "error");
        button.disabled = false;
      }
    });
  }
  const names = ids => ids.map(id => state().allUsers.find(u => u.id === id)?.displayName || "未分配").map(esc).join("、");
  function returnNote(task) {
    if (task.colId !== "col_doing") return null;
    const latest = task.history?.findLast(event => ["退回修改", "重新打开任务"].includes(event.action));
    return latest?.action === "退回修改" ? latest : null;
  }
  function status(task) {
    if (task.colId === "col_done") return "已完成";
    if (task.projectStatus === "closed") return "已暂停";
    if (task.projectStatus === "archived") return "已存档";
    if (task.colId === "col_review") return task.permissions.review ? "待我验收" : "待验收";
    return returnNote(task) ? "需修改" : "执行中";
  }
  const groupNames = { memberIds: "团队成员", collaboratorIds: "协同人", ccIds: "抄送人", participantIds: "提醒人员" };
  const byDeadline = (a, b) => (a.dueDate || "9999").localeCompare(b.dueDate || "9999") || a.createdAt - b.createdAt;
  const memberIds = (projectId, role) => state().members.filter(m => m.projectId === projectId &&
    (role === "cc" ? m.isCc : m.role === role)).map(m => m.userId);
  const options = users => users.map(u => ({ value: u.id, label: u.displayName + (u.id === state().user.id ? "（我）" : "") }));

  // Inline and batch assignments require a shared project execution role.
  function assigneeOptions(tasks) {
    if (!tasks.length || tasks.some(t => t.projectId && t.permissions?.assign === false)) return [];
    const { members, user, allUsers } = state();
    const projects = new Set(tasks.map(t => t.projectId));
    let people = allUsers.filter(u => !u.disabled || tasks.every(t => t.assigneeId === u.id));
    for (const projectId of projects) {
      const allowed = projectId
        ? members.filter(m => m.projectId === projectId && m.role !== "viewer").map(m => m.userId)
        : [user.id];
      people = people.filter(u => allowed.includes(u.id));
    }
    return options(people);
  }

  function choose(name, users, selected = []) {
    users = users.filter(u => !u.disabled || selected.includes(u.id));
    return `<div class="people-list" role="group" aria-label="${groupNames[name]}">${users.map(u =>
      `<label><input type="checkbox" name="${name}" value="${esc(u.id)}" ${selected.includes(u.id) ? "checked" : ""}>${esc(u.displayName)}${u.id === state().user.id ? "（我）" : ""}</label>`
    ).join("")}<span class="people-empty">暂无其他可选人员</span></div>`;
  }
  function selected(root, name) {
    return Array.from(root.querySelectorAll(`input[name="${name}"]:checked`), el => el.value);
  }
  function personSelect(name, users, id) {
    return App.UI.selectHtml(name, options(users.filter(u => !u.disabled || u.id === id)), id, name === "ownerId" ? "项目负责人" : "责任人");
  }

  function configureTask(root, task) {
    const project = root.querySelector("[name=projectId]");
    const people = root.querySelector("[data-people]");
    project.disabled = Boolean(task);
    function render() {
      const id = project.value;
      root.querySelector("[data-personal-status]").hidden = Boolean(id);
      for (const field of root.querySelectorAll(".date-pair input")) field.required = Boolean(id);
      people.hidden = !id;
      if (!id) { people.innerHTML = ""; return; }
      if (task && !task.permissions.assign) {
        people.innerHTML = `<p class="task-copies">单项抄送可编辑任务内容，项目人员和关联项由项目内成员维护。</p>`;
        return;
      }
      const team = state().members.filter(m => m.projectId === id && m.role !== "viewer").map(m => m.user).filter(Boolean);
      const defaultAssignee = team.some(u => u.id === state().user.id) ? state().user.id : state().projects.find(p => p.id === id)?.ownerId;
      const copies = memberIds(id, "cc");
      const dispatchers = [{ value: "", label: "同任务责任人" }, ...options(team.filter(u => !u.disabled || task?.dispatcherId === u.id))];
      people.innerHTML = `
        <div class="form-grid">
          <div class="field"><label>责任人</label>${personSelect("assigneeId", team, task?.assigneeId || defaultAssignee)}</div>
          <div class="field"><label>派发人</label>${App.UI.selectHtml("dispatcherId", dispatchers, task?.dispatcherId || "", "派发人")}</div>
        </div>
        <div class="field"><label>协同人</label>${choose("collaboratorIds", team, task?.collaboratorIds)}</div>
        <div class="field"><label>任务抄送人</label>
          ${copies.length ? `<div class="task-copies">项目抄送人 · ${names(copies)}</div>` : ""}
          ${choose("ccIds", state().allUsers, task?.ccIds)}
          <div class="hint">任务和项目的抄送人都能编辑、评论和直接验收。任一人验收即可，提交前至少选一人。</div>
        </div>`;
      const assignee = people.querySelector("[name=assigneeId]");
      function reconcile() {
        for (const input of people.querySelectorAll("input[name=collaboratorIds]")) {
          input.disabled = input.value === assignee.value;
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
    const copies = memberIds(p.id, "cc");
    return `<div class="project-summary">
      ${ProjectUI.tools(p)}
      <h2>${esc(p.name)} ${ProjectUI.badge(p)}</h2>
      ${p.desc ? `<p>${esc(p.desc)}</p>` : ""}
      <div class="project-facts">
        <span>负责人 · ${names([p.ownerId])}</span>
        <span>完成率 · ${App.Stats.projectProgress(p.id)}%</span>
        <span>${p.startDate || p.endDate ? esc(p.startDate || "未定") + " 至 " + esc(p.endDate || "未定") : "尚未排期"}</span>
      </div>
      <div class="project-facts">
        ${list.length ? `<span>团队成员 · ${names(list)}</span>` : ""}
        ${copies.length ? `<span>抄送 · ${names(copies)}</span>` : ""}
      </div>
    </div>`;
  }

  function reviewLabel(task) {
    if (task.permissions.review) return "待我验收";
    return task.reviewerIds.length ? `等待 ${names(task.reviewerIds)} 验收` : "待补选抄送人";
  }

  function reviewSummary(task) {
    const returned = returnNote(task);
    if (returned) return `<div class="review-summary returned"><strong>${names([returned.userId])} 退回修改</strong><p>${esc(returned.content)}</p></div>`;
    if (task.colId === "col_review" && task.permissions.comment) {
      const next = task.permissions.review ? "请核对交付内容，确认完成或退回修改" : reviewLabel(task);
      return `<div class="review-summary">${names([task.submittedBy])} 已提交 · ${next}</div>`;
    }
    if (task.confirmedBy) return `<div class="review-summary">${names([task.confirmedBy])} 已验收 · ${new Date(task.completedAt).toLocaleString("zh-CN", { hour12: false })}</div>`;
    return "";
  }

  function schedule(task, today = App.todayStr()) {
    if (["closed", "archived"].includes(task.projectStatus) && task.colId !== "col_done") {
      return { index: 8, label: status(task), percent: null };
    }
    return taskSchedule(task, today);
  }

  function timeLabel(task) {
    const { percent, index, label } = schedule(task);
    if (task.colId === "col_done" || !App.isProjectOpen(task)) return "";
    if (percent === null) return "未排期";
    return `时间进度 ${percent}%${index === 4 ? " · " + label : ""}`;
  }

  function timeMeter(task) {
    if (task.colId === "col_done" || !App.isProjectOpen(task)) return "";
    const { percent, elapsed, total, label, index } = schedule(task);
    if (percent === null) return '<div class="task-copies">未排期，设置开始和截止日期后显示时间进度。</div>';
    const note = index === 4 || label === "未到开始日" ? label : `已过 ${elapsed} 天，共 ${total} 天`;
    return `<div class="task-schedule${index === 4 ? " overdue" : ""}">
      <div><strong>时间进度 ${percent}%</strong><span>${note}</span></div>
      <div class="progress" role="progressbar" aria-label="时间进度" aria-valuenow="${percent}"><i style="width:${percent}%"></i></div>
    </div>`;
  }

  function subtaskRows(task) {
    const canCheck = App.isActiveTask(task) && (task.permissions.edit || task.permissions.progress);
    return Agenda.ordered(task).map(s => {
      const label = s.done ? "重开子任务" : "完成子任务";
      const date = s.dueDate || task.dueDate;
      return `<div class="subtask-row">
        ${canCheck && s.id ? `<button class="check ${s.done ? "on" : ""}" aria-label="${label} ${esc(s.title)}" aria-pressed="${!!s.done}" data-action="subtask" data-sub-id="${esc(s.id)}">${App.ICONS.check}</button>`
          : `<span class="muted small">${s.done ? "已完成" : "未完成"}</span>`}
        <span class="st-title ${s.done ? "done" : ""}">${esc(s.title)}</span>
        <time class="muted small" title="${s.dueDate ? "预计完成日期" : "任务截止日期"}">${esc(date || "未排期")}</time>
      </div>`;
    }).join("");
  }

  function taskDetails(task, draft = "") {
    const rights = task.permissions;
    const project = state().projects.find(p => p.id === task.projectId);
    const copies = task.reviewerIds;
    const comments = state().comments.filter(c => c.taskId === task.id);
    const history = [...task.history, ...comments.map(c => ({ ...c, action: "评论" }))].sort((a, b) => b.createdAt - a.createdAt);
    const actionButton = (action, label, primary = false) =>
      `<button class="btn ${primary ? "btn-primary" : ""}" data-action="${action}">${label}</button>`;
    const prompt = rights.review ? "填写验收意见，退回时请说明原因" : rights.directApprove ? "填写验收意见、进展或评论" : rights.progress ? "填写进展、交付说明或评论" : "填写评论";
    const body = `<section class="task-detail">
      <div class="flex gap-8 flex-wrap"><span class="tag tag-accent">${status(task)}</span>
      <span>${esc(project?.name || (task.projectId ? "抄送我的任务" : "个人任务"))}</span>
      <span class="task-period">${esc(task.startDate || "未定")} 至 ${esc(task.dueDate || "未定")}</span></div>
      ${timeMeter(task)}
      ${reviewSummary(task)}
      <dl><dt>派发人</dt><dd>${names([task.dispatcherId])}</dd><dt>责任人</dt><dd>${names([task.assigneeId])}</dd>
      <dt>协同人</dt><dd>${names(task.collaboratorIds) || "无"}</dd><dt>抄送人</dt><dd>${names(copies) || "无"}</dd></dl>
      ${task.projectId && !copies.length && task.colId !== "col_done" && rights.comment ? `<div class="review-summary">${rights.addReviewers ? "请补选抄送人继续验收" :
        rights.edit ? "请编辑任务，补选抄送人后再提交验收" : "请联系派发人或项目负责人补选抄送人"}
        ${rights.addReviewers ? choose("ccIds", state().allUsers) : ""}</div>` : ""}
      <h3>工作要求</h3><p>${esc(task.desc || "暂无工作要求")}</p>
      ${task.subtasks.length ? `<h3>子任务</h3>${subtaskRows(task)}` : ""}
      <h3>${task.colId === "col_done" ? "最后填报" : "最新进展"}</h3><p>${esc(task.progress || "暂无进展")}</p>
      ${rights.comment ? `<textarea class="textarea" rows="2" data-message maxlength="4000" aria-label="任务反馈" placeholder="${prompt}"></textarea>
        <input type="file" data-attachment multiple hidden>
        <div class="pending-attachments" data-chosen aria-live="polite"></div>
        <div class="task-feedback">
          <button class="btn" data-action="attach">${App.ICONS.attachment}添加附件</button>
          <div class="flex gap-8 flex-wrap">${rights.progress ? actionButton("progress", "更新进展") : ""}${actionButton("comment", "发表评论", true)}</div>
        </div>` : ""}
      <h3>任务动态</h3>
      ${history.map(h => `<div class="task-event"><span>${names([h.userId])} · ${esc(h.action)}${Number.isInteger(h.percent) ? " · 历史填报 " + h.percent + "%" : ""}</span>
        <time>${new Date(h.createdAt).toLocaleString("zh-CN", { hour12: false })}</time>
        ${h.content ? `<p>${esc(h.content)}</p>` : ""}
        ${(h.attachments || []).map(file => `<button class="attachment-row" data-download-comment="${h.id}" data-file="${file.id}">
          ${App.ICONS.download}<span>${esc(file.name)}</span><small>${App.fmtSize(file.size)}</small>下载</button>`).join("")}
        ${h.id && rights.comment && (h.userId === state().user.id || project?.permissions.edit) ? `<button class="btn btn-sm" data-delete-comment="${h.id}">删除评论</button>` : ""}</div>`).join("") || '<p>暂无动态</p>'}
    </section>`;
    const footer = `${rights.edit ? actionButton("edit", "编辑任务") : ""}
      ${rights.reopen ? actionButton("reopen", "重新打开任务") : ""}
      ${rights.review ? actionButton("reject", "退回修改") + actionButton("approve", "确认完成", true) : ""}
      ${rights.addReviewers ? actionButton("addReviewers", "补选抄送人", true) : ""}
      ${rights.submit ? actionButton("submit", returnNote(task) ? "重新提交验收" : "提交验收", !rights.directApprove) : ""}
      ${rights.directApprove ? actionButton("approve", "直接验收完成", true) : ""}
      ${!rights.review && !rights.directApprove && !rights.addReviewers && !rights.submit ? actionButton("close", "关闭") : ""}`;
    const modal = App.UI.modal({ title: task.title, body, footer, width: "wide", focusBody: true });
    const message = modal.body.querySelector("[data-message]");
    if (message) message.value = draft;
    const picker = modal.body.querySelector("[data-attachment]");
    let commentRequest = App.uid();
    let files = [];
    function updateControls(busy) {
      const controls = modal.el.querySelectorAll("button[data-action],button[data-delete-comment],[data-attachment],[data-message]");
      for (const control of controls) {
        const otherAction = control.tagName === "BUTTON" && !["attach", "removeAttachment", "comment", "close"].includes(control.dataset.action);
        control.disabled = busy || (files.length > 0 && otherAction);
      }
      if (files.length) modal.body.querySelector('[data-action="comment"]').textContent = busy ? "上传中…" : "发表评论";
    }
    function selectFiles(next) {
      files = next;
      commentRequest = App.uid();
      modal.body.querySelector("[data-chosen]").innerHTML = files.map((file, i) => `
        <div class="attachment-row">${App.ICONS.attachment}<span>${esc(file.name)}</span><small>${App.fmtSize(file.size)}</small>
          <button class="btn btn-sm" data-action="removeAttachment" data-index="${i}" aria-label="移除 ${esc(file.name)}">移除</button>
        </div>`).join("");
      updateControls(false);
    }
    message?.addEventListener("input", () => { commentRequest = App.uid(); });
    picker?.addEventListener("change", () => {
      if (!picker.files.length) return;
      const next = files.concat(Array.from(picker.files));
      picker.value = "";
      const error = CommentAttachments.validate(next);
      if (error) return App.UI.toast(error.message, "error");
      selectFiles(next);
    });
    const reopen = (draft = "") => {
      const updated = state().tasks.find(t => t.id === task.id);
      if (updated) taskDetails(updated, draft);
    };
    async function refreshDetails(draft = "") {
      await App.DB.bootstrap();
      const stillOpen = modal.el.isConnected;
      if (stillOpen) modal.close();
      App.render();
      if (stillOpen) reopen(draft);
    }
    modal.el.addEventListener("click", async event => {
      const button = event.target.closest("[data-action],[data-delete-comment],[data-download-comment]");
      if (!button || button.disabled) return;
      const action = button.dataset.action;
      if (button.dataset.downloadComment) {
        const item = comments.find(c => c.id === button.dataset.downloadComment);
        const file = item.attachments.find(f => f.id === button.dataset.file);
        button.disabled = true;
        try { await App.API.download(`/api/comments/${item.id}/attachments/${file.id}`, file.name); }
        catch (err) { App.UI.toast(err.message, "error"); }
        finally { button.disabled = false; }
        return;
      }
      if (action === "close") return modal.close();
      if (action === "attach") return picker.click();
      if (action === "removeAttachment") {
        const index = Number(button.dataset.index);
        selectFiles(files.filter((_, i) => i !== index));
        const remaining = modal.body.querySelectorAll('[data-action="removeAttachment"]');
        (remaining[index] || remaining[index - 1] || modal.body.querySelector('[data-action="attach"]')).focus();
        return;
      }
      if (action === "edit") { modal.close(); return openTaskModal(task, { edit: true }); }
      if (action === "reopen" && !await App.UI.confirm({ title: "重新打开任务", text: "任务将恢复执行，修改后需重新验收。", okText: "重新打开" })) return;
      if (button.dataset.deleteComment && comments.find(c => c.id === button.dataset.deleteComment)?.attachments?.length) {
        if (!await App.UI.confirm({ title: "删除评论", text: "确定删除这条评论和全部附件吗？", okText: "删除", danger: true })) return;
      }
      const content = message?.value.trim();
      const payload = { action, content: action === "reopen" ? "" : content, expectedRevision: task.revision ?? 0 };
      if (action === "subtask") {
        payload.subtaskId = button.dataset.subId;
        payload.done = button.getAttribute("aria-pressed") !== "true";
        delete payload.content;
      }
      if (action === "addReviewers") {
        payload.ccIds = selected(modal.body, "ccIds");
        if (!payload.ccIds.length) return App.UI.toast("请选择抄送人", "error");
      }
      if (rights.review) payload.submittedAt = task.submittedAt;
      if (["progress", "comment", "reject"].includes(action) && !content && !files.length) {
        message.focus();
        App.UI.toast(action === "reject" ? "请填写退回原因" : "请先填写内容", "error");
        return;
      }
      if (action === "comment" && content.length > 2000) {
        message.focus();
        return App.UI.toast("评论不能超过 2000 字", "error");
      }
      updateControls(true);
      try {
        if (button.dataset.deleteComment) await App.DB.deleteComment(button.dataset.deleteComment);
        else if (action === "comment") {
          await App.DB.createComment(task.id, content, commentRequest, files);
          App.UI.toast("评论已发布");
        } else await App.API.post(`/api/tasks/${task.id}/transition`, payload);
        try {
          await refreshDetails(action === "subtask" ? message?.value : "");
        } catch {
          if (modal.el.isConnected) modal.close();
          App.UI.toast("已保存，列表刷新失败，请重新加载页面", "error");
        }
      } catch (err) {
        if (err.stale) {
          handleConflict(err, modal, reopen);
        } else {
          if (action !== "comment" && [403, 409].includes(err.status) && modal.el.isConnected) {
            try { await refreshDetails(); } catch { /* 保留输入以便手动重试。 */ }
          }
          App.UI.toast(err.message, "error");
        }
        updateControls(false);
      }
    });
  }

  return { schedule, timeLabel, names, status, reviewLabel, returnNote, byDeadline, memberIds, personSelect, choose, selected, configureTask, projectHeader, taskDetails, handleConflict, assigneeOptions };
})();
