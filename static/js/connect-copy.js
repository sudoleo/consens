// App.connectCopy: what a chat changed in its copy of a project on the user's
// computer, and the ways out of it: into the project, back again, and gone
// (docs/connect.md, "Ein Chat in eigener Kopie"). The computer writes; it
// decides file by file and says which ones stay. connect-several.js says where
// the list stands, project-changes.js draws its rows.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const t = (text, vars) => App.t(text, vars);
  const REST = "There was too much for one click. The next one goes on.";
  const WHY = { clash: "Your project has other changes at the same place. The AI has to combine them.", rest: REST };
  const SHOWN = 5;
  // Every list on the page, for one action changes what all of a chat say.
  const lists = new Set();

  const element = (tag, className, parts = []) => {
    const node = Object.assign(document.createElement(tag), { className });
    node.append(...parts);
    return node;
  };
  function given(node) {
    node.translate = false;
    node.dataset.i18nSkip = "";
    return node;
  }
  const counted = (count, one, many) => (count === 1 ? t(one) : t(many, { count }));
  const reason = why => (Object.hasOwn(WHY, why) ? t(WHY[why]) : App.connectUndo.stays(why));
  const partsOf = chat => App.connect.chat(chat);
  const listOf = found => (Array.isArray(found?.files) ? found.files.filter(file => typeof file?.path === "string") : []);

  // Resolves to the answer, or to { said } where the computer did not do it;
  // null where the person did not approve this browser.
  async function post(chat, step, body) {
    const { device, chat: id } = partsOf(chat);
    if (!await App.connectAccess.ready(device)) return null;
    try {
      return await App.connect.ask(device, "POST", `/agent/chats/${id}/copy/${step}`, body, { sign: true });
    } catch (error) {
      if (error?.name === "AbortError") return null;
      return { said: App.connectUndo.refused(device, error), code: error?.code, data: error?.data };
    }
  }

  // --- The list ------------------------------------------------------------------

  // `spec`: `answer`, the chat whose copy it is, `chat`, the one on the page,
  // `own`, whether that copy is its own, and `bring()`, which asks its AI to
  // combine what clashes. Resolves once it is on the page, and rejects when the
  // computer could not be asked.
  async function follow(host, spec) {
    const uid = App.connect.user();
    let list = host._copy;
    if (!list) list = host._copy = { host, foot: element("div", "copy-foot"), said: [], stays: {}, whole: false, busy: false, turn: 0 };
    list.spec = spec;
    lists.add(list);
    const turn = ++list.turn;
    const { device, chat } = partsOf(spec.answer);
    const found = await App.connect.ask(device, "GET", `/agent/chats/${chat}/changes`);
    if (list.turn !== turn || uid !== App.connect.user()) return;
    // A list whose chat left the page would keep all of that chat in memory.
    for (const one of lists) if (one !== list && one.found && !one.host.isConnected) lists.delete(one);
    list.found = found;
    render(list);
  }

  function render(list) {
    const { spec, found, host, stays } = list;
    const all = App.projectChanges.read(found.files);
    const taken = found.taken?.id && listOf(found.taken).length ? found.taken : null;
    if (spec.own ? found.own !== true || (!all.length && !taken && !found.commits) : !all.length && !taken) {
      App.projectChanges.clear(host);
      return;
    }
    const { device, chat } = partsOf(spec.answer);
    const plain = file => !file.open && !file.replaces && !stays[file.path];
    // The answer above names its files already: what stands here at once is what needs a look.
    const folded = spec.own && !list.whole && all.some(plain);
    const ready = all.filter(file => !file.open).length, clash = all.some(file => file.open === "clash");
    const into = App.connect.project(spec.chat)?.copy && !spec.own ? "Bring into the copy" : "Bring into the project";
    list.taken = taken;
    footOf(list, { folds: spec.own && all.some(plain), folded, taken, commits: found.commits });
    App.projectChanges.draw(host, {
      files: all.map(file => ({ ...file, ...(stays[file.path] ? { stays: stays[file.path] } : {}), ...(folded && plain(file) ? { hidden: true } : {}) })),
      title: counted(all.length, "1 file not in your project yet", "{count} files not in your project yet"),
      action: ready ? { label: into, run: () => take(list) } : clash ? { label: "Have the AI combine them", run: () => list.spec.bring() } : null,
      look: file => App.connect.ask(device, "POST", `/agent/chats/${chat}/changes/look`, { path: file.path }),
      foot: list.foot,
    });
  }

  function footOf(list, { folds, folded, taken, commits }) {
    const held = list.foot.contains(document.activeElement) ? document.activeElement.dataset.focus : "";
    const link = (key, label, run) => {
      const node = given(element("button", "text-link", [t(label)]));
      Object.assign(node, { type: "button" });
      node.dataset.focus = key;
      node.addEventListener("click", () => run(node));
      return node;
    };
    const said = list.said.map(line => given(element("p", "agent-changes-why", [line])));
    if (said.length) said[0].setAttribute("role", "status");
    // A commit never comes along, only the files do.
    const git = Number.isSafeInteger(commits) && commits > 0 ? [given(element("p", "agent-changes-why", [counted(commits, "1 commit stays in the copy.", "{count} commits stay in the copy.")]))] : [];
    const links = [
      ...(folds ? [link("fold", folded ? "Show files" : "Hide files", () => { list.whole = folded; render(list); })] : []),
      ...(taken ? [link("back", "Take the files out of the project again", node => busy(list, node, () => back(list)))] : []),
      ...(list.spec.own ? [link("drop", "Discard the copy", node => busy(list, node, () => drop(list.spec.chat, list)))] : []),
    ];
    list.foot.replaceChildren(...said, ...git, ...(links.length ? [element("div", "copy-ways", links)] : []));
    if (held) list.foot.querySelector(`[data-focus="${held}"]`)?.focus({ preventScroll: true });
  }

  // One step at a time, however often somebody clicks.
  async function busy(list, node, run) {
    if (list.busy) return;
    list.busy = true;
    node?.setAttribute("aria-busy", "true");
    try { await run(); } finally {
      list.busy = false;
      node?.removeAttribute("aria-busy");
    }
  }

  function tell(list, said, stays = {}) {
    Object.assign(list, { said, stays });
    render(list);
  }

  // Another window may have discarded the copy: the computer names the chat's project as it is.
  function refused(list, { said, data }) {
    const { spec } = list;
    if (spec.own && data?.project && data.project.copy !== true) gone(spec.chat, data.project);
    else tell(list, [said]);
  }

  const take = list => busy(list, list.host.querySelector(".agent-changes-action"), async () => {
    const focused = list.host.contains(document.activeElement);
    const done = await post(list.spec.answer, "take", {});
    if (!done) return;
    if (done.said) { refused(list, done); return; }
    const files = listOf(done), came = files.filter(file => file.done === true).length;
    const stays = Object.fromEntries(files.filter(file => file.done !== true && !["clash", "guarded", "unreadable", "rest"].includes(file.why)).map(file => [file.path, reason(file.why)]));
    await settle(list, [...(came ? [counted(came, "1 file is in the project now.", "{count} files are in the project now.")] : []),
      ...(files.some(file => file.why === "rest") ? [t(REST)] : [])], stays);
    // The button may have gone with the files.
    if (focused && !list.host.contains(document.activeElement)) (list.host.querySelector(".agent-changes-action") || list.foot.querySelector('[data-focus="back"]'))?.focus({ preventScroll: true });
  });

  async function back(list) {
    const done = await post(list.spec.answer, "back", { take: list.taken?.id || "" });
    if (!done) return;
    if (done.said && done.code !== "undo_gone") { refused(list, done); return; }
    const kept = listOf(done).filter(file => file.back !== true);
    const nameOf = file => file.path.slice(file.path.lastIndexOf("/") + 1).slice(0, 200);
    await settle(list, done.said ? [done.said] : [...kept.slice(0, SHOWN).map(file => `${nameOf(file)}: ${reason(file.why)}`),
      ...(kept.length > SHOWN ? [counted(kept.length - SHOWN, "One more file stays as it is.", "{count} more files stay as they are.")] : [])]);
  }

  // The computer says what there is now, here and in every other list of the chat.
  async function settle(list, said, stays = {}) {
    Object.assign(list, { said, stays });
    const { chat } = list.spec;
    await Promise.allSettled([...lists].filter(one => one.host.isConnected && one.spec.chat === chat).map(one => follow(one.host, one.spec)));
    App.connectPanel?.refresh();
  }

  // --- Without the copy --------------------------------------------------------------

  // Also from the panel, where nothing was changed and no list stands.
  async function drop(chat, list = null) {
    let done = await post(chat, "drop", {});
    if (done?.code === "copy_unsaved") {
      const files = Number.isSafeInteger(done.data?.files) ? done.data.files : 0;
      const lost = [...(files ? [counted(files, "1 file is only in this copy.", "{count} files are only in this copy.")] : []), ...(done.data?.git || !files ? [t("Commits of this copy may be nowhere else.")] : [])];
      if (!await App.confirm({ title: t("Discard the copy?"), body: `${lost.join(" ")} ${t("They would be gone for good.")}`, danger: true, confirmLabel: t("Discard") })) return;
      done = await post(chat, "drop", { sure: true });
    }
    if (!done) return;
    if (done.said) {
      if (list) tell(list, [done.said]);
      else App.toast?.({ message: done.said });
      return;
    }
    gone(chat, done.project);
  }

  function gone(chat, project) {
    App.connect.learn(chat, project);
    App.connectAccess.dropped(chat);
    for (const one of lists) if (one.spec.own && one.spec.chat === chat) { App.projectChanges.clear(one.host); lists.delete(one); }
    App.connect.changed();
    App.toast?.({ message: t("The copy is gone. This chat works in the project now.") });
  }

  window.addEventListener("consensio:auth-state", () => {
    for (const list of lists) { list.turn += 1; App.projectChanges.clear(list.host); }
    lists.clear();
  });
  App.connectCopy = Object.freeze({ follow, drop });
})();
