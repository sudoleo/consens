// App.connectWhole: one of the user's plans reads all a branch brings along at
// once (docs/connect.md, "Die ganze Änderung prüfen"). The click, how far it
// is and what it did not read; its notes stand among those of the answers
// (connect-git.js). The computer checks and keeps the result: this page only
// asks, and looks now and then whether it is over.
//
//   read(raw)                 what the computer says of a check
//   part(view, one, tools)    its lines in the level of the branch
//   follow(view, one, done)   calls `done` once a running one is over
//   key(view, one)            what else those lines depend on
//   news(one)                 words about one that ended unseen, or ""
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const t = (text, vars) => App.t(text, vars);
  const LOOK_MS = 3000;
  const WHY = { room: "No room left", large: "Too large", no_text: "Not text", keys: "Can hold keys" };
  const STATES = ["running", "succeeded", "partial", "failed", "cancelled"];
  // Asked for on this page, until somebody saw how it ended.
  const mine = new Set();
  const refused = new Map();
  let timer = 0;

  const words = (value, most = 200) => (typeof value === "string" ? value.slice(0, most) : "");
  const number = value => (Number.isSafeInteger(value) && value > 0 ? value : 0);
  const counted = (count, one, many, vars = {}) => (count === 1 ? t(one, vars) : t(many, { count: App.format?.number?.(count) ?? count, ...vars }));

  function read(raw) {
    if (!raw || !STATES.includes(raw.status) || !words(raw.request)) return null;
    const files = value => (Array.isArray(value) ? value : []).slice(0, 60);
    return { status: raw.status, request: words(raw.request, 128), chat: /^[0-9a-f]{32}$/.test(raw.chat) ? raw.chat : "", by: Object.values(App.connect.PROVIDERS).find(({ maker }) => maker === raw.by)?.name || words(raw.by, 40), read: number(raw.read), total: number(raw.total), changed: number(raw.changed),
      left: files(raw.left).filter(one => words(one?.path, 1000)).map(one => ({ path: words(one.path, 1000), why: Object.hasOwn(WHY, one.why) ? one.why : "room" })), part: files(raw.part).filter(one => words(one, 1000)),
      failure: raw.failure ? { code: words(raw.failure.code, 40), at: Date.parse(raw.failure.resets_at) || 0 } : null };
  }

  // What else its lines depend on.
  const key = (view, one) => [refused.get(`${view.chat} ${one.folder}`), one.total > 0, reviewer(view)];

  const over = whole => ["succeeded", "partial"].includes(whole?.status);

  // Who would read it: whoever checks the answers, else the plan that did not
  // write the last one. consens' own models never get to see a project.
  function reviewer(view) {
    const { connect, planChecker } = App;
    const device = connect.devices().find(item => item.id === view.device);
    if (!device || !connect.depths().includes("work")) return null;
    const writer = connect.author(view.chat) || "claude", choice = planChecker?.source?.(), other = connect.otherPlan(writer);
    const plans = (choice === "same" ? [writer] : choice === "other" ? [other] : [other, writer]).filter(plan => connect.allowed().includes(plan));
    const plan = plans.find(id => !connect.blocked(device, id) && planChecker.modelOf(device, id));
    if (plan) return { plan, name: connect.PROVIDERS[plan].name, model: planChecker.modelOf(device, plan) };
    const why = plans.map(id => connect.blocked(device, id)).find(one => one?.kind === "limited");
    return why ? { why: why.words } : null;
  }

  function failureWords({ code, at }, name) {
    if (code === "limit_reached") return at > Date.now() ? t("{provider} can check again from {time}.", { provider: name, time: App.format.upcoming(at) }) : t("Your {provider} plan is used up for now.", { provider: name });
    if (code === "busy" || code === "provider_busy") return t("There is too much going on right now. Try again in a moment.");
    if (code === "interrupted" || code === "device_offline") return t("The check was interrupted.");
    return code === "cancelled" ? "" : t("The check didn’t work.");
  }

  function part(view, one, { ask, action, line, element, given, again, draw }) {
    const { whole } = one.review;
    const key = `${view.chat} ${one.folder}`;
    if (whole?.status === "running") {
      const stop = action(t("Stop"), () => { stop.setAttribute("aria-disabled", "true"); App.connect.ask(view.device, "POST", `/agent/chats/${whole.chat}/requests/${encodeURIComponent(whole.request)}/stop`, {}).catch(() => {}).then(again); });
      const said = line(t("{provider} is checking the whole change…", { provider: whole.by }));
      said.prepend(Object.assign(element("span", "connect-spin"), { ariaHidden: "true" }));
      return [element("div", "git-review-head", [said, stop])];
    }
    if (whole) mine.delete(whole.request);
    const parts = [];
    if (over(whole)) {
      parts.push(line([t("Whole change checked by {provider}", { provider: whole.by }), whole.changed ? counted(whole.changed, "1 file changed since", "{count} files changed since") : ""].filter(Boolean).join(" · ")));
      const rows = [...whole.left.map(({ path, why }) => [path, t(WHY[why])]), ...whole.part.map(path => [path, t("Partly read")])];
      if (rows.length) {
        const list = given(element("ul", "git-commits", rows.map(([path, why]) => element("li", "", [Object.assign(element("span", "", [path]), { title: path }), element("small", "", [why])]))));
        const fold = element("details", "git-fold", [given(element("summary", "git-line", [element("span", "", [whole.left.length ? t("{read} of {total} files read", { read: whole.read, total: whole.total }) : counted(whole.part.length, "1 file only partly read", "{count} files only partly read")]), element("span", "chevron")])), list]);
        fold.querySelector(".chevron").setAttribute("aria-hidden", "true");
        parts.push(fold);
      }
    }
    const who = view.running || !one.total || (over(whole) && !whole.changed) ? null : reviewer(view);
    const trouble = refused.get(key) || (whole?.failure ? failureWords(whole.failure, whole.by) : "");
    if (trouble) parts.push(line(trouble));
    if (who?.why && !trouble) parts.push(line(who.why));
    if (!who?.plan) return parts;
    const press = action(over(whole) ? t("Have {provider} check it again", { provider: who.name }) : t("Have {provider} check the whole change", { provider: who.name }), () => start(view, one, who, { ask, key, again, draw, press }));
    parts.push(press);
    if (!over(whole)) parts.push(line(t("{provider} reads the changed lines and what your chats in this project say about them. This counts towards the limit of your plan.", { provider: who.name }), "git-from"));
    return parts;
  }

  async function start(view, one, who, { ask, key, again, draw, press }) {
    if (press.getAttribute("aria-disabled")) return;
    press.setAttribute("aria-disabled", "true");
    const sign_in = App.connect.signIn?.(view.device);
    const request = crypto.randomUUID(), own = App.userSettings?.get?.("reviewer_instructions");
    refused.delete(key);
    try {
      if (!await App.aiConsent.ensure({ certain: true })) return;
      mine.add(request);
      await ask("/review", { sign_in, repository: one.folder, model_id: who.model, client_request_id: request, ...(own ? { reviewer_instructions: own } : {}) });
    } catch (error) {
      // Without a word from there it may have begun: looking again tells.
      if (error?.code) {
        mine.delete(request);
        if (error.code !== "changes_gone") refused.set(key, App.connectAccess?.unproven(view.device, error.code) || failureWords({ code: error.code, at: 0 }, who.name));
      }
    } finally {
      press.removeAttribute("aria-disabled");
      draw();
      again();
    }
  }

  function follow(view, repositories, done) {
    clearTimeout(timer);
    const whole = repositories.map(one => one.review.whole).find(one => one?.status === "running");
    if (!whole) return;
    timer = setTimeout(async () => {
      if (!document.hidden) {
        const live = await App.connect.ask(view.device, "GET", `/agent/chats/${whole.chat}/live?request_id=${encodeURIComponent(whole.request)}&after=0`).catch(() => null);
        if (live && (live.done || !live.known)) { done(); return; }
      }
      follow(view, repositories, done);
    }, LOOK_MS);
  }

  function news({ review }) {
    const { whole, total } = review;
    if (!whole || !mine.has(whole.request) || whole.status === "running" || whole.status === "cancelled") return "";
    return over(whole) ? [t("Whole change checked"), total ? counted(total, "1 note open", "{count} notes open") : t("No open notes")].join(" · ") : t("The check didn’t work.");
  }

  window.addEventListener("consensio:auth-state", () => { clearTimeout(timer); });
  App.connectWhole = Object.freeze({ read, part, key, follow, news, over });
})();
