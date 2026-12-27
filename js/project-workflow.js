"use strict";

const ProjectUI = (() => {
  const esc = App.escapeHtml;
  const statuses = { active: "进行中", review: "待总验收", closed: "已关闭", archived: "已存档" };
  const actions = {
    close: { label: "关闭项目", result: "已关闭项目" },
    reopen: { label: "重新打开项目", result: "已重新打开项目" },
    submit: { label: "提交总验收", result: "已提交总验收", field: "交付说明" },
    reject: { label: "退回修改", result: "总验收已退回", field: "退回原因" },
    approve: { label: "验收并存档", result: "总验收通过，项目已存档", field: "验收意见" },
  };
  const datetime = time => new Date(time).toLocaleString("zh-CN", { hour12: false });
  const button = (action, primary = false) =>
    `<button class="btn btn-sm ${primary ? "btn-primary" : ""}" data-project-action="${action}">${actions[action].label}</button>`;
  function badge(p) {
    const tone = { active: "gray", review: "accent", closed: "warning", archived: "teal" };
    const label = p.status === "archived" && !p.acceptance ? "历史归档" :
      p.permissions.review ? "待我总验收" : statuses[p.status];
    return `<span class="tag tag-${tone[p.status]}">${label}</span>`;
  }
  function entryText(entry) {
    return `<div class="project-entry"><div>${WorkflowUI.names([entry.userId])} · ${actions[entry.action].result}
      <time>${datetime(entry.createdAt)}</time></div>${entry.content ? `<p>${esc(entry.content)}</p>` : ""}</div>`;
  }
  function tools(p) {
    const rights = p.permissions;
    return `<div class="project-tools">
      <button class="btn btn-sm" data-back>${App.ICONS.chevronLeft}全部项目</button>
      ${rights.edit ? `<button class="btn btn-sm" data-project-edit>${App.ICONS.edit}编辑项目</button>` : ""}
      ${rights.close ? button("close") : ""}${rights.reopen ? button("reopen") : ""}
    </div>`;
  }
  function progress(p) {
    const tasks = App.DB.state.tasks.filter(t => t.projectId === p.id);
    const passed = tasks.filter(t => t.colId === "col_done").length;
    const history = p.history || [];
    const latest = history.at(-1);
    let detail = "";
    let buttons = "";
    if (p.status === "active") {
      const lastReview = history.findLast(item => item.action === "reject" || item.action === "submit");
      if (lastReview?.action === "reject") detail = entryText(lastReview);
      if (p.permissions.submit && tasks.length && tasks.length === passed) {
        buttons = WorkflowUI.memberIds(p.id, "cc").length ? button("submit", true) :
          '<button class="btn btn-sm" data-project-edit>设置项目抄送人</button>';
      }
    } else if (p.status === "review") {
      detail = entryText(p.submission);
      if (p.permissions.review) buttons = button("reject") + button("approve", true);
    } else if (p.acceptance) {
      detail = entryText(p.acceptance);
    } else if (p.status === "closed" && latest) {
      detail = entryText(latest);
    }
    const title = p.status === "closed" ? "项目已暂停" : p.status === "archived" && !p.acceptance ? "历史归档" : "项目总验收";
    return `<section class="project-review" aria-label="${title}">
      <div class="project-review-line"><strong>${title}</strong>
        <span>${tasks.length ? `${passed} / ${tasks.length} 项任务已验收` : "暂无任务"}</span>
        ${buttons ? `<div class="project-tools">${buttons}</div>` : ""}
      </div>
      ${detail}
      ${history.length ? `<details><summary>项目记录（${history.length}）</summary>
        ${history.slice().reverse().map(entryText).join("")}</details>` : ""}
    </section>`;
  }

  function act(p, action) {
    const { label, result, field } = actions[action];
    const total = App.DB.state.tasks.filter(t => t.projectId === p.id).length;
    const note = {
      close: "关闭后暂停项目操作，可重新打开。",
      reopen: p.submission ? "重新打开后继续总验收。" : "重新打开后可继续安排任务。",
      submit: `全部 ${total} 项任务已验收，提交后由项目抄送人确认。`,
      reject: "退回给项目负责人修改。",
      approve: `全部 ${total} 项任务已验收，存档后项目只读。`,
    }[action];
    const m = App.UI.modal({ title: label, width: "narrow",
      body: `<strong class="project-name">${esc(p.name)}</strong><p class="project-action-note">${note}</p>
        ${field ? `<div class="field"><label for="project-note">${field}${action === "reject" ? "（必填）" : "（选填）"}</label>
        <textarea class="textarea" id="project-note" maxlength="2000" rows="3"></textarea></div>` : ""}`,
      footer: `<button class="btn" data-cancel>取消</button><button class="btn btn-primary" data-confirm>${label}</button>`,
    });
    m.foot.querySelector("[data-cancel]").addEventListener("click", () => m.close());
    m.foot.querySelector("[data-confirm]").addEventListener("click", async event => {
      const submit = event.currentTarget;
      const input = m.body.querySelector("textarea");
      const content = input?.value.trim() || "";
      if (action === "reject" && !content) {
        input.focus();
        return App.UI.toast("请填写退回原因", "error");
      }
      submit.disabled = true;
      try {
        await App.API.post(`/api/projects/${p.id}/transition`, { action, content, expectedRevision: p.revision ?? 0 });
      } catch (err) {
        submit.disabled = false;
        if (err.status === 403 || err.status === 409) {
          m.close();
          try { await App.DB.bootstrap(); App.render(); } catch { /* 仍显示服务器返回的操作结果。 */ }
        }
        return App.UI.toast(err.message, "error");
      }
      m.close();
      try { await App.DB.bootstrap(); App.render(); App.UI.toast(result); }
      catch { App.UI.toast(result + "，请刷新页面", "error"); }
    });
  }
  function bind(el, p) {
    el.querySelectorAll("[data-project-edit]").forEach(b => b.addEventListener("click", () => openProjectModal(p)));
    el.querySelectorAll("[data-project-action]").forEach(b => b.addEventListener("click", () => act(p, b.dataset.projectAction)));
  }
  return { statuses, badge, tools, progress, bind };
})();
