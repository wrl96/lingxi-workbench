"use strict";

function openEventModal(ev, defaults = {}) {
  const S = App.DB.state;
  const mine = !ev || ev.userId === S.user.id;
  const locked = ev?.projectId && S.projects.find(p => p.id === ev.projectId)?.status !== "active";
  const edit = mine && !locked;
  const remove = ev && !locked && (mine || S.isAdmin);
  const participants = ev?.participantIds || [];
  const participantsField = ev?.projectId ? "" : `<div class="field"><label>提醒人员（可选）</label>
    ${WorkflowUI.choose("participantIds", S.allUsers.filter(u => u.id !== S.user.id), participants)}</div>`;
  const body = edit ? `
    <div class="field"><label for="event-title">日程名称</label>
      <input class="input" id="event-title" name="title" maxlength="120" value="${escapeHtml(ev?.title || "")}" required></div>
    <div class="field"><label for="event-date">日期</label>
      <input class="input" type="date" id="event-date" name="date" required value="${escapeHtml(ev?.date || defaults.date || App.todayStr())}"></div>
    ${participantsField}
    <div class="field"><label for="event-note">备注</label>
      <textarea id="event-note" class="textarea" name="desc" maxlength="2000" rows="3">${escapeHtml(ev?.desc || "")}</textarea></div>` :
    `<section class="task-detail"><h3>${escapeHtml(ev.title)}</h3><p>${escapeHtml(ev.date)}</p>
      <dl><dt>发起人</dt><dd>${WorkflowUI.names([ev.userId])}</dd>
      <dt>提醒人员</dt><dd>${WorkflowUI.names(participants) || (ev.projectId ? "项目成员" : "个人日程")}</dd></dl>
      <p>${escapeHtml(ev.desc || "")}</p></section>`;
  const footer = `${remove ? '<button class="btn btn-danger" data-del style="margin-right:auto">删除日程</button>' : ""}
    <button class="btn" data-cancel>${edit ? "取消" : "关闭"}</button>
    ${edit ? '<button class="btn btn-primary" data-save>保存</button>' : ""}`;
  const m = App.UI.modal({ title: !ev ? "新建日程" : edit ? "编辑日程" : "日程详情", body, footer });
  const requestId = App.uid();
  m.foot.querySelector("[data-cancel]").onclick = () => m.close();
  async function persist(action, message) {
    const buttons = m.foot.querySelectorAll("button");
    buttons.forEach(b => b.disabled = true);
    try {
      await action();
      m.close();
      App.render();
      App.UI.toast(message);
    } catch (e) {
      if (e.stale || [403, 404].includes(e.status)) {
        m.close();
        try { await App.DB.bootstrap(); App.render(); } catch { /* keep original error */ }
      }
      App.UI.toast(e.message, "error");
    } finally { buttons.forEach(b => b.disabled = false); }
  }
  if (edit) m.foot.querySelector("[data-save]").onclick = () => {
    const title = m.body.querySelector("[name=title]").value.trim();
    const date = m.body.querySelector("[name=date]").value;
    if (!title || !date) return App.UI.toast("请填写日程名称和日期", "error");
    const data = { title, date, participantIds: WorkflowUI.selected(m.body, "participantIds"),
      desc: m.body.querySelector("[name=desc]").value.trim() };
    return persist(() => ev ? App.DB.events.update(ev.id, { ...data, expectedRevision: ev.revision ?? 0 }) :
      App.DB.events.create({ ...data, requestId }), ev ? "日程已更新" : "日程已创建");
  };
  if (remove) m.foot.querySelector("[data-del]").onclick = async () => {
    if (await App.UI.confirm({ title: "删除日程", text: `确定删除「${ev.title}」吗？`, okText: "删除", danger: true })) {
      await persist(() => App.DB.events.remove(ev.id), "日程已删除");
    }
  };
}

async function openSubscription() {
  let enabled;
  try { ({ enabled } = await App.API.get("/api/calendar/subscription")); }
  catch (err) { return App.UI.toast(err.message, "error"); }
  const m = App.UI.modal({ title: "订阅日历", width: "narrow",
    body: `<p>在手机日历的「添加订阅日历」中粘贴链接，即可同步任务到期日和日程。</p>
      <p class="hint mt-12">持有链接的人可以查看${App.DB.state.isAdmin ? "全员" : "你可见的"}任务、日程名称和日期。请勿转发。</p>
      <div class="field mt-12" data-result hidden><label for="feed-url">订阅地址（仅显示一次）</label>
        <input class="input" readonly id="feed-url"></div>`,
    footer: `<button class="btn btn-danger" data-revoke ${enabled ? "" : "hidden"}>停止订阅</button>
      <button class="btn" data-close>关闭</button>
      <button class="btn btn-primary" data-issue>${enabled ? "重置链接" : "生成链接"}</button>` });
  const issue = m.foot.querySelector("[data-issue]"), revoke = m.foot.querySelector("[data-revoke]");
  const input = m.body.querySelector("input");
  m.foot.querySelector("[data-close]").onclick = () => m.close();
  input.onclick = () => input.select();
  async function change(stop) {
    if (input.value && !stop) {
      input.select();
      try { await navigator.clipboard.writeText(input.value); App.UI.toast("已复制"); }
      catch { App.UI.toast("已选中链接，请手动复制"); }
      return;
    }
    if (enabled && !await App.UI.confirm({ title: stop ? "停止订阅" : "重置链接", text: "原订阅链接将立即失效。", okText: "确认", danger: true })) return;
    issue.disabled = revoke.disabled = true;
    try {
      if (stop) {
        await App.API.del("/api/calendar/subscription");
        m.close();
        App.UI.toast("已停止订阅");
      } else {
        const data = await App.API.post("/api/calendar/subscription", {});
        enabled = true;
        input.value = new URL(data.path, location.origin).href;
        m.body.querySelector("[data-result]").hidden = revoke.hidden = false;
        issue.textContent = "复制链接";
        input.select();
      }
    } catch (e) { App.UI.toast(e.message, "error"); }
    finally { issue.disabled = revoke.disabled = false; }
  }
  issue.onclick = () => change(false);
  revoke.onclick = () => change(true);
}

