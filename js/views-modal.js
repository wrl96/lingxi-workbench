/* ============================================================
   灵犀工作台 · 弹窗组件：任务（含评论）/ 项目（含成员）/ 目标 / 笔记 / 时间日志
   ============================================================ */
"use strict";

/* ---------- 任务编辑弹窗（含评论） ---------- */
function openTaskModal(task, opts = {}) {
  const S = App.DB.state;
  const isNew = !task;
  const d = opts.defaults || {};
  if (task && !opts.edit && (task.projectId || task.dispatcherId !== App.DB.state.user.id)) return WorkflowUI.taskDetails(task);

  const colOptions = S.columns.map((c) => ({ value: c.id, label: c.name }));
  const projOptions = [{ value: "", label: "无项目" }].concat(S.projects.filter(p => p.permissions.createTask || task?.projectId === p.id).map((p) => ({ value: p.id, label: p.name })));
  const taskOnly = task?.projectId && !task.permissions.assign;
  if (taskOnly) projOptions.push({ value: task.projectId, label: "单项任务抄送" });
  const priOptions = [
    { value: "high", label: "高 · 优先处理" },
    { value: "mid", label: "中 · 常规" },
    { value: "low", label: "低 · 有空再做" },
  ];

  // 前置任务（依赖）与里程碑：基于当前/目标项目
  function renderDependencies(curProjId) {
    const projTasks = S.tasks.filter((x) => x.projectId === curProjId && x.id !== (task ? task.id : null));
    const depOptions = projTasks.map((x) => ({ value: x.id, label: x.title.length > 22 ? x.title.slice(0, 22) + "…" : x.title }));
    const depSelHtml = depOptions.length
      ? `<select class="select" name="dependencies" multiple size="4" style="min-height:96px">${depOptions.map((o) => `<option value="${o.value}" ${(task && (task.dependencies || []).includes(o.value)) ? "selected" : ""}>${escapeHtml(o.label)}</option>`).join("")}</select>
         <div class="hint">按住 Ctrl/Cmd 可多选 · 前置任务完成前，本任务不建议开始</div>`
      : `<div class="muted small">（在「所属项目」下创建其他任务后，可在此设置依赖）</div>`;
    const msOptions = [{ value: "", label: "不归属里程碑" }].concat(S.milestones.filter((m) => m.projectId === curProjId).map((m) => ({ value: m.id, label: m.title })));
    const msSelHtml = S.milestones.some((m) => m.projectId === curProjId)
      ? App.UI.selectHtml("milestoneId", msOptions, task ? task.milestoneId || "" : "")
      : `<div class="muted small">（暂无里程碑，可在「里程碑」模块创建）</div>`;
    return `<div class="field"><label>归属里程碑</label>${msSelHtml}</div>
      <div class="field"><label>前置任务（依赖）</label>${depSelHtml}</div>`;
  }

  const tags = task ? task.tags || [] : (d.tags || []);
  const subs = task ? Agenda.ordered(task).map(s => ({ ...s })) : [];
  const comments = task ? S.comments.filter((c) => c.taskId === task.id).sort((a, b) => a.createdAt - b.createdAt) : [];

  const subsHtml = list => list.map(s => `
    <div class="subtask-row subtask-editor">
      <button type="button" class="check ${s.done ? "on" : ""}" data-subcheck aria-label="完成子任务" aria-pressed="${!!s.done}">${App.ICONS.check}</button>
      <input class="input st-title ${s.done ? "done" : ""}" data-subtitle aria-label="子任务名称" placeholder="子任务名称" maxlength="200" value="${escapeHtml(s.title)}">
      <input class="input" type="date" data-subdate aria-label="子任务预计完成日期" value="${escapeHtml(s.dueDate || "")}">
      <button type="button" class="row-btn st-del" aria-label="删除子任务" data-subdel>${App.ICONS.close}</button>
    </div>`).join("");

  const commentsHtml = comments.length ? comments.map((c) => `
    <div class="list-item" style="padding:9px 4px;align-items:flex-start">
      <span class="avatar" style="width:26px;height:26px;font-size:11px">${escapeHtml((c.user && c.user.displayName || "?").slice(0, 1))}</span>
      <div class="flex-1" style="min-width:0">
        <div class="flex gap-8"><span class="small" style="font-weight:600">${escapeHtml(c.user ? c.user.displayName : "未知")}</span>
          <span class="small muted">${App.fmtDate(App.dateStr(new Date(c.createdAt)))}</span></div>
        <div class="small mt-4" style="word-break:break-word">${App.mdRender(c.content)}</div>
      </div>
      <button class="row-btn danger" data-cmdel="${c.id}" style="display:${(c.userId === S.user.id) || S.isAdmin ? "" : "none"}">${App.ICONS.trash}</button>
    </div>`).join("")
    : `<div class="muted small" style="padding:6px 2px">还没有评论，说点什么吧</div>`;

  const body = `
    <div class="field">
      <label>任务标题 <span class="req">*</span></label>
      <input class="input" name="title" aria-label="任务标题" required maxlength="200" value="${escapeHtml(task ? task.title : (d.title || ""))}" placeholder="要做点什么？">
    </div>
    <div class="field">
      <label>工作要求</label>
      <textarea class="textarea" name="desc" aria-label="工作要求" rows="2" placeholder="填写交付内容和验收标准（可选）">${escapeHtml(task ? task.desc || "" : "")}</textarea>
    </div>
    <div class="form-grid">
      <div class="field"><label>所属项目</label>${App.UI.selectHtml("projectId", projOptions, task ? task.projectId || "" : d.projectId || "", "所属项目")}</div>
      <div class="field" data-personal-status><label>状态</label>${App.UI.selectHtml("colId", colOptions, task ? task.colId : (d.colId || S.columns[0].id))}</div>
      <div class="field"><label>优先级</label>${App.UI.selectHtml("priority", priOptions, task ? task.priority : (d.priority || "mid"), "优先级")}</div>
    </div>
    <div class="form-grid date-pair">
      <div class="field"><label>开始日期 <span class="req">*</span></label><input class="input" type="date" aria-label="开始日期" name="startDate" value="${escapeHtml(task ? task.startDate || "" : App.todayStr())}"></div>
      <div class="field"><label>截止日期 <span class="req">*</span></label><input class="input" type="date" aria-label="截止日期" name="dueDate" value="${escapeHtml(task ? task.dueDate || "" : d.dueDate || "")}"></div>
    </div>
    <div data-people></div>
    <details class="task-relations" ${taskOnly ? "hidden" : task?.milestoneId || task?.dependencies?.length ? "open" : ""}>
      <summary>里程碑与前置任务</summary>
      <div class="form-grid" data-relations>${taskOnly ? "" : renderDependencies(task?.projectId || d.projectId || null)}</div>
    </details>
    <div class="field">
      <label>标签</label>
      <div class="tag-input-wrap" data-tagwrap>
        ${tags.map((t) => `<span class="tag-chip">${escapeHtml(t)}<span class="x" data-tagdel>×</span></span>`).join("")}
        <input class="tag-input" placeholder="输入后按回车添加">
      </div>
    </div>
    <div class="field">
      <label>子任务 <span class="muted small">· 预计完成日期</span></label>
      <div class="subtask-list">${subsHtml(subs)}</div>
      <button class="btn btn-sm mt-8" data-addsub>${App.ICONS.plus}添加子任务</button>
    </div>
    ${!isNew && !task.projectId ? `
    <div class="field">
      <label>评论</label>
      <div class="card" style="padding:10px 12px;background:var(--surface-2);border:none">
        ${commentsHtml}
        <div class="flex gap-8 mt-8">
          <input class="input" data-cminput placeholder="写下评论… 支持 Markdown" style="flex:1">
          <button class="btn btn-primary btn-sm" data-cmsend>${App.ICONS.send || App.ICONS.check}发送</button>
        </div>
      </div>
    </div>` : ""}`;

  const footer = `
    ${task?.permissions.remove ? `<button class="btn btn-danger" data-del style="margin-right:auto">${App.ICONS.trash}删除</button>` : ""}
    <button class="btn" data-cancel>取消</button>
    <button class="btn btn-primary" data-save>${App.ICONS.check}保存</button>`;

  const m = App.UI.modal({ title: isNew ? "新建任务" : "编辑任务", body, footer, width: "wide" });
  const requestId = App.uid();
  const onFailure = err => WorkflowUI.handleConflict(err, m, () => {
    const latest = S.tasks.find(t => t.id === task?.id);
    if (latest) openTaskModal(latest);
  });

  /* 标签交互 */
  WorkflowUI.configureTask(m.body, task);
  m.body.querySelector("[name=projectId]").addEventListener("change", event => {
    m.body.querySelector("[data-relations]").innerHTML = renderDependencies(event.target.value || null);
  });
  const tagWrap = m.body.querySelector("[data-tagwrap]");
  const tagInput = tagWrap.querySelector(".tag-input");
  const tagList = [];
  tags.forEach((t) => tagList.push(t));
  tagWrap.addEventListener("click", (e) => {
    const x = e.target.closest("[data-tagdel]");
    if (!x) return;
    const chip = x.closest(".tag-chip");
    const v = chip.textContent.replace("×", "").trim();
    chip.remove();
    const idx = tagList.indexOf(v);
    if (idx >= 0) tagList.splice(idx, 1);
  });
  tagInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      const v = tagInput.value.trim();
      if (v && !tagList.includes(v)) {
        tagList.push(v);
        const chip = document.createElement("span");
        chip.className = "tag-chip";
        chip.innerHTML = `${escapeHtml(v)}<span class="x" data-tagdel>×</span>`;
        tagWrap.insertBefore(chip, tagInput);
      }
      tagInput.value = "";
    }
  });

  /* 子任务交互 */
  const subList = m.body.querySelector(".subtask-list");
  let subData = subs;
  const draw = () => { subList.innerHTML = subsHtml(subData); };
  const rowIndex = target => [...subList.children].indexOf(target.closest(".subtask-row"));
  m.body.querySelector("[data-addsub]").addEventListener("click", () => {
    subData.push({ id: App.uid(), title: "", dueDate: "", done: false });
    draw();
    subList.lastElementChild.querySelector("[data-subtitle]").focus();
  });
  subList.addEventListener("input", e => {
    const item = subData[rowIndex(e.target)];
    if (e.target.matches("[data-subdate]")) item.dueDate = e.target.value;
    if (e.target.matches("[data-subtitle]")) item.title = e.target.value;
  });
  subList.addEventListener("click", e => {
    const idx = rowIndex(e.target);
    if (idx < 0) return;
    if (e.target.closest("[data-subdel]")) { subData.splice(idx, 1); draw(); }
    if (e.target.closest("[data-subcheck]")) {
      const item = subData[idx];
      item.done = !item.done;
      subData = Agenda.ordered({ subtasks: subData, dueDate: m.body.querySelector("[name=dueDate]").value });
      draw();
      subList.children[subData.indexOf(item)].querySelector("[data-subcheck]").focus();
    }
  });

  /* 评论交互 */
  const cmInput = m.body.querySelector("[data-cminput]");
  const cmSend = m.body.querySelector("[data-cmsend]");
  if (cmSend) {
    const commentRequest = App.uid();
    cmSend.addEventListener("click", async () => {
      const content = cmInput.value.trim();
      if (!content) { App.UI.toast("评论不能为空", "error"); return; }
      try {
        cmSend.disabled = true;
        await App.DB.createComment(task.id, content, commentRequest);
        m.close();
        openTaskModal(App.DB.state.tasks.find((x) => x.id === task.id));
        App.UI.toast("评论已发布");
      } catch (e) { App.UI.toast(e.message, "error"); }
      finally { cmSend.disabled = false; }
    });
    cmInput.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); cmSend.click(); } });
  }
  m.body.querySelectorAll("[data-cmdel]").forEach((b) => b.addEventListener("click", async () => {
    await App.DB.deleteComment(b.dataset.cmdel);
    m.close();
    openTaskModal(App.DB.state.tasks.find((x) => x.id === task.id));
    App.UI.toast("评论已删除");
  }));

  const save = async () => {
    const title = m.body.querySelector("[name=title]").value.trim();
    if (!title) { App.UI.toast("请填写任务标题", "error"); return; }
    const data = {
      title,
      desc: m.body.querySelector("[name=desc]").value.trim(),
      projectId: m.body.querySelector("[name=projectId]").value || null,
      colId: m.body.querySelector("[name=colId]").value,
      priority: m.body.querySelector("[name=priority]").value,
      dueDate: m.body.querySelector("[name=dueDate]").value || "",
      startDate: m.body.querySelector("[name=startDate]").value || "",
      tags: tagList,
      subtasks: subData,
    };
    const blank = subData.findIndex(s => !s.title.trim());
    if (blank >= 0) {
      subList.children[blank].querySelector("[data-subtitle]").focus();
      return App.UI.toast("请填写子任务名称", "error");
    }
    const as = m.body.querySelector("[name=assigneeId]");
    if (data.projectId) {
      if ((!data.dueDate && (isNew || task.dueDate)) || (!data.startDate && (isNew || task.startDate))) {
        return App.UI.toast("请填写任务开始和截止日期", "error");
      }
      delete data.colId;
    }
    if (data.projectId && !taskOnly) {
      data.assigneeId = as.value;
      data.dispatcherId = m.body.querySelector("[name=dispatcherId]").value || as.value;
      data.collaboratorIds = WorkflowUI.selected(m.body, "collaboratorIds");
      data.ccIds = WorkflowUI.selected(m.body, "ccIds");
    }
    const ms = m.body.querySelector("[name=milestoneId]");
    if (ms) data.milestoneId = ms.value || null;
    const dep = m.body.querySelector("[name=dependencies]");
    if (dep) data.dependencies = [...dep.selectedOptions].map((o) => o.value);
    try {
      if (isNew) await App.DB.createTask({ ...data, requestId });
      else await App.DB.updateTask(task.id, data, task.revision ?? 0);
      m.close();
      App.UI.toast(isNew ? "任务已创建" : "任务已更新");
      App.render();
    } catch (e) { onFailure(e); }
  };

  m.foot.querySelector("[data-save]").addEventListener("click", async event => {
    const button = event.currentTarget;
    button.disabled = true;
    try { await save(); } finally { button.disabled = false; }
  });
  m.foot.querySelector("[data-cancel]").addEventListener("click", () => m.close());
  if (task?.permissions.remove) {
    m.foot.querySelector("[data-del]").addEventListener("click", async () => {
      const ok = await App.UI.confirm({ title: "删除任务", text: `确定删除「${task.title}」吗？相关的时间记录、评论和附件会一并删除。`, okText: "删除", danger: true });
      if (!ok) return;
      try { await App.DB.deleteTask(task.id, task.revision ?? 0); }
      catch (err) { return onFailure(err); }
      m.close();
      App.UI.toast("任务已删除");
      App.render();
    });
  }

  m.body.querySelector("[name=title]").addEventListener("keydown", e => {
    if (e.key === "Enter" && !e.isComposing) m.foot.querySelector("[data-save]").click();
  });
}

