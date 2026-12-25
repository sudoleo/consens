// App.helperBar: the helpers of the run on the page (docs/connect.md,
// "Helpers"), in one place for as long as it goes on: a line at the top of the
// message field. Among the live lines of the chat they went up with every
// message that came in and slid down again. A click opens the list over the
// line, a row in it the helper (connect-helpers.js). It opens on that click
// alone and stays as it was left for as long as the tab lives.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const KEPT = "consensio.helperBar";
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

  let parts = null;
  let motion = null;
  let leaving = false;
  // The run on the page: { key, device, away, signature, helpers }
  let now = null;
  let open = false;
  try { open = sessionStorage.getItem(KEPT) === "open"; } catch (_) { /* closed then */ }

  function build() {
    const host = document.getElementById("helperBar");
    if (!host || parts?.host === host) return parts;
    const rows = App.connectHelpers.create();
    // Here they scroll instead of folding.
    rows._all = true;
    const list = element("div", "helper-bar-list", [rows]);
    list.id = "helperBarList";
    list.setAttribute("role", "group");
    list.setAttribute("aria-label", "Helpers");
    const marks = element("span", "helper-bar-marks"), words = element("span", "helper-bar-words"), doing = element("span", "helper-bar-doing");
    const sign = element("span", "helper-sign"), time = element("span", "helper-time"), chevron = element("span", "chevron");
    // The words say it already.
    const mood = element("span", "helper-bar-sign", [sign]);
    for (const node of [marks, mood, time, chevron]) node.setAttribute("aria-hidden", "true");
    for (const node of [words, doing, time]) node.dataset.i18nSkip = "";
    const line = element("button", "helper-bar-line", [marks, element("span", "helper-bar-copy", [words, mood, doing]), time, chevron]);
    line.type = "button";
    line.setAttribute("aria-controls", list.id);
    line.addEventListener("click", () => turn(!open));
    list.addEventListener("scroll", cut, { passive: true });
    // A question over the field or the keyboard leaves it less room (helpers.css).
    if (window.ResizeObserver) new ResizeObserver(() => { if (!list.hidden) cut(); }).observe(list);
    host.addEventListener("keydown", event => {
      // Not on to the page, where it stops the answer.
      if (event.key !== "Escape" || !open || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      line.focus({ preventScroll: true });
      turn(false);
    });
    host.replaceChildren(list, line);
    return parts = { host, list, rows, line, marks, words, sign, doing, time };
  }

  // --- Its height ----------------------------------------------------------------
  // It takes its room from the bottom of the page and never moves the text: what
  // it gives back, the chat holds as room under the words (chat-scroll.js letGo).
  // `change` puts it as it stays; the glide there is only drawn over that.
  function settle(change, { still = false } = {}) {
    const { host } = parts;
    const from = host.hidden ? 0 : host.getBoundingClientRect().height;
    motion?.cancel();
    motion = null;
    leaving = false;
    host.inert = false;
    if (App.chatScroll?.letGo) App.chatScroll.letGo(host, change); else change();
    const to = host.hidden ? 0 : host.getBoundingClientRect().height;
    if (!still && Math.abs(to - from) >= 1 && host.animate && !document.hidden && !App.motion?.reduced?.()) {
      const gone = host.hidden;
      leaving = gone;
      host.hidden = false;
      host.inert = gone;
      host.classList.add("is-moving");
      const own = motion = host.animate([{ height: `${from}px`, opacity: from ? 1 : 0 }, { height: `${to}px`, opacity: to ? 1 : 0 }],
        { duration: App.motion?.ms("state") ?? 200, easing: App.motion?.ease("out") || "ease-out" });
      own.onfinish = own.oncancel = () => {
        if (motion && motion !== own) return;
        host.classList.remove("is-moving");
        if (!motion) return;
        motion = null;
        if (leaving) { leaving = false; host.inert = false; host.hidden = true; }
        App.nativeChat?.sync();
      };
    }
    App.nativeChat?.sync();
  }

  // Where rows go on past an edge they fade out there.
  function cut() {
    const { list } = parts;
    list.classList.toggle("is-cut-top", list.scrollTop > 1);
    list.classList.toggle("is-cut-bottom", list.scrollHeight - list.clientHeight - list.scrollTop > 1);
  }

  function turn(value) {
    open = value;
    try { sessionStorage.setItem(KEPT, open ? "open" : "closed"); } catch (_) { /* for this page then */ }
    settle(unfold);
  }
  function unfold() {
    parts.line.setAttribute("aria-expanded", String(open));
    parts.list.hidden = !open;
    if (open) cut();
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

  function draw({ helpers, device, away }) {
    const makers = [...new Map(helpers.map(helper => [`${helper.plan} ${helper.family}`, helper]))].slice(0, MAKERS);
    const key = makers.map(([maker]) => maker).join("|");
    if (parts.marks.dataset.makers !== key) {
      parts.marks.dataset.makers = key;
      parts.marks.replaceChildren(...makers.map(([, helper]) => element("span", "helper-mark", App.connectHelpers.mark(helper.plan, helper.family))));
    }
    say(parts.words, sentence(helpers, away));
    const mood = helpers.some(helper => helper.waiting) && !away ? "asking"
      : helpers.some(works) ? "" : helpers.every(helper => helper.state === "done") ? "done" : "failed";
    App.connectHelpers.sign(parts.sign, mood);
    parts.sign.parentNode.hidden = !mood;
    App.connectHelpers.keepTime(parts.time, together(helpers, away), device);
    App.connectHelpers.update(parts.rows, away ? helpers.map(helper => (works(helper) ? { ...helper, away } : helper)) : helpers, device);
    follows(helpers, device, away);
    if (open && !parts.host.hidden) cut();
  }

  // `spec`: { key, device, events, running, away } of the run on the page, null
  // without one. `key` names the run: only within one does the line glide in
  // and out, another chat stands there as it is.
  function follow(spec) {
    const raw = spec?.running ? (spec.events || []).filter(item => item?.kind === "tool" && item.name === "delegate" && item.helpers?.length) : [];
    const same = Boolean(spec) && now?.key === spec.key;
    if (!raw.length) {
      if (now?.helpers || !same) leave(same);
      now = spec ? { key: spec.key } : null;
      return;
    }
    const away = spec.away === true, signature = JSON.stringify([away, spec.device, raw.map(item => item.helpers)]);
    if (same && now.signature === signature) return;
    const helpers = App.connectHelpers.once(raw.flatMap(item => App.connectHelpers.read(item.helpers)));
    if (!helpers.length || !build()) return;
    const stood = same && now.helpers;
    if (!same) { said.clear(); spoke = 0; }
    now = { key: spec.key, device: spec.device, away, signature, helpers };
    if (stood && (!open || stood.length === helpers.length)) { draw(now); return; }
    settle(() => { parts.host.hidden = false; draw(now); unfold(); }, { still: !same });
  }

  function leave(glides) {
    clearTimeout(waits);
    if (!parts || (parts.host.hidden && !leaving)) return;
    if (parts.host.contains(document.activeElement) && window.matchMedia?.("(hover: hover) and (pointer: fine)")?.matches) {
      document.getElementById("questionInput")?.focus({ preventScroll: true });
    }
    settle(() => { parts.host.hidden = true; }, { still: !glides });
  }

  App.helperBar = Object.freeze({ follow });
})();