const calendarView = {
  year: new Date().getFullYear(), month: new Date().getMonth(),
  render(param) {
    if (param && this.route !== param && /^\d{4}-(0[1-9]|1[0-2])-\d{2}$/.test(param)) {
      this.year = Number(param.slice(0, 4));
      this.month = Number(param.slice(5, 7)) - 1;
    }
    this.route = param;
    const y = this.year, m = this.month;
    const prefix = `${y}-${String(m + 1).padStart(2, "0")}-`;
    const today = App.todayStr();
    const groups = new Map();
    const entries = Agenda.entries(App.DB.state).filter(a => a.date.startsWith(prefix));
    for (const entry of entries) {
      if (!groups.has(entry.date)) groups.set(entry.date, []);
      groups.get(entry.date).push(entry);
    }
    function item(entry, chip) {
      const { id, kind, title, done } = entry;
      return `<button type="button" class="${chip ? "cal-chip" : "agenda-item"} ${kind}${done ? " finished" : ""}" data-${kind}-id="${escapeHtml(id)}"
        title="${escapeHtml(title)}" aria-label="${escapeHtml(title)}">${chip ? "" : kind === "task" ? App.ICONS.task : App.ICONS.clock}<span>${escapeHtml(chip ? entry.shortTitle || title : title)}</span></button>`;
    }
    const dayLabels = ["日", "一", "二", "三", "四", "五", "六"];
    const offset = new Date(y, m, 1).getDay();
    let cells = dayLabels.map(d => `<div class="cal-week">${d}</div>`).join("") + "<div></div>".repeat(offset);
    for (let i = 1; i <= new Date(y, m + 1, 0).getDate(); i++) {
      const date = prefix + String(i).padStart(2, "0");
      const day = groups.get(date) || [];
      cells += `<div class="cal-cell${date === today ? " today" : ""}">
        <button type="button" class="cal-day" data-day="${date}" aria-label="${date} 新建日程">${i}</button>
        ${day.slice(0, 2).map(a => item(a, true)).join("")}
        ${day.length > 2 ? `<button class="cal-more" data-more="${date}">+${day.length - 2}</button>` : ""}
      </div>`;
    }
    const rows = Array.from(groups, ([date, day]) => `<section class="agenda-day" id="agenda-${date}" tabindex="-1">
      <h3 class="${today === date ? "today" : ""}">${Number(date.slice(-2))} 日 · 周${dayLabels[new Date(date + "T00:00:00").getDay()]}${today === date ? " · 今天" : ""}</h3>
      ${day.map(a => item(a, false)).join("")}</section>`).join("");
    return `<div class="view calendar-index">
      <div class="page-head"><h2 class="page-title">日历</h2>
        <div class="page-actions"><button class="btn" data-subscribe>${App.ICONS.link}订阅日历</button>
        <button class="btn btn-primary" data-new>${App.ICONS.plus}新建日程</button></div></div>
      <div class="calendar-layout">
        <div class="card month-card">
          <div class="month-nav"><strong>${y} 年 ${m + 1} 月</strong>
            <button class="btn btn-sm" data-step="0">今天</button>
            <button class="btn btn-sm" data-step="-1" aria-label="上月">${App.ICONS.chevronLeft}</button>
            <button class="btn btn-sm" data-step="1" aria-label="下月">${App.ICONS.chevronRight}</button></div>
          <div class="month-grid">${cells}</div>
        </div>
        <aside class="card agenda"><div class="month-nav"><strong>本月日程</strong><span class="small muted">${entries.length} 项</span></div>
          ${rows || '<p class="muted small">本月暂无日程和到期任务</p>'}</aside>
      </div></div>`;
  },
  bind(el) {
    el.querySelector("[data-subscribe]").onclick = openSubscription;
    el.querySelector("[data-new]").onclick = () => openEventModal(null, {
      date: new Date().getMonth() === this.month && new Date().getFullYear() === this.year ? App.todayStr() :
        App.dateStr(new Date(this.year, this.month, 1)) });
    el.querySelectorAll("[data-step]").forEach(b => b.onclick = () => {
      const step = +b.dataset.step;
      const date = step ? new Date(this.year, this.month + step, 1) : new Date();
      this.month = date.getMonth(); this.year = date.getFullYear(); App.render();
    });
    el.querySelectorAll("[data-day]").forEach(b => b.onclick = () => openEventModal(null, { date: b.dataset.day }));
    el.querySelectorAll("[data-more]").forEach(b => b.onclick = () => document.getElementById("agenda-" + b.dataset.more)?.focus());
    el.querySelectorAll("[data-task-id]").forEach(b => b.onclick = () => {
      const t = App.DB.state.tasks.find(t => t.id === b.dataset.taskId);
      if (t) openTaskModal(t);
    });
    el.querySelectorAll("[data-event-id]").forEach(b => b.onclick = () => {
      const e = App.DB.state.events.find(e => e.id === b.dataset.eventId);
      if (e) openEventModal(e);
    });
  },
};