/* ---------- 项目编辑弹窗（含成员管理） ---------- */
function openProjectModal(proj) {
  const S = App.DB.state;
  const isNew = !proj;
  const owner = proj?.ownerId || S.user.id;
  const editors = proj ? WorkflowUI.memberIds(proj.id, "editor") : [];
  const copies = proj ? WorkflowUI.memberIds(proj.id, "cc") : [];
  const body = `
    <div class="field"><label>项目名称 <span class="req">*</span></label><input class="input" name="name" aria-label="项目名称" required maxlength="60" value="${escapeHtml(proj ? proj.name : "")}" placeholder="例如：新店开业筹备"></div>
    <div class="field"><label>项目描述</label><textarea class="textarea" name="desc" rows="3" placeholder="这个项目要达成什么？">${escapeHtml(proj ? proj.desc || "" : "")}</textarea></div>
    <div class="field"><label>项目颜色</label>${App.UI.colorDotsHtml("color", App.PROJ_COLORS, proj ? proj.color : App.PROJ_COLORS[0])}</div>
    <div class="form-grid date-pair">
      <div class="field"><label>开始日期 <span class="req">*</span></label><input class="input" type="date" name="startDate" aria-label="开始日期" required value="${escapeHtml(proj?.startDate || App.todayStr())}"></div>
      <div class="field"><label>预计结束日期 <span class="req">*</span></label><input class="input" type="date" name="endDate" aria-label="预计结束日期" required value="${escapeHtml(proj?.endDate || "")}"></div>
    </div>
    <div class="field"><label>项目负责人</label>${WorkflowUI.personSelect("ownerId", S.allUsers, owner)}</div>
    <div class="field"><label>团队成员</label>${WorkflowUI.choose("memberIds", S.allUsers, editors)}</div>
    <div class="field"><label>项目抄送人</label>${WorkflowUI.choose("ccIds", S.allUsers, copies)}
      <div class="hint">项目抄送人可管理和删除项目，并负责总验收。</div></div>`;

  const footer = `
    ${proj?.permissions.remove ? `<button class="btn btn-danger" data-del style="margin-right:auto">${App.ICONS.trash}删除项目</button>` : ""}
    <button class="btn" data-cancel>取消</button>
    <button class="btn btn-primary" data-save>${App.ICONS.check}保存</button>`;

  const m = App.UI.modal({ title: isNew ? "新建项目" : "编辑项目", body, footer, width: "wide" });
  const requestId = App.uid();
  const onFailure = err => WorkflowUI.handleConflict(err, m, () => {
    const latest = S.projects.find(p => p.id === proj?.id);
    if (latest?.permissions.edit) openProjectModal(latest);
  });

  m.body.querySelectorAll("[data-colorpicker=color] .color-dot").forEach((dot) => {
    dot.addEventListener("click", () => {
      m.body.querySelectorAll("[data-colorpicker=color] .color-dot").forEach((x) => x.classList.remove("sel"));
      dot.classList.add("sel");
    });
  });

  /* 成员管理 */
  const ownerInput = m.body.querySelector("[name=ownerId]");
  function reconcilePeople() {
    for (const input of m.body.querySelectorAll("input[name=memberIds]")) {
      input.disabled = input.value === ownerInput.value;
      if (input.disabled) input.checked = false;
    }
  }
  ownerInput.addEventListener("change", () => {
    const previous = m.body.querySelector(`input[name=memberIds][value="${owner}"]`);
    if (previous && ownerInput.value !== owner) previous.checked = true;
  });
  m.body.addEventListener("change", reconcilePeople);
  reconcilePeople();

  const save = async () => {
    const name = m.body.querySelector("[name=name]").value.trim();
    if (!name) { App.UI.toast("请填写项目名称", "error"); return; }
    const color = m.body.querySelector("[data-colorpicker=color] .color-dot.sel")?.dataset.color || App.PROJ_COLORS[0];
    const data = { name, desc: m.body.querySelector("[name=desc]").value.trim(), color };
    try {
      data.startDate = m.body.querySelector("[name=startDate]").value;
      data.endDate = m.body.querySelector("[name=endDate]").value;
      if (!data.startDate || !data.endDate) return App.UI.toast("请填写项目起止日期", "error");
      data.ownerId = ownerInput.value;
      data.memberIds = WorkflowUI.selected(m.body, "memberIds");
      data.ccIds = WorkflowUI.selected(m.body, "ccIds");
      const saved = isNew ? await App.DB.createProject({ ...data, requestId }) :
        await App.DB.updateProject(proj.id, data, proj.revision ?? 0);
      m.close();
      try { await App.DB.bootstrap(); }
      catch { return App.UI.toast("项目已保存，请刷新页面查看成员信息", "error"); }
      if (isNew) App.Router.go("tasks", "proj:" + saved.id);
      else if (!S.projects.some(p => p.id === proj.id)) App.Router.go("projects");
      App.UI.toast(isNew ? "项目已创建" : "项目已更新");
      App.render();
    } catch (e) { onFailure(e); }
  };

  m.foot.querySelector("[data-save]").addEventListener("click", async event => {
    const button = event.currentTarget;
    button.disabled = true;
    try { await save(); } finally { button.disabled = false; }
  });
  m.foot.querySelector("[data-cancel]").addEventListener("click", () => m.close());
  if (proj?.permissions.remove) {
    m.foot.querySelector("[data-del]").addEventListener("click", async () => {
      const cnt = S.tasks.filter((t) => t.projectId === proj.id).length;
      const ok = await App.UI.confirm({
        title: "删除项目",
        text: `确定删除「${proj.name}」吗？项目下的 ${cnt} 个任务、评论、文件等将全部删除，且不可恢复。`,
        okText: "删除", danger: true,
      });
      if (!ok) return;
      try { await App.DB.deleteProject(proj.id, proj.revision ?? 0); }
      catch (err) { return onFailure(err); }
      m.close();
      App.UI.toast("项目已删除");
      App.Router.go("projects");
      App.render();
    });
  }
}

