"use strict";

Views.accounts = { title: "账号管理", view: (() => {
  const esc = App.escapeHtml;
  const isOwner = u => u.role === "owner";
  function render() {
    return `<div class="view account-index">
      <div class="page-head"><div><h2 class="page-title">账号管理</h2><div class="page-desc" data-overview></div></div>
        <button class="btn btn-primary" data-create>${App.ICONS.plus}新增账号</button></div>
      <div class="filter-bar">
        <input class="input" data-search type="search" placeholder="搜索账号、昵称或邮箱" aria-label="搜索账号">
        <select class="select" data-status aria-label="账号状态"><option value="all">全部状态</option><option value="on">使用中</option><option value="off">已停用</option></select>
      </div>
      <div class="card" data-accounts aria-live="polite">正在加载…</div>
    </div>`;
  }
  function row(u) {
    return `<div class="account-row" data-account="${esc(u.id)}">
      <div><strong>${esc(u.displayName)}</strong>${isOwner(u) ? ' <span class="tag tag-accent">超级管理员</span>' : ""}
        <div class="li-sub">${esc(u.username)}</div></div>
      <div>${esc(u.email || "未填写邮箱")}<div class="li-sub">注册于 ${App.dateStr(new Date(u.createdAt))}</div></div>
      <span class="tag ${u.disabled ? "tag-gray" : "tag-teal"}">${u.disabled ? "已停用" : "使用中"}</span>
      <div class="account-actions">${isOwner(u) ? '<button class="btn btn-sm" data-op="profile">个人设置</button>' : `
        <button class="btn btn-sm" data-op="edit">编辑</button>
        <button class="btn btn-sm" data-op="password">重置密码</button>
        <button class="btn btn-sm ${u.disabled ? "" : "btn-danger"}" data-op="toggle">${u.disabled ? "启用" : "停用"}</button>`}</div>
    </div>`;
  }
  function bind(el) {
    if (!App.DB.state.isAdmin) return;
    const list = el.querySelector("[data-accounts]");
    const search = el.querySelector("[data-search]");
    const status = el.querySelector("[data-status]");
    let accounts = [];
    function draw() {
      const keyword = search.value.trim().toLowerCase();
      list.innerHTML = accounts.filter(u => (status.value === "all" || u.disabled === (status.value === "off")) &&
        [u.username, u.displayName, u.email].some(v => v.toLowerCase().includes(keyword))).map(row).join("") ||
        '<p class="muted card-pad">没有符合条件的账号</p>';
    }
    async function load() {
      try {
        accounts = await App.API.get("/api/users");
        if (!list.isConnected) return;
        el.querySelector("[data-overview]").textContent = `共 ${accounts.length} 个账号 · ${accounts.filter(u => u.disabled).length} 个已停用`;
        draw();
      } catch (e) { list.textContent = e.message; }
    }
    async function save(u, data, modal) {
      try {
        if (u) await App.API.put(`/api/users/${u.id}`, { ...data, expectedRevision: u.revision });
        else await App.API.post("/api/users", data);
      } catch (e) {
        App.UI.toast(e.message, "error");
        if (e.status === 409) { await load(); if (e.stale) modal?.close(); }
        return;
      }
      modal?.close();
      App.UI.toast(data.newPassword ? "密码已重置" : u ? "账号已更新" : "账号已创建");
      await load();
      try { await App.DB.bootstrap(); } catch (e) { App.UI.toast(e.message, "error"); }
    }
    function edit(u, reset = false) {
      const title = reset ? "重置密码" : u ? "编辑账号" : "新增账号";
      const body = `<form data-editor>
        ${reset ? `<p>${esc(u.displayName)} · ${esc(u.username)}</p>` : `
          <div class="field"><label for="account-phone">${u ? "登录账号" : "手机号"}</label>
            <input class="input" id="account-phone" name="username" value="${esc(u?.username || "")}" placeholder="11 位手机号" type="tel" required autocomplete="off"></div>
          <div class="field"><label for="account-name">昵称</label><input class="input" id="account-name" name="displayName" value="${esc(u?.displayName || "")}" maxlength="24" required></div>
          ${u ? `<div class="field"><label for="account-email">邮箱</label><input class="input" id="account-email" name="email" type="email" maxlength="120" value="${esc(u.email)}"></div>` : ""}`}
        ${reset || !u ? `<div class="field"><label for="account-password">${reset ? "新密码" : "初始密码"}</label>
          <input class="input" id="account-password" name="${reset ? "newPassword" : "password"}" type="password" autocomplete="new-password" placeholder="至少 8 位" required minlength="8" maxlength="256"></div>` : ""}
        ${reset ? '<p class="hint">原登录会话和日历订阅链接将失效。</p>' : u ? '<p class="hint" data-impact hidden>更换登录账号会使原登录会话和日历订阅链接失效。</p>' : ""}
      </form>`;
      const m = App.UI.modal({ title, width: "narrow", body, footer: `<button class="btn" data-cancel>取消</button><button class="btn btn-primary" data-save>${reset ? "确认重置" : "保存"}</button>` });
      const form = m.body.querySelector("form"), submit = m.foot.querySelector("[data-save]");
      if (u && !reset) form.elements.username.oninput = e => {
        form.querySelector("[data-impact]").hidden = e.target.value === u.username;
      };
      m.foot.querySelector("[data-cancel]").onclick = () => m.close();
      submit.onclick = () => form.requestSubmit();
      form.onsubmit = async e => {
        e.preventDefault();
        if (submit.disabled) return;
        submit.disabled = true;
        try { await save(u, Object.fromEntries(new FormData(form)), m); }
        finally { submit.disabled = false; }
      };
    }
    search.oninput = status.onchange = draw;
    el.querySelector("[data-create]").onclick = () => edit(null);
    list.onclick = async e => {
      const button = e.target.closest("[data-op]");
      if (!button) return;
      const u = accounts.find(a => a.id === button.closest("[data-account]").dataset.account);
      if (!u) return;
      const op = button.dataset.op;
      if (op === "profile") return App.Router.go("settings");
      if (op !== "toggle") return edit(u, op === "password");
      const action = u.disabled ? "启用" : "停用";
      const ok = await App.UI.confirm({ title: action + "账号", okText: action, danger: !u.disabled,
        text: `确定${action}「${u.displayName}」吗？${u.disabled ? "" : "原登录会话和日历订阅链接将失效。"}` });
      if (ok) await save(u, { disabled: !u.disabled });
    };
    load();
  }
  return { render, bind };
})() };
