// App.connectCopy: what a chat changed in its copy of a project on the user's
// computer, and the ways out of it: into the project, back again, and gone
// (docs/connect.md, "Ein Chat in eigener Kopie"). That copy is a worktree in a
// project with Git: its branch is merged by a click, or goes into a pull request. The computer writes; it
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
  const replacing = new Set();
  const discarding = new Set();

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
  const counted = (count, one, many, more = {}) => (count === 1 ? t(one, more) : t(many, { ...more, count }));
  const reason = why => (Object.hasOwn(WHY, why) ? t(WHY[why]) : App.connectUndo.stays(why));
  const partsOf = chat => App.connect.chat(chat);
  const listOf = found => (Array.isArray(found?.files) ? found.files.filter(file => typeof file?.path === "string") : []);

  // Resolves to the answer, or to { said } where the computer did not do it;
  // null where the person did not approve this browser.
  async function post(chat, step, body) {
    const { device, chat: id } = partsOf(chat);
    if (!await App.connectAccess.ready(device)) return null;
    const tracked = step === "merge" || step === "drop";
    const uid = App.connect.user();
    try {
      let next = tracked ? { ...body, wait: true } : body;
      for (;;) {
        const result = await App.connect.ask(device, "POST", `/agent/chats/${id}/copy/${step}`, next, { sign: true });
        if (uid !== App.connect.user()) return null;
        if (!tracked || result?.status !== "working") return result;
        if (!/^[0-9a-f]{32}$/.test(result.check || "")) throw new Error();
        // Only a signed status read may follow a pending write.
        next = { check: result.check };
      }
    } catch (error) {
      if (error?.name === "AbortError") return null;
      if (tracked && (error?.name === "TimeoutError" || !error?.code || ["device_offline", "copy_unknown_result", "program_error"].includes(error.code))) {
        return { said: t("Connect may still be working. Open Chat details to check the result before trying again."), code: "uncertain" };
      }
      return { said: App.connectUndo.refused(device, error), code: error?.code, data: error?.data };
    }
  }

  // --- A worktree ----------------------------------------------------------------

  // How its branch stands for the way into the project, believed as little as everything else from there. Null for a copy.
  const PRINT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
  function treeOf(found) {
    const raw = found?.tree, name = value => typeof value === "string" && value.length <= 500 ? value : "", count = value => Number.isSafeInteger(value) && value > 0 ? value : 0;
    // A program from before this knew neither what is open nor where it would go.
    if (!raw || typeof raw !== "object" || !("into" in raw)) return null;
    const tree = { branch: name(raw.branch), commit: raw.commit, commits: count(raw.commits), open: count(raw.open), into: name(raw.into), head: raw.head, seen: raw.seen, to: name(raw.to), more: Math.max(0, count(raw.brings) - count(raw.commits)), lacks: count(raw.lacks), remote: raw.remote === true };
    return { ...tree, waits: tree.commits + tree.open > 0, merges: Boolean(tree.branch && tree.into && tree.branch !== tree.into && PRINT.test(tree.commit) && PRINT.test(tree.head) && /^[0-9a-f]{64}$/.test(tree.seen)) };
  }
  const madeOf = ({ commits, open }) => [commits && counted(commits, "1 commit", "{count} commits"), open && counted(open, "1 file not committed", "{count} files not committed")].filter(Boolean).join(", ");

  // Merged as it was shown: whatever came since is another question.
  const merge = (list, node) => busy(list, node, async () => {
    const tree = treeOf(list.found), { spec } = list;
    if (!tree?.merges || !tree.waits) return;
    const extra = tree.more || (tree.to && tree.to !== tree.into);
    if (extra && !await App.confirm({ title: t("Apply changes to your project?"), confirmLabel: t("Apply"),
      body: t("The project is now on {branch}. Changes from outside this chat may also be included. Review the changes first.", { branch: tree.into }),
      note: t("consens checks whether the changes fit before applying them on this computer. Nothing is published.") })) return;
    const { branch, commit, open, seen, into, head } = tree;
    const done = await post(spec.answer, "merge", { shown: { branch, commit, open, seen, into, head } });
    if (!done) return;
    if (!done.said) {
      App.toast?.({ message: t("Changes applied to your project on this computer.") });
      await settle(list, []);
      return;
    }
    const files = (Array.isArray(done.data?.files) ? done.data.files : []).filter(name => typeof name === "string"), some = files.slice(0, SHOWN).join(", ") + (files.length > SHOWN ? " …" : "");
    // A conflict can follow a successful commit in the chat. The next click
    // needs that new snapshot even if the person declines help.
    if (["merge_conflict", "merge_open"].includes(done.code)) await settle(list, []);
    const apart = done.code === "merge_open" && some;
    // The person can be in another chat by now, and a question about "this chat" would be about that one.
    const here = list.host.isConnected;
    if (done.code === "merge_checks" && here && spec.order) {
      const checks = await App.confirm({ title: t("Your project requires extra checks"), confirmLabel: t("Have the AI prepare the changes"),
        body: t("Your project is unchanged. The AI can run the checks here. Afterwards, choose “Bring into the project” again.") });
      if (checks && list.host.isConnected) spec.order(t("Commit the open changes."));
      return;
    }
    const conflict = t("The same lines changed in both places. Your project is unchanged.");
    if (done.code === "merge_conflict" && here && spec.order) {
      const combine = await App.confirm({ title: t("Keep both changes?"), confirmLabel: t("Have the AI combine them"),
        body: [conflict, t("The AI can combine both versions in this chat. You can review the result before applying it."), some].filter(Boolean).join(" ") });
      if (combine && list.host.isConnected) spec.order(t("Combine the latest project changes with mine in this chat only. Keep both versions where possible and ask me if a choice is needed. Leave the project itself unchanged."));
      return;
    }
    if (done.code === "merge_full" && here) {
      if (await App.confirm({ title: t("Your computer is low on space."), body: t("There isn’t enough free space on your computer to apply the changes. Nothing was lost. Free up some space and try again."), confirmLabel: t("Show backups") })) App.connectStrain.saved();
      return;
    }
    if (["merge_structure", "merge_volume"].includes(done.code) && here && spec.order) {
      const look = await App.confirm({ title: t("Connect can’t apply these changes itself"), confirmLabel: t("Have the chat check the files"),
        body: t(done.code === "merge_volume" ? "Connect can’t safely replace files on this drive. Your project is unchanged. The chat can check the files and explain the next steps." : "These changes affect links, submodules or folder names. Your project is unchanged. The chat can check the files and explain the next steps.") });
      if (look && list.host.isConnected) spec.order(t("Connect can’t bring this chat’s branch into the project by itself. Check which files are the reason and explain the safest way step by step. Do not change any files or publish anything."));
      return;
    }
    // No help with the overlap: nobody edited anything there.
    if (apart && done.data?.linked === true) {
      await settle(list, [t("Your project is unchanged. {files} also exists under a second name on your computer (a hard link). Connect would part the two and doesn’t replace such a file. Remove the second name, or merge the branch in your Git app.", { files: some })]);
      return;
    }
    const taken = listOf(list.found?.taken).length > 0;
    const said = { merge_conflict: conflict, merge_checks: t("Your project requires extra checks"),
      merge_structure: t("Connect can’t safely apply this change to names, links or folders. Keep the copy and merge its branch in your Git app."),
      merge_volume: t("Connect can’t safely replace files on this drive. Keep the copy and merge its branch in your Git app."),
      merge_moved: t("The changes have moved on. Review them again before applying."),
      merge_staged: t("A file has a different version staged in Git. Both versions are still in the chat’s folder. Check the file and save the version you want in Git before trying again."),
      merge_recover: t("Connect couldn’t finish applying the changes. What it replaced is under Settings → Connections → Show backups. Close programs using this project and try again."),
      merge_full: t("There isn’t enough free space on your computer to apply the changes. Nothing was lost. Free up some space and try again."),
      merge_pending: done.data?.lock ? t("Git is busy in your project. Try again in a moment. If nothing is running there any more, a program was stopped halfway: then delete the file {lock}.", done.data)
        : t("Another update is in progress in your project. Finish it first, then try again."),
      merge_open: t("Connect couldn’t safely replace {files}. Nothing was overwritten. Check those files in your project before trying again.", { files: some }) + (taken ? ` ${t("Some came from this worktree before: open the list and choose “Take the files out of the project again”.")}` : ""),
      merge_unable: t("consens couldn’t apply these changes. Open the changes and check the Git details.") }[done.code === "merge_open" && !apart ? "merge_unable" : done.code] || done.said;
    if (apart && here && spec.order && !taken) {
      const help = await App.confirm({ title: t("Your edits are safe"), body: said, confirmLabel: t("Show me how to keep both") });
      if (help && list.host.isConnected) spec.order(t("Explain how I can keep my edits and safely apply this chat’s changes. Check the overlap first. Do not change any files or publish anything."));
      return;
    }
    await settle(list, [said]);
    if (!list.host.isConnected) App.toast?.({ message: said, tone: "error" });
  });

  function pull(list) {
    const { open, to, branch } = treeOf(list.found) || {};
    // The AI can be on another branch by the time it reads this.
    list.spec.order?.(to ? t(open ? "Commit the open changes, push the branch {branch} and open a pull request into {to}." : "Push the branch {branch} and open a pull request into {to}.", { branch, to })
      : t(open ? "Commit the open changes, push the branch {branch} and open a pull request." : "Push the branch {branch} and open a pull request.", { branch }));
  }

  function waysOf(list, tree) {
    const button = (label, className, run) => {
      const node = given(element("button", className, [label]));
      node.type = "button";
      node.dataset.focus = className.includes("is-quiet") ? "pull" : "merge";
      node.addEventListener("click", () => run(node));
      return node;
    };
    if (!tree.waits) return [];
    const apply = button(t("Bring into the project"), "connect-btn is-small is-light copy-apply", node => merge(list, node));
    const mark = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    mark.setAttribute("viewBox", "0 0 24 24");
    mark.setAttribute("aria-hidden", "true");
    const path = document.createElementNS(mark.namespaceURI, "path");
    path.setAttribute("d", "M3 7a2 2 0 0 1 2-2h4l2.5 2.5H19a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z M9 13l2 2 4-4");
    mark.append(path);
    apply.prepend(mark);
    return [...(tree.merges ? [apply] : []),
      ...(tree.remote && tree.branch && list.spec.order ? [button(tree.to ? t(tree.open ? "Commit, push and open a pull request into {branch}" : "Push and open a pull request into {branch}", { branch: tree.to }) : t(tree.open ? "Commit, push and open a pull request" : "Push and open a pull request"), `connect-btn is-small${tree.merges ? " is-quiet" : ""}`, () => pull(list))] : [])];
  }

  // --- The list ------------------------------------------------------------------

  // `spec`: `answer`, the chat whose copy it is, `chat`, the one on the page,
  // `own`, whether that copy is its own, and `bring()`, which asks its AI to
  // combine what clashes, `apart`, that the panel has it as a level of its own,
  // where nothing is folded. Resolves once it is on the page, and rejects when the
  // computer could not be asked.
  async function follow(host, spec) {
    const uid = App.connect.user();
    let list = host._copy;
    if (!list) list = host._copy = { host, foot: element("div", "copy-foot"), said: [], stays: {}, busy: false, turn: 0 };
    list.spec = spec;
    lists.add(list);
    const turn = ++list.turn;
    const { device, chat } = partsOf(spec.answer);
    let found;
    try {
      found = await App.connect.ask(device, "GET", `/agent/chats/${chat}/changes${App.connect.devices().find(one => one.id === device)?.recovery ? "?preview=1" : ""}`);
    } catch (error) {
      if (list.turn !== turn || uid !== App.connect.user() || !lists.has(list)) return;
      if (spec.inline && !spec.apart) {
        list.summary = { files: 0, error: t("Connect couldn’t check the copy. Check which changes reached the project.") };
        App.connectPanel?.refresh();
      }
      throw error;
    }
    if (list.turn !== turn || uid !== App.connect.user()) return;
    // A list whose chat left the page would keep all of that chat in memory.
    for (const one of lists) if (one !== list && one.found && !one.host.isConnected) lists.delete(one);
    if (found.checking && Array.isArray(found.previewFiles)) found = { ...found, files: found.previewFiles };
    list.found = found;
    render(list);
    clearTimeout(list.refresh);
    if (found.checking || ["pending", "waits"].includes(found.delivery)) {
      list.delay = Math.min(30000, (list.delay || 500) * 2);
      list.refresh = setTimeout(() => {
        if (list.turn !== turn || !host.isConnected || uid !== App.connect.user() || !lists.has(list)) return;
        follow(host, spec).then(() => App.connectPanel?.refresh()).catch(() => { spec.lost = true; });
      }, list.delay);
    } else list.delay = 0;
  }

  function render(list) {
    const { spec, found, host, stays } = list;
    list.summary = null;
    const summary = spec.inline && !spec.apart;
    if (spec.own && found.own === true && found.missing === true) {
      // The panel already offers replacement alongside the folder.
      if (summary) return;
      const button = given(element("button", "text-link", [t("Create a new copy")]));
      button.type = "button";
      button.addEventListener("click", () => busy(list, button, () => replace(spec.chat)));
      list.foot.replaceChildren(
        given(element("p", "agent-changes-why", [t("The working copy is missing. If its drive is disconnected, reconnect it first.")])),
        element("div", "copy-ways", [button]),
      );
      App.projectChanges.draw(host, { foot: list.foot });
      return;
    }
    const { files: all, total } = App.projectChanges.preview(found.files), tree = spec.own && found.own === true ? treeOf(found) : null;
    if (found.checking === true) {
      if (summary) { list.summary = { files: total }; return; }
      list.foot.replaceChildren(given(element("p", "agent-changes-why", [t("Checking file contents… You can keep using the chat.")])));
      App.projectChanges.draw(host, { files: all, total, title: t("Checking changes…"), foot: list.foot });
      return;
    }
    if (tree && summary) {
      if (tree.waits) list.summary = { files: total, branch: tree.branch };
      return;
    }
    const pending = ["pending", "waits"].includes(found.delivery);
    const detached = !spec.own && found.detached === true;
    const taken = !detached && found.taken?.id && listOf(found.taken).length ? found.taken : null;
    if (spec.own ? found.own !== true || (!all.length && !taken && !found.commits && !tree?.waits && !pending) : !all.length && !taken) {
      App.projectChanges.clear(host);
      return;
    }
    if (summary) {
      list.summary = { files: total };
      return;
    }
    const { device, chat } = partsOf(spec.answer);
    if (tree) {
      // An earlier version wrote files of worktrees into the project. That can still be taken back.
      list.taken = taken;
      footOf(list, { taken, tree });
      App.projectChanges.draw(host, { files: all.map(file => ({ ...file, open: "", clash: false })), total, foot: list.foot, title: !total ? t("Changes in this chat") : counted(total, "1 file differs from your project", "{count} files differ from your project"),
        look: file => App.connect.ask(device, "POST", `/agent/chats/${chat}/changes/look`, { path: file.path }) });
      return;
    }
    const ready = all.filter(file => !file.open).length, clash = all.some(file => file.open === "clash");
    const into = App.connect.project(spec.chat)?.copy && !spec.own ? "Bring into the copy" : "Bring into the project";
    list.taken = taken;
    if (pending) list.foot.replaceChildren(given(element("p", "agent-changes-why", [t("Once the project folder is free, Connect applies changes that don’t conflict.")])));
    else if (detached) list.foot.replaceChildren(given(element("p", "agent-changes-why", [t("This answer’s target is no longer available. You can still view its changes.")])));
    else footOf(list, { taken, commits: found.commits, tree: found.tree });
    App.projectChanges.draw(host, {
      files: all.map(file => ({ ...file, ...(stays[file.path] ? { stays: stays[file.path] } : {}) })),
      fold: spec.apart ? "" : JSON.stringify([spec.answer, spec.turn]),
      total,
      title: pending ? t("Changes will be applied automatically") : !total ? t("Working copy")
        : counted(total, "1 file not in your project yet", "{count} files not in your project yet"),
      action: detached || pending ? null : ready ? { label: into, run: () => take(list) } : clash ? { label: "Have the AI combine them", run: () => list.spec.bring() } : null,
      look: file => App.connect.ask(device, "POST", `/agent/chats/${chat}/changes/look`, { path: file.path }),
      foot: list.foot,
    });
  }

  function footOf(list, { taken, commits, tree }) {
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
    // A commit never comes along, only the files do. That of a worktree is in the project's Git already.
    const branch = typeof tree?.branch === "string" ? tree.branch.slice(0, 200) : "", ways = tree?.waits !== undefined ? waysOf(list, tree) : [];
    const git = tree?.waits !== undefined ? [
      given(element("p", "agent-changes-why", [!tree.waits ? t("{branch} has everything of this worktree.", { branch: tree.into || t("Your project") }) : branch ? t("On the branch {branch}, not in your project yet: {made}", { branch, made: madeOf(tree) }) : t("In a worktree on no branch, not in your project yet: {made}", { made: madeOf(tree) })])),
      ...(tree.lacks ? [given(element("p", "agent-changes-why", [counted(tree.lacks, "It began with what the server has. 1 commit was only in your project and is not in it.", "It began with what the server has. {count} commits were only in your project and are not in it.")]))] : []),
    ] : branch && Number.isSafeInteger(tree.commits) && tree.commits > 0
      ? [given(element("p", "agent-changes-why", [counted(tree.commits, "1 commit is on the branch {branch}.", "{count} commits are on the branch {branch}.", { branch })]))]
      : Number.isSafeInteger(commits) && commits > 0 ? [given(element("p", "agent-changes-why", [counted(commits, "1 commit stays in the copy.", "{count} commits stay in the copy.")]))] : [];
    const links = [
      ...(taken ? [link("back", "Take the files out of the project again", node => busy(list, node, () => back(list)))] : []),
      ...(list.spec.own ? [link("drop", tree?.waits === undefined ? "Discard the copy" : "Discard the worktree", node => busy(list, node, () => drop(list.spec.chat, list)))] : []),
    ];
    const actions = ways.length ? [element("div", "copy-ways is-branch", ways.slice(0, 1))] : [];
    if (tree?.waits !== undefined) {
      const details = element("details", "copy-git", [given(element("summary", "", [t("Git details")])), ...git, ...ways.slice(1)]);
      details.open = Boolean(list.foot.querySelector("details[open]")) || !tree.merges;
      git.splice(0, git.length, details);
    }
    list.foot.replaceChildren(...said, ...actions, ...git, ...(links.length ? [element("div", "copy-ways", links)] : []));
    if (held) list.foot.querySelector(`[data-focus="${held}"]`)?.focus({ preventScroll: true });
  }

  // One step at a time, however often somebody clicks.
  async function busy(list, node, run) {
    if (list.busy) return;
    list.busy = true;
    node?.setAttribute("aria-busy", "true");
    const progress = given(element("p", "agent-changes-why", [t("Checking files… You can keep working in other chats.")]));
    progress.setAttribute("role", "status");
    const timer = setTimeout(() => list.foot.append(progress), 700);
    try { await run(); } finally {
      clearTimeout(timer);
      progress.remove();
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
    const words = App.connect.project(list.spec.chat)?.copy && !list.spec.own ? ["1 file is in this chat’s own folder now, not in your project yet.", "{count} files are in this chat’s own folder now, not in your project yet."] : ["1 file is in the project now.", "{count} files are in the project now."];
    await settle(list, [...(came ? [counted(came, ...words)] : []),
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
    tell(list, said, stays);
    const { chat } = list.spec;
    await Promise.allSettled([...lists].filter(one => one.host.isConnected && one.spec.chat === chat).map(one => follow(one.host, one.spec)));
    App.connectPanel?.refresh();
  }

  // Replacing a missing copy must not send a message or resume a task.
  async function replace(chat) {
    if (replacing.has(chat)) return;
    const uid = App.connect.user();
    const here = () => uid === App.connect.user() && (!App.connectPanel?.chat || App.connectPanel.chat() === chat);
    const changed = () => t("The folders or access have changed. Check the project and its copy again.");
    replacing.add(chat);
    try {
      const offer = await post(chat, "replace", {});
      if (!offer || !here()) return;
      const { project, copy, seen } = offer.data || {};
      const current = App.connect.project(chat);
      if (offer.code !== "copy_missing" || !/^[0-9a-f]{16}$/.test(copy) || !/^[0-9a-f]{64}$/.test(seen)
          || !project?.copy || !project.id || project.id !== current?.id || project.access !== current.access || !current.copy) {
        App.toast?.({ message: offer.code === "folder_busy" ? offer.said : changed() });
        return;
      }
      const yes = await App.confirm({
        title: t("Create a new working copy?"),
        body: t("This chat will use a fresh copy of “{project}”. Changes that were only in the missing copy won’t be included. If it returns, it will stay untouched. Earlier tasks will stay paused. Changes from earlier answers can no longer be applied or undone here.", { project: project.name }),
        confirmLabel: t("Create a new copy"),
      });
      if (!yes || !here()) return;
      const done = await post(chat, "replace", { sure: true, copy, seen });
      if (!done || uid !== App.connect.user()) return;
      if (done.status === "success" && done.project?.copy === true) {
        App.connect.learn(chat, done.project);
        App.connect.changed();
        App.toast?.({ message: t("The new copy is ready. Send a new message when you’re ready to continue.") });
      } else {
        const message = done.code === "folder_busy" && done.data?.undoPending === true
          ? t("A file change may not have been fully undone. Check that the affected drives are connected, then try again.")
          : done.code === "copy_large" ? t("This project is too large for a copy of its own")
          : done.code === "disk_full" ? t("There isn’t enough space left in the workspace.")
          : ["folder_gone", "copy_missing"].includes(done.code) ? changed() : done.said || changed();
        App.toast?.({ message });
      }
    } finally {
      replacing.delete(chat);
      if (uid === App.connect.user()) {
        App.connectPanel?.checkCopy?.(chat);
        await Promise.allSettled([...lists].filter(one => one.host.isConnected && one.spec.chat === chat).map(one => follow(one.host, one.spec)));
        if (here()) App.connectPanel?.refresh();
      }
    }
  }

  // --- Without the copy --------------------------------------------------------------

  // Also from the panel, where nothing was changed and no list stands.
  async function drop(chat, list = null) {
    if (discarding.has(chat)) return;
    discarding.add(chat);
    App.connectPanel?.refresh();
    try { await discard(chat, list); }
    finally { discarding.delete(chat); App.connectPanel?.refresh(); }
  }

  async function discard(chat, list) {
    const tree = App.connect.project(chat)?.tree === true || Boolean(treeOf(list?.found));
    const request = async body => {
      const timer = setTimeout(() => App.toast?.({ message: t("Checking changes…") }), 1500);
      try { return await post(chat, "drop", body); }
      finally { clearTimeout(timer); }
    };
    let done = await request({});
    let previous;
    while (done?.code === "copy_unsaved") {
      const { copy, seen, files, git } = done.data || {};
      // A server without a snapshot would apply a bare yes to any later copy.
      if (typeof copy !== "string" || !copy || typeof seen !== "string" || !seen || !Number.isSafeInteger(files) || files < 0 || typeof git !== "boolean") {
        done.said = t("Update Connect on your computer before discarding this copy.");
        break;
      }
      const lines = [];
      if (previous) lines.push(previous === copy ? t("The copy or project has changed. Check again before discarding.") : t("This chat now has a different copy."));
      if (files) lines.push(tree ? counted(files, "1 file is only in this worktree and not committed.", "{count} files are only in this worktree and not committed.") : counted(files, "1 file is only in this copy.", "{count} files are only in this copy."));
      if (git) lines.push(t("Commits or unfinished Git operations may exist only in this copy."));
      if (done.data.whole) lines.push(t("Connect will keep the whole folder, including its Git data if present."));
      else if (!Number.isSafeInteger(done.data.bytes) || files || git) lines.push(done.data.savesFiles === true && (files || git) ? t("Connect saves files that exist only here in a separate folder. If it cannot verify or save everything, it keeps the copy.") : files || git ? t("They would be gone for good.") : tree ? t("The folder of the worktree goes. The chat will continue in the project.") : t("This will delete the copy. The chat will continue in the project."));
      if (Number.isSafeInteger(done.data.bytes)) {
        lines.push(t("Connect sets this folder aside (file size about {size} MB). You can find it under Settings → Connections → Show backups.", { size: Math.max(1, Math.ceil(done.data.bytes / 1048576)) }));
        if (done.data.dependencies) lines.push(t("This may include installed packages."));
      }
      if (tree) lines.push(t("What is committed stays on its branch."));
      if (!await App.confirm({ title: t(tree ? "Discard the worktree?" : "Discard the copy?"), body: lines.join(" "), danger: true, confirmLabel: t("Discard") })) return;
      previous = copy;
      done = await request({ sure: true, copy, seen });
    }
    if (!done) return;
    if (done.said) {
      const message = done.code === "copy_busy" ? t("Connect couldn’t move the folder. Close programs using the copy, then discard it again.")
        : done.code === "copy_volume" ? t("The copy and its backup folder are on different drives. Keep the copy and move your files to the project manually.")
        : done.code === "copy_uncertain" ? t("The copy is still here. Open the chat folder, save any staged and unstaged versions separately and finish any Git operation. Check nested projects too, then try again.") : done.code === "folder_gone" ? t("Connect can’t compare the folders. Check that the project and its copy are available, then try again.") : done.said;
      if (list) tell(list, [message]);
      else App.toast?.({ message });
      return;
    }
    gone(chat, done.project, tree, done.saved);
  }

  function gone(chat, project, tree = false, saved = false) {
    App.connect.learn(chat, project);
    App.connectAccess.dropped(chat);
    for (const one of lists) if (one.spec.own && one.spec.chat === chat) { one.turn += 1; one.summary = null; App.projectChanges.clear(one.host); lists.delete(one); }
    App.connect.changed();
    App.toast?.({ message: saved ? t("The folder is set aside. This chat now works in the project.") : t(tree ? "The worktree is gone. This chat works in the project now." : "The copy is gone. This chat works in the project now.") });
  }

  window.addEventListener("consensio:auth-state", () => {
    for (const list of lists) { list.turn += 1; App.projectChanges.clear(list.host); }
    lists.clear();
  });
  // What to say while a copy is being looked through, "" where none is. `sending`: the person is told at once.
  function dropping(chat, sending = false) {
    if (!discarding.has(chat)) return "";
    if (sending) App.showPopup?.("Connect is checking the copy. Send your message when it finishes.");
    return t("Checking files… You can keep working in other chats.");
  }

  App.connectCopy = Object.freeze({ follow, drop, replace, discarding: dropping });
})();