/* ---------- 目标编辑弹窗 ---------- */
function openGoalModal(goal) {
  const S = App.DB.state;
  const isNew = !goal;
  const krs = goal ? goal.krs || [] : [];

  const krHtml = (list) => list.map((k, i) =>
    `<div class="kr-item" style="margin-top:8px">
       <span style="color:var(--text-3);font-weight:700;font-size:12px">${i + 1}</span>
       <input class="input" data-krtitle value="${escapeHtml(k.title)}" placeholder="关键结果" style="flex:1;padding:7px 11px">
       <input type="range" data-krval min="0" max="100" step="5" value="${k.value || 0}" style="width:90px;accent-color:var(--primary)">
       <span class="kr-val mono" data-krnum>${k.value || 0}%</span>
       <span class="st-del" data-krdel>${App.ICONS.close}</span>
     </div>`).join("");

  const body = `
    <div class="field"><label>目标名称 <span class="req">*</span></label><input class="input" name="title" value="${escapeHtml(goal ? goal.title : "")}" placeholder="例如：打造体验一流的个人工作台"></div>
    <div class="field"><label>目标描述</label><textarea class="textarea" name="desc" rows="2" placeholder="为什么设定这个目标？">${escapeHtml(goal ? goal.desc || "" : "")}</textarea></div>
    <div class="form-grid">
      <div class="field"><label>目标颜色</label>${App.UI.colorDotsHtml("gcolor", App.NOTE_COLORS, goal ? goal.color : App.NOTE_COLORS[0])}</div>
      <div class="field"><label>截止日期</label><input class="input" type="date" name="dueDate" value="${escapeHtml(goal ? goal.dueDate || "" : "")}"></div>
    </div>
    <div class="field">
      <label>关键结果（KRs）</label>
      <div data-krlist>${krHtml(krs)}</div>
      <button class="btn btn-sm mt-8" data-addkr>${App.ICONS.plus}添加关键结果</button>
    </div>`;

  const footer = `
    ${!isNew ? `<button class="btn btn-danger" data-del style="margin-right:auto">${App.ICONS.trash}删除目标</button>` : ""}
    <button class="btn" data-cancel>取消</button>
    <button class="btn btn-primary" data-save>${App.ICONS.check}保存</button>`;

  const m = App.UI.modal({ title: isNew ? "新建目标" : "编辑目标", body, footer, width: "wide" });

  const krList = m.body.querySelector("[data-krlist]");
  const krData = krs.map((k) => ({ id: k.id, title: k.title, value: k.value }));
  const renderKrs = () => { krList.innerHTML = krHtml(krData); };
  const bindKr = () => {
    krList.querySelectorAll(".kr-item").forEach((row, i) => {
      const titleIn = row.querySelector("[data-krtitle]");
      const valIn = row.querySelector("[data-krval]");
      const numIn = row.querySelector("[data-krnum]");
      titleIn.addEventListener("input", () => { krData[i].title = titleIn.value; });
      valIn.addEventListener("input", () => { krData[i].value = +valIn.value; numIn.textContent = valIn.value + "%"; });
      row.querySelector("[data-krdel]").addEventListener("click", () => { krData.splice(i, 1); renderKrs(); bindKr(); });
    });
  };
  m.body.querySelector("[data-addkr]").addEventListener("click", () => {
    krData.push({ id: App.uid(), title: "", value: 0 });
    renderKrs(); bindKr();
    const last = krList.lastElementChild.querySelector("[data-krtitle]");
    if (last) last.focus();
  });
  renderKrs(); bindKr();

  m.body.querySelectorAll("[data-colorpicker=gcolor] .color-dot").forEach((dot) => {
    dot.addEventListener("click", () => {
      m.body.querySelectorAll("[data-colorpicker=gcolor] .color-dot").forEach((x) => x.classList.remove("sel"));
      dot.classList.add("sel");
    });
  });

  const save = async () => {
    const title = m.body.querySelector("[name=title]").value.trim();
    if (!title) { App.UI.toast("请填写目标名称", "error"); return; }
    const data = {
      title,
      desc: m.body.querySelector("[name=desc]").value.trim(),
      color: m.body.querySelector("[data-colorpicker=gcolor] .color-dot.sel")?.dataset.color || App.NOTE_COLORS[0],
      dueDate: m.body.querySelector("[name=dueDate]").value || "",
      krs: krData.filter((k) => k.title.trim()).map((k) => ({ id: k.id, title: k.title.trim(), value: clamp(+k.value, 0, 100) })),
    };
    try {
      if (isNew) await App.DB.createGoal(data);
      else await App.DB.updateGoal(goal.id, data);
      m.close();
      App.UI.toast(isNew ? "目标已创建" : "目标已更新");
      App.render();
    } catch (e) { App.UI.toast(e.message, "error"); }
  };

  m.foot.querySelector("[data-save]").addEventListener("click", save);
  m.foot.querySelector("[data-cancel]").addEventListener("click", () => m.close());
  if (!isNew) {
    m.foot.querySelector("[data-del]").addEventListener("click", async () => {
      const ok = await App.UI.confirm({ title: "删除目标", text: `确定删除目标「${goal.title}」及其全部关键结果吗？`, okText: "删除", danger: true });
      if (!ok) return;
      await App.DB.deleteGoal(goal.id);
      m.close();
      App.UI.toast("目标已删除");
      App.render();
    });
  }
}

