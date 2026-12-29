// App.helperBar: the helpers of the run on the page (docs/connect.md,
// "Helpers"), in one place for as long as it goes on: a line at the top of the
// message field (field-bar.js). A click opens the list over the line, a row in
// it the helper (connect-helpers.js).
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const MAKERS = 4;
  // What one of them does now ("Detailed progress") stands this long.
  const DWELL_MS = 1200;

  const element = (tag, className, parts = []) => {
    const node = Object.assign(document.createElement(tag), { className });
    node.append(...parts);
    return node;
  };
  function say(node, text) {
    if (node.textContent !== text) node.textContent = text;
  }
  const works = helper => helper.state === "queued" || helper.state === "running";

  // The list can be collapsed or inert. Keep one live region mounted even
  // before the first snapshot, which can already include a question.
  const status = element("span", "visually-hidden");
  status.id = "helperQuestionStatus";
  status.dataset.i18nSkip = "";
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");
  status.setAttribute("aria-atomic", "true");
  document.getElementById("helperBar")?.before(status);

  let parts = null;
  // The run on the page: { key, device, away, signature, helpers }
  let now = null;
  // Keep the choice across chat switches, but never hide a new assignment.
  const dismissed = new Map();

  function build() {
    const host = document.getElementById("helperBar");
    if (!host || parts?.host === host) return parts;
    if (!status.isConnected) host.before(status);
    const rows = App.connectHelpers.create();
    // Here they scroll instead of folding.
    rows._all = true;
    const marks = element("span", "helper-bar-marks"), words = element("span", "helper-bar-words"), doing = element("span", "helper-bar-doing");
    const sign = element("span", "helper-sign"), time = element("span", "helper-time");
    // The words say it already.
    const mood = element("span", "helper-bar-sign", [sign]);
    for (const node of [marks, mood, time]) node.setAttribute("aria-hidden", "true");
    for (const node of [words, doing, time]) node.dataset.i18nSkip = "";
    const bar = App.fieldBar.create(host, { id: "helperBarList", kept: "consensio.helperBar", label: "Helpers", rows,
      line: [marks, element("span", "helper-bar-copy", [words, mood, doing]), time] });
    const dismiss = element("button", "helper-bar-dismiss");
    dismiss.type = "button";
    dismiss.title = App.t("Hide finished helpers");
    dismiss.setAttribute("aria-label", dismiss.title);
    dismiss.innerHTML = '<svg aria-hidden="true" viewBox="0 0 16 16"><path d="m3 3 10 10M13 3 3 13"/></svg>';
    dismiss.addEventListener("click", () => {
      if (!now?.finished) return;
      dismissed.set(now.key, now.finished);
      now = { key: now.key, signature: now.signature };
      leave(true);
    });
    host.append(element("div", "helper-bar-controls", [bar.line, dismiss]));
    // The list precedes its button. Tab from the button would skip it.
    bar.line.addEventListener("click", event => {
      if (bar.open && !event.detail) {
        const asking = rows.querySelector('.helper-sign[data-state="asking"]')?.closest("button");
        (asking || rows.querySelector("button"))?.focus();
      }
    });
    return parts = { host, bar, rows, marks, words, sign, doing, time, dismiss };
  }

  // --- What it says ----------------------------------------------------------------

  function sentence(helpers, away) {
    const count = helpers.length, one = count === 1;
    const busy = helpers.filter(works).length, done = helpers.filter(helper => helper.state === "done").length;
    const asking = helpers.filter(helper => helper.waiting).length;
    if (away && busy) return one ? App.t("1 helper · no connection") : App.t("{count} helpers · no connection", { count });
    if (asking) return asking === 1 ? App.t("A helper is waiting for you") : App.t("{count} helpers are waiting for you", { count: asking });
    if (done === count) return one ? App.t("1 helper done") : App.t("{count} helpers done", { count });
    if (done) return App.t("{done} of {total} done", { done, total: count });
    if (busy) return busy === 1 ? App.t("1 helper working") : App.t("{count} helpers working", { count: busy });
    return one ? App.t("1 helper didn’t finish") : App.t("{count} helpers didn’t finish", { count });
  }

  // All of them as one: at work since the first began, until the last was done.
  function together(helpers, away) {
    const begun = helpers.filter(helper => helper.since && helper.state !== "queued"), busy = helpers.some(works);
    return { state: !begun.length || (away && busy) ? "queued" : busy ? "running" : "done",
      since: Math.min(...begun.map(helper => helper.since)), ended: Math.max(...begun.map(helper => helper.ended)) };
  }

  const said = new Map();
  let spoke = 0, waits = 0;
  // Of those at work the one whose words are the newest.
  function newest(helpers, device) {
    let found = "";
    for (const helper of helpers) {
      const words = App.connectHelpers.line(helper, device);
      if (words && words !== said.get(helper.id) && helper.state === "running") found = `${helper.title || helper.label}: ${words}`;
      said.set(helper.id, words);
    }
    return found;
  }
  function follows(helpers, device, away) {
    clearTimeout(waits);
    if (away || !App.userSettings?.get?.("detailed_progress") || !helpers.some(works)) { said.clear(); spoke = 0; say(parts.doing, ""); return; }
    const wait = spoke + DWELL_MS - Date.now();
    if (wait > 0) { waits = setTimeout(() => { if (now) follows(now.helpers, now.device, now.away); }, wait); return; }
    const words = newest(helpers, device);
    if (!words) return;
    spoke = Date.now();
    say(parts.doing, words);
  }

  // The parent stream carries a waiting flag, not the question itself.
  // The open helper has its own alert with the full question.
  let waiting = new Map();
  function questions(helpers, device, away) {
    if (away) { say(status, ""); return; }
    const asked = helpers.filter(helper => helper.waiting);
    const fresh = asked.filter(helper => waiting.get(helper.id) !== helper.request && !App.helperWindow?.reading?.(helper, device));
    if (fresh.length) {
      const [first] = fresh;
      const name = first.title || first.label;
      status.textContent = fresh.length === 1 && name ? App.t("{helper} has a question", { helper: name }) : sentence(fresh, false);
    } else if (asked.length !== waiting.size || asked.some(helper => waiting.get(helper.id) !== helper.request)) say(status, "");
    waiting = new Map(asked.map(helper => [helper.id, helper.request]));
  }

  function draw({ helpers, device, away, finished }) {
    parts.dismiss.hidden = !finished;
    const makers = [...new Map(helpers.map(helper => [`${helper.plan} ${helper.family}`, helper]))].slice(0, MAKERS);
    const key = makers.map(([maker]) => maker).join("|");
    if (parts.marks.dataset.makers !== key) {
      parts.marks.dataset.makers = key;
      parts.marks.replaceChildren(...makers.map(([, helper]) => element("span", "helper-mark", App.connectHelpers.mark(helper.plan, helper.family))));
    }
    say(parts.words, sentence(helpers, away));
    questions(helpers, device, away);
    const mood = helpers.some(helper => helper.waiting) && !away ? "asking"
      : helpers.some(works) ? "" : helpers.every(helper => helper.state === "done") ? "done" : "failed";
    App.connectHelpers.sign(parts.sign, mood);
    parts.sign.parentNode.hidden = !mood;
    App.connectHelpers.keepTime(parts.time, together(helpers, away), device);
    App.connectHelpers.update(parts.rows, away ? helpers.map(helper => (works(helper) ? { ...helper, away } : helper)) : helpers, device);
    follows(helpers, device, away);
    parts.bar.drawn();
  }

  // `spec`: { key, device, events, running, away } of the run on the page, null
  // without one. `key` names the run: only within one does the line glide in
  // and out, another chat stands there as it is.
  function follow(spec) {
    const raw = spec?.running ? (spec.events || []).filter(item => item?.kind === "tool" && item.name === "delegate" && item.helpers?.length) : [];
    const same = Boolean(spec) && now?.key === spec.key;
    if (!raw.length) {
      if (spec && !spec.running) dismissed.delete(spec.key);
      if (now?.helpers || !same) leave(same);
      now = spec ? { key: spec.key } : null;
      return;
    }
    const away = spec.away === true, signature = JSON.stringify([away, spec.device, raw.map(item => item.helpers)]);
    if (same && now.signature === signature) return;
    const helpers = App.connectHelpers.once(raw.flatMap(item => App.connectHelpers.read(item.helpers)));
    if (!helpers.length || !build()) return;
    const finished = !helpers.some(works) && JSON.stringify(helpers.map(({ id, request, state }) => [id, request, state]));
    if (finished && dismissed.get(spec.key) === finished) {
      if (now?.helpers) leave(same);
      now = { key: spec.key, signature };
      return;
    }
    dismissed.delete(spec.key);
    const stood = same && now.helpers;
    if (!same) { said.clear(); spoke = 0; waiting.clear(); say(status, ""); }
    now = { key: spec.key, device: spec.device, away, signature, helpers, finished };
    if (stood && (!parts.bar.open || stood.length === helpers.length)) { draw(now); return; }
    parts.bar.show(() => draw(now), { still: !same });
  }

  function leave(glides) {
    waiting.clear();
    say(status, "");
    clearTimeout(waits);
    parts?.bar.leave(!glides);
  }

  function visibleRows() {
    if (!now?.helpers || parts.host.hidden || parts.host.inert) return null;
    const { bar, words, doing, time, sign, rows, dismiss } = parts;
    return { open: bar.open, toggle: bar.line, dismiss: now.finished ? dismiss : null,
      words, doing, time, sign, rows: now.helpers.map(item => rows._rows.get(item.id)) };
  }

  App.helperBar = Object.freeze({ follow, visibleRows });
})();
