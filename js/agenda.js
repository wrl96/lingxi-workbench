"use strict";

// The browser and subscribed calendars use the same due dates and visibility input.
const Agenda = (() => {
  function ordered(task) {
    const due = s => s.dueDate || task.dueDate || "9999-99-99";
    return (task.subtasks || []).slice().sort((a, b) =>
      Number(!!a.done) - Number(!!b.done) || due(a).localeCompare(due(b)));
  }
  function entries({ projects, tasks, events }) {
    const names = new Map(projects.map(p => [p.id, p.name]));
    const items = events.map(e => ({
      id: e.id, key: "event:" + e.id, kind: "event", title: e.title, date: e.date, updated: e.updatedAt || e.createdAt,
    }));
    for (const t of tasks) {
      const name = t.projectId ? names.get(t.projectId) || "抄送任务" : "个人任务";
      const parts = t.subtasks?.length ? t.subtasks : [null];
      parts.forEach((sub, i) => {
        const date = sub?.dueDate || t.dueDate;
        if (!date) return;
        items.push({
          key: `task:${t.id}${sub ? ":" + (sub.id || i) : ""}`, id: t.id, kind: "task", date,
          title: [name, t.title, sub?.title].filter(Boolean).join(" - "),
          done: t.colId === "col_done" || !!sub?.done, updated: t.updatedAt || t.createdAt,
        });
      });
    }
    return items.filter(a => /^\d{4}-\d{2}-\d{2}$/.test(a.date)).sort((a, b) =>
      a.date.localeCompare(b.date) || a.title.localeCompare(b.title, "zh-CN"));
  }
  return { ordered, entries };
})();
if (typeof module !== "undefined") module.exports = Agenda;
