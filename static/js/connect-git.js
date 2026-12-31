// App.connectGit: how the project of a chat on the user's computer stands in Git
// (docs/connect.md, "Stand des Projekts"): its branch beside the one it goes
// into, the pull request with its checks, how far the reviewers have read all
// of it, and every changed file. The computer remembers which pull request to
// compare against. Changes to the repository go to the chat's AI as a message.
//
//   follow(view)  connect-panel.js: the chat on the page, whenever its answer
//                 ended or somebody looks at the panel
//   rows(view)    its lines in the panel, {waits, work}, or null for none
//   give(marks)   notes of the reviewers go to the AI of the chat
//   of(turn)      what they say about the files of one answer, wherever its difference stands:
//                 {key, has(path), under(box, path)}, null for nothing. Settled ones are not among them
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const t = (text, vars) => App.t(text, vars);
  const NS = "http://www.w3.org/2000/svg";
  const PULL = "M7 8v8M17 16v-5a3 3 0 0 0-3-3h-3M13.5 5.5 11 8l2.5 2.5M9 6a2 2 0 1 1-4 0 2 2 0 0 1 4 0ZM9 18a2 2 0 1 1-4 0 2 2 0 0 1 4 0ZM19 18a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z";
  // Checks take minutes: looked after while somebody has the chat on the screen.
  const AGAIN_MS = 40_000;
  const FRESH_MS = 10_000;
  const KINDS = { wrong: "Wrong", doubtful: "Doubtful", incomplete: "Incomplete" };
  // chat id -> { of, repositories, at, asking, timer }
  const chats = new Map();
  // Failed checks somebody has looked at: repository, pull request and commit.
  const seen = new Set();
  let now = null;
  let unable = false;
  // The open level: { chat, repository, body, parts }
  let level = null;

  const words = (value, most = 300) => (typeof value === "string" ? value.slice(0, most) : "");
  const number = value => (Number.isSafeInteger(value) && value > 0 ? value : 0);
  const list = value => (Array.isArray(value) ? value.filter(item => item && typeof item === "object") : []);
  const counted = (count, one, many, vars = {}) => (count === 1 ? t(one, vars) : t(many, { count: App.format?.number?.(count) ?? count, ...vars }));
  const element = (tag, className, parts = []) => {
    const node = Object.assign(document.createElement(tag), { className });
    node.append(...parts);
    return node;
  };
  // Names, titles and notes are never looked up as page text.
  function given(node) {
    node.translate = false;
    node.setAttribute("data-i18n-skip", "");
    return node;
  }
  function glyph() {
    const svg = document.createElementNS(NS, "svg"), path = document.createElementNS(NS, "path");
    for (const [name, value] of Object.entries({ viewBox: "0 0 24 24", "aria-hidden": "true", class: "connect-panel-glyph" })) svg.setAttribute(name, value);
    path.setAttribute("d", PULL);
    svg.append(path);
    return svg;
  }

  // --- What the computer says ----------------------------------------------------------
  // Believed as little as everything else that comes from there.

  function link(value) {
    try { const url = new URL(words(value, 600)); return url.protocol === "https:" && !url.username ? url.href : ""; } catch (_) { return ""; }
  }
  function readPull(raw) {
    if (!raw || !number(raw.number) || !link(raw.url)) return null;
    const checks = raw.checks || {};
    return { number: raw.number, title: words(raw.title), url: link(raw.url), state: ["open", "merged", "closed"].includes(raw.state) ? raw.state : "closed", into: words(raw.into), commit: words(raw.commit, 40),
      draft: raw.draft === true, conflict: raw.conflict === true, review: words(raw.review, 20),
      checks: { total: number(checks.reported ?? checks.total), open: number(checks.open), failed: number(checks.failed), cancelled: number(checks.cancelled), unclear: number(checks.unclear), approval: number(checks.approval),
        // Older computers counted cancelled checks just like successful ones.
        passed: !checks.approval && checks.cancelled === 0 && checks.unclear === 0 && checks.open === 0 && checks.failed === 0,
        names: list(checks.names).slice(0, 10).map(one => ({ name: words(one.name, 120), url: link(one.url), job: typeof one.job === "string" && /^[0-9a-f]{64}$/.test(one.job) ? one.job : "" })) } };
  }
  const freshness = raw => ({ stale: raw.stale === true, checkedAt: number(raw.checkedAt) <= 8.64e15 ? number(raw.checkedAt) : 0 });
  const lastKnown = one => one.checkedAt ? t("Last known status from {time}", { time: App.format.dateTime(one.checkedAt) }) : t("Couldn’t refresh the pull request.");
  function readPulls(raw) {
    const choices = list(raw?.choices).slice(0, 100).map(one => ({ number: number(one.number), into: words(one.into) }))
      .filter(one => one.number && one.into);
    return { pull: readPull(raw), choices };
  }
  function readRepository(raw) {
    const basisChanged = raw.basisChanged === true;
    if (basisChanged) raw = { folder: raw.folder };
    const review = raw.review || {};
    return { folder: words(raw.folder), basisChanged, basis: words(raw.basis, 64), unknown: raw.unknown === true, unreadable: raw.unreadable === true, commit: words(raw.commit, 64), branch: words(raw.branch), into: words(raw.into), main: raw.main === true, ahead: number(raw.ahead), behind: number(raw.behind),
      pushed: Number.isSafeInteger(raw.unpushed), unpushed: number(raw.unpushed), remote: raw.remote === true, asks: raw.asks === true, open: number(raw.open), total: number(raw.total),
      commits: list(raw.commits).slice(0, 30).map(one => ({ id: words(one.id, 40), title: words(one.title) })), ...readPulls(raw.pull), ...freshness(raw), looking: raw.asks === true && !raw.pull, fixing: App.connectFix.read(raw.fixing),
      files: list(raw.files).slice(0, 300).filter(one => words(one.path, 1000) && ["added", "changed", "deleted"].includes(one.kind)).map(one => ({ path: words(one.path, 1000), from: words(one.from, 1000), kind: one.kind,
        added: number(one.added), removed: number(one.removed), lines: one.lines === true, missing: one.missing === true, seen: words(one.seen, 64), uncommitted: one.open === true, clash: one.clash === true })),
      review: { answers: number(review.answers), checked: number(review.checked), total: number(review.total), open: list(review.open).slice(0, 60).filter(one => words(one.note)).map(readMark), whole: App.connectWhole.read(review.whole) } };
  }
  function readMark(raw) { return { kind: Object.hasOwn(KINDS, raw.kind) ? raw.kind : "doubtful", note: words(raw.note, 1000), model: words(raw.model, 80), file: words(raw.file, 1000), line: number(raw.line),
    code: words(raw.code, 500), before: raw.before === true, title: words(raw.title, 200) }; }

  // --- Asking it ---------------------------------------------------------------------

  const partsOf = chat => App.connect.chat(chat);
  const ask = (chat, step, body) => App.connect.ask(partsOf(chat).device, "POST", `/agent/chats/${partsOf(chat).chat}/git${step}`, body, { sign: true });
  const folderOf = chat => { const project = App.connect.project(chat); return project && project.access !== "own" ? project.id : ""; };
  // It names files no answer touched, so only an approved browser hears of it.
  const able = view => Boolean(App.connect.devices().find(({ id, online, git }) => id === view.device && online && git) && folderOf(view.chat) && App.connectAccess?.of(view.device)?.key.state === "allowed");

  function stateOf(chat) {
    const own = chats.get(chat);
    return own && own.of === folderOf(chat) ? own : null;
  }

  function active(chat) {
    const own = stateOf(chat);
    if (level?.chat !== chat || !level.extra) return own;
    return own && own.of === level.extra.of ? level.extra : null;
  }

  function follow(view, { fresh = false, local = false } = {}) {
    const other = now?.chat !== view.chat;
    now = view;
    if (level?.chat === view.chat && level.of !== folderOf(view.chat)) {
      App.projectChanges.clear(level.parts.files);
      level.body.replaceChildren();
      App.connectPanel.back();
    }
    unable = !able(view);
    if (unable) return;
    let own = active(view.chat);
    if (!own) chats.set(view.chat, own = { of: folderOf(view.chat), repositories: null, at: 0 });
    if (own.asking) {
      if (fresh) own.again = { fresh: true, local: local && own.local && (own.again?.local ?? true) };
      return;
    }
    if (!fresh && !other && Date.now() - own.at < FRESH_MS) return;
    own.local = local;
    own.asking = look(view, own, fresh, local).finally(() => {
      own.asking = null;
      const again = own.again;
      own.again = null;
      if (again && now?.chat === view.chat && active(view.chat) === own) follow(now, again);
    });
  }

  // Opened before the computer was there or had said that this browser may ask.
  App.connect.subscribe?.(() => setTimeout(() => {
    if (unable && now && App.connectPanel?.chat() === now.chat && able(now)) follow(now);
  }));

  const listing = (view, own) => ask(view.chat, "", own.repository ? { repository: own.repository } : {});
  async function look(view, own, soon, local) {
    const uid = App.connect.user();
    const request = own.request = {};
    clearTimeout(own.timer);
    const still = () => uid === App.connect.user() && active(view.chat) === own && own.request === request;
    const found = await listing(view, own).catch(() => null);
    // A queued read needs the original requests and choices, not an intermediate snapshot.
    if (!still() || (own.again && now?.chat === view.chat && able(now))) return;
    own.at = Date.now();
    own.retryLocal = !found;
    if (!found && !own.repository) {
      for (const one of own.repositories || []) {
        if (one.pending) Object.assign(one, { unreadable: true, pending: false });
        else if (one.asks) Object.assign(one, { stale: true, refreshing: false });
      }
      if (own.repositories) schedule(view, own, still);
      return changed(view.chat);
    }
    // The local read supersedes every pending response, including those for siblings.
    const previous = new Map(own.repositories?.map(one => [one.folder, one]));
    const resume = new Set();
    own.repositories = list(found?.repositories).filter(one => !own.repository || one.folder === own.repository).map(raw => {
      const one = readRepository(raw), before = previous.get(one.folder);
      if (local && one.asks && (one.looking || before?.request || before?.choosing)) {
        // A newly discovered PR can itself change the target. Read that target
        // locally, but stop if the checkout keeps moving without a cached PR.
        if (one.looking && (before?.basisChanged || (before?.pending && before.recovering))) return readRepository({ folder: one.folder, basisChanged: true });
        one.recovering = true;
        resume.add(one);
      }
      return one;
    });
    own.scope = found?.scope;
    changed(view.chat);
    App.connectWhole.follow(view, own.repositories, () => { if (now?.chat === view.chat && active(view.chat) === own) follow(now, { fresh: true }); });
    // A slow pull must not block a newer local status request.
    if (still() && !own.again) pulls(view, own, still, soon, null, local ? resume : null);
  }

  const lookup = (chat, one, options) => ask(chat, "/pull", { repository: one.folder, ...options, ...(one.basis ? { basis: one.basis } : {}) }).catch(() => null);

  // The next local read can take time too. No old counts or lines during that gap.
  function reload(chat, repositories, local = true) {
    for (const one of repositories) Object.assign(one, readRepository({ folder: one.folder }), { pending: true, request: null });
    changed(chat);
    if (now?.chat === chat) follow(now, { fresh: true, local });
  }

  // The pull requests come after the rest: they are not on this computer.
  async function pulls(view, own, still, soon = false, target = null, resume = null) {
    clearTimeout(own.timer);
    const repositories = target ? [target] : (own.repositories || []).filter(one => (!resume || resume.has(one)) && one.asks && !one.choosing && !one.refreshing);
    await Promise.all(repositories.map(async one => {
      const request = one.request = {};
      const found = await lookup(view.chat, one, { soon, ...(target ? { refresh: true } : {}) });
      if (!still() || one.request !== request) return;
      if (found?.basisChanged) return reload(view.chat, [one]);
      if (target && found) {
        // A terminal can change branches without telling the page. Verify the local
        // branch before showing a refreshed PR or enabling actions for it.
        const listed = await listing(view, own).catch(() => null);
        if (!still() || one.request !== request) return;
        const local = list(listed?.repositories).find(item => item.folder === one.folder);
        if (!local || local.unreadable || local.branch !== one.branch || (one.basis && local.basis !== one.basis)) {
          one.refreshing = false;
          if (listed) return reload(view.chat, [one], Boolean(one.basis));
          own.retryLocal = true;
          return changed(view.chat);
        }
      }
      one.request = null;
      one.recovering = one.refreshing = one.looking = false;
      if (found) {
        // An account change can clear the PR and its timestamp together. Keep only
        // the fact that this snapshot once had a result.
        one.lost = found.stale === true && hadResult(one);
        Object.assign(one, readPulls(found.pull), freshness(found));
        if (Object.hasOwn(found, "fixing")) one.fixing = App.connectFix.read(found.fixing);
      } else one.stale = true;
      changed(view.chat);
    }));
    if (still()) schedule(view, own, still);
  }
  function schedule(view, own, still) {
    clearTimeout(own.timer);
    if (!own.retryLocal && !own.repositories?.some(({ pull, fixing }) => pull?.state === "open" && (pull.checks.open || pull.checks.approval || (fixing?.on && pull.checks.failed)))) return;
    own.timer = setTimeout(() => {
      if (!still() || now?.chat !== view.chat || !able(view)) return;
      if (document.hidden) { own.waits = true; return; }
      if (own.retryLocal) follow(view, { fresh: true });
      else pulls(view, own, still);
    }, AGAIN_MS);
  }
  function refresh(job = null) {
    const view = now, own = view && active(view.chat);
    if (!own || level?.chat !== view.chat || level.of !== own.of || !able(view)) return;
    // The button survives an identical redraw, but the cached repository object does not.
    const one = own.repositories?.find(item => item.folder === level.folder);
    if (!one?.asks || one.refreshing || one.choosing) return;
    if (job ? !currentJob(level, job) : !one.stale) return;
    if (own.asking) {
      const panel = level;
      own.asking.then(() => { if (panel === level && !own.asking && active(view.chat) === own) refresh(job); });
      return;
    }
    const request = own.request, uid = App.connect.user();
    one.refreshing = true;
    render();
    pulls(view, own, () => uid === App.connect.user() && active(view.chat) === own && own.request === request, true, one);
  }
  document.addEventListener("visibilitychange", () => {
    const own = !document.hidden && now && active(now.chat);
    if (!own) return;
    if (own.waits || Date.now() - own.at > AGAIN_MS) { own.waits = false; follow(now, { fresh: true }); }
  });

  function changed(chat) {
    if (now?.chat !== chat) return;
    App.connectPanel.refresh();
    if (level?.chat === chat) render();
  }

  // --- Its lines in the panel ------------------------------------------------------------

  function checksOf({ checks, state }) {
    if (state !== "open" || !checks.total) return "";
    const parts = [];
    if (checks.approval) parts.push(t("Checks need approval on GitHub"));
    if (checks.failed) parts.push(counted(checks.failed, "1 check failed", "{count} checks failed"));
    if (checks.cancelled) parts.push(counted(checks.cancelled, "1 check cancelled", "{count} checks cancelled"));
    if (checks.unclear) parts.push(t("Check results unclear"));
    if (checks.open) parts.push(t("Checks are running"));
    return parts.join(" · ") || (checks.passed ? t("Checks passed") : t("Checks completed"));
  }
  const stateWords = pull => (pull.state === "merged" ? t("Merged") : pull.state === "closed" ? t("Closed") : checksOf(pull) || (pull.draft ? t("Draft") : t("Open")));
  const openWords = one => (one.open ? counted(one.open, "1 file not committed", "{count} files not committed") : one.remote && one.branch && (!one.pushed ? one.ahead : one.unpushed)
    ? (one.pushed ? counted(one.unpushed, "1 commit not pushed", "{count} commits not pushed") : t("Not pushed yet")) : "");
  function troubleOf(one) {
    const { pull } = one;
    if (one.stale || pull?.state !== "open") return "";
    if (pull.checks.approval) return t("Please review the checks on GitHub and decide whether to approve them.");
    return App.connectFix.news(one) || (pull.checks.failed && !one.fixing?.on ? checksOf(pull) : "") || (pull.conflict ? t("Conflicts with {branch}", { branch: pull.into }) : "");
  }
  const troubleKey = one => JSON.stringify([one.folder, one.pull.url, one.pull.commit, one.pull.checks.approval ? "approval" : [one.pull.checks.failed, App.connectFix.news(one)]]);
  const nameOf = one => [App.changedFiles.displayName(one.folder), one.pending ? t("Loading…") : one.basisChanged ? t("Git comparison changed") : one.branch || t("No branch")].filter(Boolean).join(" · ");

  function rows(view) {
    const own = stateOf(view.chat);
    if (!own?.repositories?.length || !able(view)) return null;
    const waits = [], work = [];
    const children = own.scope?.kind === "children";
    if (children) work.push({ key: "git-scope", glyph: "folder", words: t("Direct Git folders"), tail: t("{shown} of {total}", { shown: own.repositories.length, total: number(own.scope.total) }) });
    for (const one of own.repositories) {
      if (one.unreadable) {
        work.push({ key: `git:${one.folder}`, glyph: "branch", own: true, words: App.changedFiles.displayName(one.folder) || t("Git folder"), tail: t("Unreadable") });
        continue;
      }
      const run = from => open(view, one.folder, from);
      work.push({ key: `git:${one.folder}`, glyph: "branch", own: true, words: nameOf(one), tail: openWords(one), arrow: true, run });
      const checked = App.connectWhole.news(one);
      if (checked) waits.push({ key: `whole:${one.folder}`, mark: glyph(), own: true, words: [one.folder, checked].filter(Boolean).join(" · "), arrow: true, run });
      if (one.stale) {
        work.push({ key: `pull:${one.folder}`, mark: glyph(), own: true, words: one.pull ? t("Pull request #{number}", { number: one.pull.number }) : t("Refresh pull request"), tail: lastKnown(one), arrow: true, run });
        continue;
      }
      if (!one.pull) {
        if (one.choices.length) work.push({ key: `choose:${one.folder}`, mark: glyph(), own: true, words: t("Choose a pull request"), arrow: true, run });
        continue;
      }
      work.push({ key: `pull:${one.folder}`, mark: glyph(), own: true, words: t("Pull request #{number}", { number: one.pull.number }), tail: stateWords(one.pull), run: () => window.open(one.pull.url, "_blank", "noopener") });
      if (troubleOf(one) && !view.running && !seen.has(troubleKey(one))) waits.push({ key: `trouble:${one.folder}`, mark: glyph(), own: true, words: [one.folder, troubleOf(one)].filter(Boolean).join(" · "), arrow: true, run });
    }
    if (children && Array.isArray(own.scope.choices)) {
      for (const folder of own.scope.choices.slice(0, 100)) {
        if (typeof folder !== "string" || !folder || folder.length > 255) continue;
        work.push({ key: `more-git:${folder}`, glyph: "folder", own: true, words: App.changedFiles.displayName(folder), tail: t("Show Git status"), arrow: true, run: from => open(view, folder, from, true) });
      }
    }
    return work.length ? { waits, work } : null;
  }

  // --- One level down -----------------------------------------------------------------------

  function open(view, folder, from, choose = false) {
    const one = stateOf(view.chat)?.repositories?.find(item => item.folder === folder);
    const extra = choose ? { of: folderOf(view.chat), repository: folder, repositories: null, at: 0 } : null;
    const body = (one || extra) && App.connectPanel.enter(from, { kind: "git", chat: view.chat, title: one ? nameOf(one) : App.changedFiles.displayName(folder), leave: () => {
      clearTimeout(extra?.timer);
      level = null;
      if (extra && now?.chat === view.chat && extra.of === folderOf(view.chat)) follow(now, { fresh: true });
    } });
    if (!body) return;
    if (one?.pull && !one.stale) seen.add(troubleKey(one));
    const parts = Object.fromEntries(["stand", "ways", "pull", "review", "files"].map(name => [name, element("div", `git-${name}`)]));
    body.append(...Object.values(parts));
    level = { chat: view.chat, of: folderOf(view.chat), folder, body, parts, extra, said: {}, drafts: new Map() };
    render();
    follow(view, { fresh: true });
  }

  // A part that says the same stays as it is, and the focus in it.
  function put(name, key, make) {
    const said = JSON.stringify(key);
    if (level.said[name] === said) return;
    level.said[name] = said;
    const host = level.parts[name];
    const held = host.contains(document.activeElement) ? document.activeElement.textContent : "";
    host.replaceChildren(...(make() || []));
    host.hidden = !host.childElementCount;
    if (held) [...host.querySelectorAll("button, a, summary")].find(node => node.textContent === held)?.focus({ preventScroll: true });
  }
  const line = (text, className = "git-line") => given(element("p", className, [text]));
  function action(label, run, className = "text-link") {
    const node = given(element("button", className, [label]));
    node.type = "button";
    node.addEventListener("click", event => { if (node.isConnected) run(event); });
    return node;
  }

  // Consent can arrive after the person has left this folder.
  function controls(kind) {
    const panel = level, { chat, selection } = panel, own = active(chat);
    const target = selection.pull;
    const current = () => now?.chat === chat && active(chat) === own && able(now);
    const here = () => panel === level && current();
    let sent = false;
    return {
      async ask(step, body) {
        if (!here() || panel.selection !== selection || (kind === "repair" && target !== selection.pull)) {
          throw Object.assign(new Error("Folder changed"), { name: "AbortError", code: "changes_gone" });
        }
        sent = true;
        return ask(chat, step, body);
      },
      draw: () => { if (here()) render(); },
      again() {
        if ((!sent && kind !== "stop") || now?.chat !== chat || !able(now)) return;
        // The same extra folder may have been reopened since dispatch.
        const shown = active(chat);
        if (shown?.of === own.of && shown.repository === own.repository) follow(now, { fresh: true });
      },
    };
  }

  function render() {
    const own = active(level.chat);
    const one = own?.repositories?.find(item => item.folder === level.folder);
    if (!now) return;
    const { running, latest } = now;
    if (!level.body.isConnected) { level = null; return; }
    if (level.job && (!currentJob(level, level.job) || (level.job.confirming && (one.refreshing || one.pull.checks.approval)))) level.job = null;
    if (!level.extra && (!one || one.unreadable)) {
      App.projectChanges.clear(level.parts.files);
      App.connectPanel.back();
      return;
    }
    if (!one || one.unreadable) {
      level.selection = null;
      App.connectPanel.retitle("git", App.changedFiles.displayName(level.folder));
      const message = own?.repositories === null ? t("Reading Git status…") : t("Git status unavailable.");
      put("stand", message, () => [line(message)]);
      for (const name of ["ways", "pull", "review"]) put(name, null, () => []);
      App.projectChanges.clear(level.parts.files);
      return;
    }
    App.connectPanel.retitle("git", nameOf(one));
    if (one.pending || one.basisChanged) {
      level.selection = null;
      put("stand", one.basisChanged, () => {
        if (!one.basisChanged) return [];
        const panel = level, own = active(panel.chat);
        return [action(t("Reload Git status"), () => {
          if (level === panel && now?.chat === panel.chat && active(panel.chat) === own && !own.asking && able(now)) follow(now, { fresh: true });
        })];
      });
      for (const part of ["ways", "pull", "review"]) put(part, null, () => []);
      App.projectChanges.clear(level.parts.files);
      return;
    }
    const key = JSON.stringify([one.branch, one.commit, one.into, one.basis]);
    if (level.selection?.key !== key) level.selection = { key };
    const number = one.pull?.number;
    if (level.selection.pull?.number !== number || level.selection.pull?.stale !== one.stale) {
      level.selection.pull = { number, stale: one.stale };
    }
    put("stand", [one.branch, one.unknown, one.ahead, one.behind, one.into, one.commits, openWords(one), one.total, own.scope?.kind], () => [
      ...(level.extra ? [line(one.branch || t("No branch"))] : []), ...standOf(one),
      ...(own.scope ? [line(t("Open nested repositories as separate projects."), "git-from")] : []),
    ]);
    const ways = running || one.choosing ? [] : waysOf(one);
    put("ways", [key, ways.map(({ label, say }) => [label, say]), latest?.id], () => [...ways.map(({ label, say }, index) => action(label, () => tell(say), `connect-btn is-small${index ? " is-quiet" : ""}`))]);
    put("pull", [key, level.job, one.pull, one.choices, one.stale, one.stale && one.checkedAt, Boolean(one.refreshing), one.choosing, one.refused, running, App.connectFix.key(now, one)], () => [
      ...(one.stale ? [line(lastKnown(one)), Object.assign(action(t("Refresh pull request"), () => refresh()), { disabled: Boolean(one.refreshing) })] : []),
      ...choicesOf(one), ...(one.pull && !one.choosing ? pullOf(one, running) : []),
    ]);
    put("review", [key, one.review, running, App.connectWhole.key(now, one)], () => reviewOf(one, running));
    const notes = new Map();
    for (const mark of one.review.open) notes.set(mark.file, [...(notes.get(mark.file) || []), mark]);
    const about = file => (file.missing ? "This file is no longer here." : file.clash ? "Conflict" : notes.has(file.path) ? "Note" : file.uncommitted ? "Not committed" : file.from ? "Moved" : "");
    const panel = level, { chat } = panel;
    const noteSource = JSON.stringify([chat, level.of, "git", one.folder]);
    const source = JSON.stringify([noteSource, one.branch, one.commit, one.into, one.basis]);
    App.projectChanges.draw(level.parts.files, { source, noteSource, drafts: level.drafts, total: one.total,
      title: one.into ? counted(one.total, "1 file changed since {branch}", "{count} files changed since {branch}", { branch: one.into }) : "",
      files: one.files.map(file => ({ path: file.path, from: file.from, kind: file.kind, added: file.added, removed: file.removed, lines: file.lines, open: "", seen: file.seen, word: about(file), told: file.missing || file.clash || notes.has(file.path), notes: notes.get(file.path)?.map(({ line: at, note }) => [at, note]), running })),
      note: one.total > one.files.length ? "The other files are not listed here." : "",
      // What belongs to no line shown here stands in the list above.
      marks: (file, box) => under(box, notes.get(file.path) || [], { running }),
      refresh: () => {
        if (panel === level && now?.chat === chat && panel.of === folderOf(chat)) follow(now, { fresh: true });
      },
      look: file => ask(chat, "/lines", { repository: one.folder, path: file.path, from: file.from || "", ...(file.seen ? { seen: file.seen } : {}) }) });
  }

  function standOf(one) {
    const said = [one.unknown ? t("Comparison base unavailable") : "", one.into && one.ahead ? counted(one.ahead, "1 commit ahead of {branch}", "{count} commits ahead of {branch}", { branch: one.into }) : "",
      one.into && one.behind ? counted(one.behind, "1 commit behind {branch}", "{count} commits behind {branch}", { branch: one.into }) : "", openWords(one)].filter(Boolean);
    if (!said.length) return [line(one.total ? "" : t("Everything is committed."))];
    if (!one.commits.length) return [line(said.join(" · "))];
    const shown = given(element("ul", "git-commits", one.commits.map(commit => element("li", "", [element("span", "", [commit.title]), element("code", "", [commit.id])]))));
    const fold = element("details", "git-fold", [given(element("summary", "git-line", [element("span", "", [said.join(" · ")]), element("span", "chevron")])), shown]);
    fold.querySelector(".chevron").setAttribute("aria-hidden", "true");
    return [fold];
  }

  // Files somebody else left open in the same folder stay out of a commit from here.
  function mixed(one) {
    const inside = one.folder ? `${one.folder}/` : "";
    const changed = now.turns.flatMap(turn => turn.changes?.files || []);
    const files = one.files.filter(file => file.uncommitted);
    const unsure = new Set(changed.filter(file => file.unsure).map(file => file.path));
    if (files.some(file => unsure.has(inside + file.path))) return true;
    if (App.chatPages?.turns(now.chat)[0]?.earlier) return false;
    const mine = new Set(changed.filter(file => !file.other).map(file => file.path));
    const here = files.filter(file => mine.has(inside + file.path));
    return one.open > here.length && here.length > 0;
  }

  function hadResult(one) {
    return Boolean(one.lost || one.checkedAt || one.pull || one.choices.length || one.fixing?.on);
  }

  // At most two, the likelier one first. What is said to the AI stands in the chat like any other message.
  function waysOf(one) {
    if (one.unreadable || !one.branch) return [];
    const pull = one.pull?.state === "open" ? one.pull : null, into = pull?.into || one.into;
    const { at: where, branch: named } = App.connectFix, at = where(one);
    const what = mixed(one) ? "mine" : "all";
    const say = (mine, all, vars) => at + t(what === "mine" ? mine : all, vars);
    const found = [];
    // A first lookup can fail permanently on a host gh does not serve. Only a
    // previously known result can be out of date, even on older computers without a time.
    const outdated = one.stale && hadResult(one);
    const undecided = outdated || one.looking || (!one.pull && one.choices.length > 0);
    if (one.open) {
      const commit = { label: t("Commit"), say: say("Commit what you changed in this chat and leave the other open files as they are.", "Commit the open changes.") };
      if (undecided) return [commit];
      if (pull) found.push({ label: t("Commit and push"), say: say("Commit what you changed in this chat, leave the other open files as they are, and push the branch.", "Commit the open changes and push the branch.") }, commit);
      else if (one.asks && one.main) found.push(commit, { label: t("Commit, push and open a pull request"), say: say("Commit what you changed in this chat to a new branch, leave the other open files as they are, push it and open a pull request into {branch}.", "Commit the open changes to a new branch, push it and open a pull request into {branch}.", { branch: named(into) }) });
      else if (one.asks && into) found.push({ label: t("Commit, push and open a pull request"), say: say("Commit what you changed in this chat, leave the other open files as they are, push the branch and open a pull request into {branch}.", "Commit the open changes, push the branch and open a pull request into {branch}.", { branch: named(into) }) }, commit);
      else found.push(commit, ...(one.remote ? [{ label: t("Commit and push"), say: say("Commit what you changed in this chat, leave the other open files as they are, and push the branch.", "Commit the open changes and push the branch.") }] : []));
    } else {
      if (undecided) return [];
      const push = one.remote && (one.pushed ? one.unpushed : one.ahead);
      if (!pull && one.asks && into && !one.main && one.ahead && one.pull?.state !== "merged") found.push({ label: t("Push and open a pull request"), say: at + t("Push the branch and open a pull request into {branch}.", { branch: named(into) }) });
      else if (push) found.push({ label: t("Push"), say: at + t("Push the branch.") });
    }
    if (one.behind && !one.open && !one.main && found.length < 2) found.push({ label: t("Bring in {branch}", { branch: into }), say: at + t("Bring the newest {branch} into this branch and solve conflicts so that both changes stay.", { branch: named(into) }) });
    return found;
  }

  function choicesOf(one) {
    if (!one.choices.length) return [];
    const locked = one.fixing?.on;
    const items = one.choices.map(({ number, into }) => {
      const current = one.pull?.number === number;
      const button = action(`#${number} → ${into}`, () => choose(number));
      button.disabled = Boolean(locked || one.stale || one.refreshing || one.choosing || current);
      button.setAttribute("aria-pressed", String(current));
      return element("li", "", current ? [button, " ✓"] : [button]);
    });
    const parts = [line(locked ? t("Turn off automatic fixes to switch pull requests.") : t("Choose a pull request")), element("ul", "git-checks", items)];
    if (one.refused && !locked) {
      const error = line(t("Couldn’t select that pull request. Try again."));
      error.setAttribute("role", "alert");
      parts.push(error);
    }
    return parts;
  }

  async function choose(number) {
    const panel = level, own = panel && active(panel.chat);
    const one = own?.repositories?.find(item => item.folder === panel.folder);
    if (!one || one.stale || one.refreshing || one.choosing || one.fixing?.on || !one.choices.some(item => item.number === number)) return;
    one.request = null;
    one.choosing = true;
    one.refused = false;
    render();
    const found = await lookup(panel.chat, one, { number });
    one.choosing = false;
    if (active(panel.chat) !== own || !own.repositories.includes(one) || one.pending) return;
    const { pull } = readPulls(found?.pull);
    if (found?.basisChanged || (pull?.number === number && pull.state === "open")) {
      // The new target and its counts must first appear together. Older computers
      // still need the separate pull lookup after selecting a target.
      return reload(panel.chat, [one], Boolean(found.basisChanged || one.basis));
    }
    one.refused = true;
    changed(panel.chat);
  }

  function pullOf(one, running) {
    const { pull } = one;
    const title = given(element("a", "git-pull-title", [element("span", "", [pull.title || t("Pull request #{number}", { number: pull.number })]), element("span", "git-pull-number", [`#${pull.number}`])]));
    Object.assign(title, { href: pull.url, target: "_blank", rel: "noopener noreferrer" });
    const said = [pull.state === "open" && pull.draft ? t("Draft") : "", pull.state === "open" ? checksOf(pull) : stateWords(pull), pull.state === "open" && pull.conflict ? t("Conflicts with {branch}", { branch: pull.into }) : "",
      pull.state === "open" ? { approved: t("Approved"), changes: t("Changes requested") }[pull.review] || "" : ""].filter(Boolean);
    const parts = [title, line(said.join(" · ") || t("Open"))];
    if (pull.state !== "open") return parts;
    const names = pull.checks.names.filter(({ name }) => name);
    if (names.length) parts.push(element("ul", "git-checks", names.map((item, index) => {
      const { name, url } = item;
      const node = given(element(url ? "a" : "span", url ? "text-link" : "", [name]));
      if (url) Object.assign(node, { href: url, target: "_blank", rel: "noopener noreferrer" });
      const log = one.fixing?.logs[index];
      const row = element("li", "", log ? [node, " · ", log] : [node]);
      if (one.stale && level.job?.status && level.job.id === item.job) row.append(line(level.job.status));
      if (item.job && one.basis && !one.stale) {
        const open = level.job?.id === item.job;
        const button = action(t("Log and artifacts"), () => inspect(one, item));
        button.setAttribute("aria-expanded", String(open));
        button.setAttribute("aria-label", t("Log and artifacts for {job}", { job: name }));
        row.append(" · ", button);
        if (open) row.append(...jobParts(one, item, level.job));
      }
      return row;
    })));
    const { at: where, branch: named } = App.connectFix, at = where(one);
    if (!running && !one.stale && !pull.checks.approval && pull.checks.failed && !one.fixing?.on) parts.push(action(one.fixing?.why === "no_logs" ? t("Ask the AI to fix it without logs") : t("Have the AI fix it"), () => tell(at + t("Checks of pull request #{number} failed. Find out why, fix it and push.", { number: pull.number }))));
    else if (!running && !one.stale && pull.conflict) parts.push(action(t("Have the AI combine them"), () => tell(at + t("Bring the newest {branch} into this branch and solve conflicts so that both changes stay.", { branch: named(pull.into) }) + " " + t("Then push."))));
    if (one.stale && !one.fixing?.on) return parts;
    if (pull.checks.total || one.fixing?.on) parts.push(...App.connectFix.part(now, one, { ...controls("repair"), chat: partsOf(level.chat).chat, line, element, given }));
    return parts;
  }

  function askJob(chat, one, job, rerun) {
    return ask(chat, "/job", { repository: one.folder, number: job.number, job: job.id,
      basis: job.basis, ...(rerun ? { rerun } : {}) }).catch(() => null);
  }

  function currentJob(panel, job) {
    if (level !== panel || panel.job !== job || now?.chat !== panel.chat || !able(now)) return null;
    return active(panel.chat)?.repositories?.find(one => one.folder === panel.folder && (!one.stale || job.sent) && !one.choosing &&
      one.basis === job.basis && one.pull?.number === job.number && one.pull.commit === job.commit &&
      one.pull.state === "open" && one.pull.checks.names.some(item => item.job === job.id));
  }

  async function inspect(one, item) {
    const panel = level;
    if (!panel || panel.job?.confirming || (panel.job?.sent && panel.job.busy)) return;
    if (panel.job?.id === item.job) {
      panel.job = null;
      return render();
    }
    const job = panel.job = { id: item.job, basis: one.basis, number: one.pull.number, commit: one.pull.commit, busy: true };
    if (!currentJob(panel, job)) return;
    render();
    const data = await askJob(panel.chat, one, job);
    if (!currentJob(panel, job)) return;
    job.busy = false;
    if (job.commit && typeof data?.head === "string" && /^[0-9a-f]{40}$/.test(data.head) && data.head.startsWith(job.commit)) {
      job.head = data.head;
      job.text = words(data.log?.text, 6000);
      job.note = App.connectFix.logLabel(data.log?.missing || (data.log?.truncated ? "truncated" : ""));
      job.ready = data.ready === true;
      job.files = list(data.artifacts).slice(0, 100).map(file => ({ name: words(file.name, 180), url: link(file.url) }));
      job.incomplete = data.incomplete === true;
    }
    render();
  }

  function jobParts(one, item, job) {
    if (!job.head) return [line(job.busy ? t("Loading job…") : t("Couldn’t verify this job. Refresh the pull request.")),
      ...(!job.busy ? [action(t("Refresh pull request"), () => refresh(job))] : [])];
    const parts = [line(t("Commit {commit}", { commit: job.head.slice(0, 12) }))];
    if (job.note) parts.push(line(job.note));
    if (job.text) parts.push(given(element("pre", "git-job-log", [job.text])));
    if (job.files.length) parts.push(line(t("Workflow artifacts")));
    const run = item.url && new URL(item.url);
    const base = run && /^\/[^/]+\/[^/]+\/actions\/runs\/\d+(?=\/job\/\d+\/?$)/.exec(run.pathname)?.[0];
    for (const file of job.files) {
      const url = file.url && new URL(file.url);
      if (url && base && url.origin === run.origin && !url.search && !url.hash && /\/artifacts\/\d+$/.test(url.pathname) && url.pathname.replace(/\/artifacts\/\d+$/, "") === base) {
        parts.push(Object.assign(given(element("a", "text-link git-artifact", [file.name])), { href: file.url, target: "_blank", rel: "noopener noreferrer" }));
      } else parts.push(line(t("{file} (unavailable)", { file: file.name })));
    }
    if (job.incomplete) parts.push(line(t("Couldn’t load all artifacts.")));
    else if (!job.files.length) parts.push(line(t("No artifacts for this run.")));
    if (job.status) parts.push(line(job.status), action(t("Refresh pull request"), () => refresh(job)));
    else if (job.ready && !one.pull.checks.approval && !one.refreshing) parts.push(Object.assign(action(t("Rerun job"), () => rerun(item, job)), { disabled: job.busy }));
    return parts;
  }

  async function rerun(item, job) {
    const panel = level;
    if (!panel || job.busy || job.status || !job.ready) return;
    const one = currentJob(panel, job);
    if (!one || one.pull.checks.approval) return;
    job.confirming = job.busy = true;
    render();
    try {
      const agreed = await App.confirm({ title: t("Rerun {job}?", { job: item.name }), confirmLabel: t("Rerun job"),
        body: t("Pull request #{number}, commit {commit}. GitHub may also rerun dependent jobs and charge for usage.", { number: one.pull.number, commit: job.head.slice(0, 12) }) });
      const current = currentJob(panel, job);
      if (!agreed || !current || current.pull.checks.approval || current.refreshing) return;
      // After dispatch a stale snapshot can hide the details, but the reply still belongs to this job.
      job.confirming = false;
      job.sent = true;
      const result = await askJob(panel.chat, current, job, job.head);
      if (result?.status === "requested") job.status = t("Rerun requested.");
      else if (result?.status === "already") job.status = t("A rerun was already attempted. Check GitHub for the result.");
      else if (result?.status === "denied") job.status = t("GitHub denied the rerun. Check your permissions and retry on GitHub.");
      else job.status = t("Rerun unconfirmed. Check GitHub before trying again.");
      if (currentJob(panel, job)) refresh(job);
    } finally {
      job.confirming = job.busy = false;
      if (level === panel) render();
    }
  }

  // --- The reviewers -------------------------------------------------------------------------

  const placeOf = mark => (mark.line ? App.lineNotes.place({ path: mark.file, first: mark.line, last: mark.line, before: mark.before }) : mark.file.slice(mark.file.lastIndexOf("/") + 1));
  function markOf(mark, running, where = false) {
    const head = element("div", "agent-audit-note-head", [given(element("span", "agent-audit-kind", [t(KINDS[mark.kind])]))]);
    if (where && mark.file) {
      const place = given(element("code", "git-place", [placeOf(mark)]));
      place.title = mark.file;
      head.append(place);
    }
    const node = element("div", "agent-audit-note git-mark", [head, given(element("p", "agent-audit-text", [mark.note]))]);
    node.dataset.kind = mark.kind;
    if (where && mark.title) node.append(line(t("From the chat “{title}”", { title: mark.title }), "git-from"));
    if (!running) node.append(action(t("Have the AI fix it"), () => give([mark])));
    return node;
  }
  // Under the line a note is about, as far as that is shown. Its number alone is no
  // proof: in another version of the file it is another line. Gives back the rest.
  const same = text => text.replace(/\s+/g, " ").trim().toLowerCase();
  function under(box, marks, { running = false } = {}) {
    const lines = [...box.querySelectorAll(".file-diff-line")].map(row => ({ row, gone: row.classList.contains("is-removed"),
      number: Number(row.querySelector(".file-diff-number").textContent), text: same(row.querySelector(".file-diff-text").textContent) }));
    return marks.filter(mark => {
      const alike = mark.code ? lines.filter(({ gone, text }) => gone === mark.before && text === same(mark.code)) : [];
      const at = alike.find(({ number }) => number === mark.line) || (alike.length === 1 ? alike[0] : null);
      at?.row.after(element("div", "line-mark", [markOf(mark, running)]));
      return !at;
    });
  }
  function of(turn) {
    const { process, feedback } = turn?.agent_review?.audit || {};
    const settled = new Set(list(feedback?.findings).filter(({ state }) => state === "corrected").map(({ id }) => id));
    const marks = list(process).filter(one => one.file && words(one.note) && !settled.has(one.finding)).map(readMark);
    const about = path => marks.filter(({ file }) => file === path);
    return marks.length ? { key: JSON.stringify(marks), has: path => about(path).length > 0,
      under(box, path) {
        const rest = under(box, about(path));
        if (rest.length) box.prepend(element("div", "line-mark", rest.map(mark => markOf(mark, false))));
      } } : null;
  }

  function reviewOf(one, running) {
    const { answers, checked, open: marks, total, whole } = one.review;
    // Read as a whole, it no longer matters which answer was read alone. What changed since is said with it.
    const read = App.connectWhole.over(whole), unread = read ? 0 : answers - checked;
    const said = [total ? counted(total, "1 note open", "{count} notes open") : checked || read ? t("No open notes") : "",
      unread ? (checked ? counted(unread, "1 answer not checked", "{count} answers not checked") : t("Not checked by a reviewer")) : ""].filter(Boolean).join(" · ");
    const head = element("div", "git-review-head", said ? [line(said)] : []);
    if (!running && marks.length > 1) head.append(action(t("Have the AI fix all"), () => give(marks)));
    const whom = element("div", "git-whole", App.connectWhole.part(now, one, { ...controls(whole?.status === "running" ? "stop" : "review"), action, line, element, given }));
    return [...(said ? [head] : []), ...(whom.childElementCount ? [whom] : []), ...marks.map(mark => markOf(mark, running, true))];
  }

  // The reviewer can be wrong as well: whether it is right is part of the question.
  function give(marks) {
    const placed = marks.filter(({ line: at, file }) => at && file), loose = marks.filter(mark => !placed.includes(mark));
    const first = marks.length === 1 ? t("A reviewer has a note on this. Check it and fix it if it is right.") : t("Reviewers have notes on these places. Check each one and fix those that are right.");
    return tell([first, ...loose.map(mark => (mark.file ? `${App.connectFix.name(mark.file)}: ${mark.note}` : mark.note)),
      App.lineNotes.compose(placed.map(mark => ({ path: mark.file, first: mark.line, last: mark.line, before: mark.before, lines: mark.code ? [[mark.before ? "-" : " ", mark.code]] : [], text: mark.note })))].filter(Boolean).join("\n\n"));
  }

  // On a phone the panel covers the chat the message goes into.
  function tell(text) {
    const turn = now?.latest?.id;
    if (App.connectPanel.isOpen()) App.connectPanel.rest();
    return App.agentChat.bringOver(text, turn);
  }

  window.addEventListener("consensio:auth-state", event => {
    if ((event.detail?.uid || "") === (now?.uid || "")) return;
    for (const { timer } of chats.values()) clearTimeout(timer);
    chats.clear();
    seen.clear();
    now = level = null;
  });
  // A handoff preview never starts a Git read or a request to the forge.
  function snapshot(chat) {
    const device = partsOf(chat)?.device;
    return device && able({ device, chat }) ? stateOf(chat)?.repositories : null;
  }
  App.connectGit = Object.freeze({ follow, rows, give, of, snapshot });
})();