/* ---------- 笔记编辑弹窗 ---------- */
function openNoteModal(note) {
  const S = App.DB.state;
  const isNew = !note;
  const cats = [...new Set(S.notes.map((n) => n.category).filter(Boolean))];
  const body = `
    <div class="field"><label>笔记标题 <span class="req">*</span></label><input class="input" name="title" value="${escapeHtml(note ? note.title : "")}" placeholder="给笔记起个名字"></div>
    <div class="form-grid">
      <div class="field"><label>分类</label><input class="input" name="category" list="note-cats" value="${escapeHtml(note ? note.category || "" : "随笔")}" placeholder="例如：产品 / 读书"><datalist id="note-cats">${cats.map((c) => `<option value="${escapeHtml(c)}">`).join("")}</datalist></div>
      <div class="field"><label>置顶</label>
        <div style="display:flex;gap:10px;align-items:center;padding-top:4px">
          <span class="filter-chip ${note && note.pinned ? "active" : ""}" data-pin data-on="${note && note.pinned ? 1 : 0}">${App.ICONS.pin}置顶显示</span>
        </div>
      </div>
    </div>
    <div class="field">
      <label>内容（支持 Markdown）</label>
      <textarea class="textarea" name="content" rows="12" placeholder="支持 # 标题、**加粗**、- 列表、> 引用、\`代码\` 等语法">${escapeHtml(note ? note.content || "" : "")}</textarea>
      <div class="hint">支持 Markdown：标题 / 加粗 / 列表 / 引用 / 代码块 / 链接</div>
    </div>`;
  const footer = `
    ${!isNew ? `<button class="btn btn-danger" data-del style="margin-right:auto">${App.ICONS.trash}删除笔记</button>` : ""}
    <button class="btn" data-cancel>取消</button>
    <button class="btn btn-primary" data-save>${App.ICONS.check}保存</button>`;
  const m = App.UI.modal({ title: isNew ? "新建笔记" : "编辑笔记", body, footer, width: "wide" });

  let pinned = !!(note && note.pinned);
  const pinChip = m.body.querySelector("[data-pin]");
  pinChip.addEventListener("click", () => {
    pinned = !pinned;
    pinChip.classList.toggle("active", pinned);
    pinChip.dataset.on = pinned ? 1 : 0;
  });

  const save = async () => {
    const title = m.body.querySelector("[name=title]").value.trim();
    if (!title) { App.UI.toast("请填写笔记标题", "error"); return; }
    const data = {
      title,
      category: m.body.querySelector("[name=category]").value.trim() || "随笔",
      content: m.body.querySelector("[name=content]").value,
      pinned,
    };
    try {
      if (isNew) await App.DB.createNote(data);
      else await App.DB.updateNote(note.id, data);
      m.close();
      App.UI.toast(isNew ? "笔记已创建" : "笔记已更新");
      App.render();
    } catch (e) { App.UI.toast(e.message, "error"); }
  };

  m.foot.querySelector("[data-save]").addEventListener("click", save);
  m.foot.querySelector("[data-cancel]").addEventListener("click", () => m.close());
  if (!isNew) {
    m.foot.querySelector("[data-del]").addEventListener("click", async () => {
      const ok = await App.UI.confirm({ title: "删除笔记", text: `确定删除「${note.title}」吗？`, okText: "删除", danger: true });
      if (!ok) return;
      await App.DB.deleteNote(note.id);
      m.close();
      App.UI.toast("笔记已删除");
      App.render();
    });
  }
}

