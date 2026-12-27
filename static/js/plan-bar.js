// App.planBar: the plan of the run on the page (update_plan, or the list Claude
// Code and Codex keep), in one place for as long as it goes on: a line at the
// top of the message field with the step at work (field-bar.js), and over it all
// of them after a click. In the history the plan stands once, where it was made
// (agent-activity.js).
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const LIST = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7.2l1.7 1.7L8.8 5.6M12.5 7.3H20M4 16.2l1.7 1.7 3.1-3.3M12.5 16.3H20"/></svg>';

  let parts = null;
  // The run on the page: { key, count }, `count` steps in the plan that stands there.
  let now = null;

  function span(className, skip = false) {
    const node = document.createElement("span");
    node.className = className;
    if (skip) { node.translate = false; node.dataset.i18nSkip = ""; }
    return node;
  }

  function build() {
    const host = document.getElementById("planBar");
    if (!host || parts?.host === host) return parts;
    const plan = App.agentActivity.planList();
    const mark = span("plan-bar-mark"), words = span("helper-bar-words plan-bar-words", true), count = span("plan-bar-count", true);
    mark.innerHTML = LIST;
    mark.setAttribute("aria-hidden", "true");
    const bar = App.fieldBar.create(host, { id: "planBarList", kept: "consensio.planBar", label: "Plan", rows: plan.list, line: [mark, words, count] });
    return parts = { host, bar, plan, words, count };
  }

  function draw({ items, working }) {
    const { bar, plan, words, count, host } = parts;
    const step = items.find(item => item.status === "in_progress") || items.find(item => item.status !== "completed");
    const done = items.filter(item => item.status === "completed").length;
    plan.update(items);
    const text = step ? String(step.content || "").slice(0, 200) : App.t("Every step is done");
    if (words.textContent !== text) words.textContent = text;
    const sum = `${done} / ${items.length}`;
    if (count.textContent !== sum) count.textContent = sum;
    bar.line.setAttribute("aria-label", `${App.t("Plan · {done} of {total} done", { done, total: items.length })}. ${text}`);
    host.classList.toggle("is-working", working);
    bar.drawn();
  }

  // `spec`: { key, events, running, waiting } of the run on the page, null
  // without one. `key` names the run: only within one does the line glide in and
  // out, another chat's stands there as it is.
  function follow(spec) {
    const plan = spec?.running ? App.agentActivity.planOf(spec.events || []) : null;
    const same = Boolean(spec) && now?.key === spec.key;
    if (!plan) {
      if (now?.count || !same) parts?.bar.leave(!same);
      now = spec ? { key: spec.key, count: 0 } : null;
      return;
    }
    if (!build()) return;
    const items = plan.items.slice(0, 20), stood = same && now.count;
    const shown = { items, working: !spec.waiting };
    now = { key: spec.key, count: items.length };
    if (stood && (!parts.bar.open || stood === items.length)) draw(shown);
    else parts.bar.show(() => draw(shown), { still: !same });
  }

  App.planBar = Object.freeze({ follow });
})();
