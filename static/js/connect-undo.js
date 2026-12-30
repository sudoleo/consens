// App.connectUndo: takes back what an answer changed in a folder on the user's
// computer (docs/connect.md, "Zurücknehmen") or in the workspace
// (docs/agent-mode.md, "Geänderte Dateien"), and brings it back again.
// changed-files.js has the buttons; the computer decides file by file and says
// which ones stay as they are. The workspace's lines are read here too.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const t = (text, vars) => App.t(text, vars);
  const STAYS = {
    changed: "It was changed again since, so it stays as it is.",
    shared: "It isn’t certain that only this answer changed it, so it stays as it is.",
    guarded: "This file decides what an AI or a program may do here, so only you can change it.",
    link: "This is a link or a file that can’t be read.",
    large: "It’s too large, so no version of it was kept.",
    kept: "The other version isn’t kept anymore.",
    access: "This chat may no longer work in this folder.",
    full: "There isn’t enough space left on your computer.",
    disk: "consens can’t change files safely on this drive, so it stays as it is.",
    denied: "Your computer doesn’t let anyone change it right now. It may be open or write-protected.",
    failed: "That didn’t work. Try again.",
  };

  const COMMITS = /\bgit\b[^\n;&|]*\s(?:commit|merge|rebase|cherry-pick|push)\b/;
  const FOLDER_GONE = "The folder isn’t there anymore, or another one is in its place.";
  // Where the computer is the workspace.
  const THERE = {
    gone: FOLDER_GONE,
    full: "There isn’t enough space left in the workspace.",
    denied: "It can’t be changed right now.",
  };

  const why = code => t(Object.hasOwn(STAYS, code) ? STAYS[code] : STAYS.failed);
  const whyThere = code => (Object.hasOwn(THERE, code) ? t(THERE[code]) : why(code));

  function busy(data) {
    const title = typeof data?.title === "string" ? data.title.slice(0, 200) : "";
    return title ? t("“{title}” is still working in this folder. Try again after that.", { title }) : t("A chat is still working in this folder. Try again after that.");
  }

  function refused(device, error) {
    const code = error?.code;
    if (code === "folder_busy") return busy(error.data);
    return code === "undo_gone" ? t("The earlier versions aren’t kept anymore.")
      : code === "access_denied" ? t(STAYS.access)
      : code === "folder_gone" ? t(FOLDER_GONE)
      : App.connectAccess.unproven(device, code) || App.connectAccess.unreached(device, error);
  }

  // --- In the workspace ---------------------------------------------------------------------

  // The chat of the answers on the page: a turn knows only its own id.
  const chatShown = () => App.runRegistry?.visible?.()?.metadata?.chatId
    || App.runRegistry?.getSelectedConversationBasis?.({ includeHistory: false })?.chatId || "";

  async function workspace(turn, path, sent = {}) {
    const user = window.auth?.currentUser;
    const token = await user.getIdToken();
    const response = await fetch(`/agent/chats/${encodeURIComponent(chatShown())}/turns/${turn.id || turn.turn_id}/${path}`,
      { ...sent, headers: { Authorization: `Bearer ${token}`, ...(sent.body ? { "Content-Type": "application/json" } : {}) } });
    if (window.auth?.currentUser?.uid !== user.uid) throw new DOMException("Account changed", "AbortError");
    const data = await App.readJson(response).catch(() => ({}));
    if (!response.ok) throw Object.assign(App.httpError(response, data), { code: data?.code, data });
    return data;
  }

  const lines = (turn, index) => workspace(turn, `changes/${index}`);

  const refusedThere = error => (error?.code === "folder_busy" ? busy(error.data)
    : error?.code === "undo_gone" ? t("The earlier versions aren’t kept anymore.")
    : error?.code === "folder_gone" ? t(FOLDER_GONE)
    : error?.code === "workspace_unavailable" ? t("The workspace is not reachable right now. Try again in a moment.")
    : t(App.userError(error, { fallback: STAYS.failed })));

  // --- The files of one answer --------------------------------------------------------------

  // `turn.changes.files` is the page's own copy: what the computer says about
  // each file is written there, so the chat drawn again shows the same.
  // `all`: the user asked for everything the list shows, also where `paths` names it.
  async function step(turn, { back, paths, all = !paths }) {
    const body = { back, ...(paths ? { paths } : {}) };
    const own = turn.plan_chat ? App.connect.chat(turn.plan_chat) : null;
    if (own && !await App.connectAccess.ready(own.device)) return null;
    let found;
    try {
      found = own ? await App.connect.ask(own.device, "POST", `/agent/chats/${own.chat}/turns/${turn.id || turn.turn_id}/undo`, body, { sign: true })
        : await workspace(turn, "undo", { method: "POST", body: JSON.stringify(body) });
    } catch (error) {
      if (error?.name === "AbortError") throw error;
      return { said: own ? refused(own.device, error) : refusedThere(error) };
    }
    const said = new Map((Array.isArray(found?.files) ? found.files : []).map(file => [file?.path, file]));
    const stays = {};
    for (const file of turn.changes.files.filter(item => !item.other)) {
      const one = said.get(file.path);
      if (!one) continue;
      if (one.back === true) file.back = true; else delete file.back;
      if (one.why) stays[file.path] = (own ? why : whyThere)(one.why);
    }
    const notes = [];
    if (all && back) {
      if (turn.changes.more) notes.push(t("Files that aren’t listed here stay as they are."));
      // No warning before it: only who asks for everything has to know what is not in it.
      const commands = (turn.agent_activity || []).filter(item => item.name === "vm_exec");
      if (commands.some(({ command }) => COMMITS.test(command || ""))) notes.push(t("Only the files went back. Commits stay in Git."));
      if (commands.length) notes.push(t("What commands did outside this folder can’t be taken back."));
    }
    return { stays, said: notes.join(" ") };
  }

  function choose(opener, copy) {
    const dialog = document.createElement("dialog");
    dialog.className = "modal confirm-dialog";
    dialog.innerHTML = `<div class="modal-content confirm-modal-content">
      <h2></h2><p></p><div class="confirm-modal-actions"></div></div>`;
    const heading = t("Rewind to before this message");
    dialog.setAttribute("aria-label", heading);
    dialog.querySelector("h2").textContent = heading;
    dialog.querySelector("p").textContent = [
      t("This message and all later ones are included. Conversation opens an earlier version in a new chat. The original stays."),
      copy ? t("Only files in this copy go back. Undo transfers separately in the project panel.") : "",
      t("Commits and changes outside the folder stay. Commands and conflicting edits may not be reversible."),
    ].filter(Boolean).join(" ");
    const actions = dialog.querySelector(".confirm-modal-actions");
    actions.style.flexDirection = "column";
    document.body.append(dialog);
    return new Promise(resolve => {
      App.modalDialog.bind(dialog, { onClose() { resolve(""); dialog.remove(); } });
      for (const [mode, words] of [["both", t("Files and conversation")], ["files", t("Files only")], ["chat", t("Conversation only")], ["", t("Cancel")]]) {
        // A branch of a copy starts from the original project. It cannot
        // resume the earlier, untransferred contents of this copy.
        if (copy && mode === "both") continue;
        const button = document.createElement("button");
        button.type = "button";
        button.className = "btn-free";
        button.textContent = words;
        button.onclick = () => { resolve(mode); App.modalDialog.close(dialog); };
        actions.append(button);
      }
      App.modalDialog.open(dialog, { opener, focus: () => actions.lastElementChild });
    });
  }

  let choosing = false;
  async function rewind(chatId, turnId, opener, current) {
    const own = App.connect.chat(chatId);
    if (!own || choosing || !current()) return;
    choosing = true;
    const ask = body => App.connect.ask(own.device, "POST", `/agent/chats/${own.chat}/turns/${turnId}/undo`, body, { sign: true, timeoutMs: 120000 });
    try {
      if (!await App.connectAccess.ready(own.device) || !current()) return;
      const registry = App.runRegistry, saved = registry.getSelectedConversationIdentity?.();
      const last = registry.visible?.()?.consensus?.completedTurn?.turn_id || (saved?.chatId === chatId && saved.turnId);
      if (!last) throw Object.assign(new Error(), { code: "chat_moved_on" });
      const preview = await ask({ back: "preview", last });
      if (!current() || !preview?.last) return;
      const mode = await choose(opener, preview.copy);
      if (!mode || !current()) return;
      if (mode !== "chat") {
        const { files } = await ask({ back: "rewind", last: preview.last });
        if (!current()) return;
        const stayed = files.filter(file => file.why);
        App.bookmarkUi?.refresh?.(chatId);
        if (stayed.length) {
          const branch = mode === "both";
          const proceed = await App.confirm({ title: t("Some files could not be fully restored"),
            ...(branch ? { confirmLabel: t("Continue in a new chat") } : { cancelLabel: null }),
            list: stayed.map(file => ({ text: [file.path, file.title, file.partial ? t("Partially restored") : why(file.why)].filter(Boolean).join(" · ") })) });
          if (!branch || !proceed) return;
        } else App.toast?.({ message: files.length ? t("File changes taken back") : t("No recorded file changes") });
      }
      if (mode === "files" || !current()) return;
      if (preview.previous) await App.chatBranch.start({ chatId, turnId: preview.previous, rewound: mode === "both" });
      else { App.agentChat.anotherChat(); App.connectAccess.like(chatId); }
    } catch (error) {
      if (current()) App.toast?.({ message: error.code === "undo_incomplete" ? t("A file comparison is missing or incomplete. No files were changed.")
        : error.code === "chat_moved_on" ? t("The chat changed. Check the latest answer and try again.") : refused(own.device, error), tone: "error" });
    } finally { choosing = false; }
  }

  // connect-copy.js says the same of what it brings over.
  App.connectUndo = Object.freeze({ step, lines, rewind, refused, stays: why });
})();