/* ---------- 时间日志弹窗 ---------- */
function openLogModal() {
  const S = App.DB.state;
  const taskOptions = [{ value: "", label: "未关联任务" }].concat(
    S.tasks.map((t) => ({ value: t.id, label: t.title.length > 28 ? t.title.slice(0, 28) + "…" : t.title }))
  );
  const body = `
    <div class="field"><label>关联任务</label>${App.UI.selectHtml("taskId", taskOptions, "")}</div>
    <div class="form-grid">
      <div class="field"><label>时长（分钟）<span class="req">*</span></label><input class="input" name="minutes" type="number" min="1" max="1440" value="30"></div>
      <div class="field"><label>日期</label><input class="input" name="date" type="date" value="${App.todayStr()}"></div>
    </div>
    <div class="field"><label>备注</label><input class="input" name="note" placeholder="这段时间做了什么？"></div>`;
  const footer = `<button class="btn" data-cancel>取消</button><button class="btn btn-primary" data-save>${App.ICONS.check}记录</button>`;
  const m = App.UI.modal({ title: "记录专注时间", body, footer, width: "narrow" });

  m.foot.querySelector("[data-save]").addEventListener("click", async () => {
    const minutes = parseInt(m.body.querySelector("[name=minutes]").value, 10);
    if (!minutes || minutes < 1) { App.UI.toast("请输入有效时长", "error"); return; }
    try {
      await App.DB.createTimeLog({
        taskId: m.body.querySelector("[name=taskId]").value || null,
        minutes,
        date: m.body.querySelector("[name=date]").value || App.todayStr(),
        note: m.body.querySelector("[name=note]").value.trim(),
      });
      m.close();
      App.UI.toast("已记录专注时间");
      App.render();
    } catch (e) { App.UI.toast(e.message, "error"); }
  });
  m.foot.querySelector("[data-cancel]").addEventListener("click", () => m.close());
}

window.openTaskModal = openTaskModal;
window.openProjectModal = openProjectModal;
window.openGoalModal = openGoalModal;
window.openNoteModal = openNoteModal;
window.openLogModal = openLogModal;
