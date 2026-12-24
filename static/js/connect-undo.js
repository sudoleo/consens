// App.connectUndo: takes back what an answer changed in a folder on the user's
// computer, and brings it back again (docs/connect.md, "Zurücknehmen").
// changed-files.js has the buttons; the computer decides file by file and says
// which ones stay as they are.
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

  const why = code => t(Object.hasOwn(STAYS, code) ? STAYS[code] : STAYS.failed);

  function refused(device, error) {
    const code = error?.code;
    if (code === "folder_busy") {
      const title = typeof error.data?.title === "string" ? error.data.title.slice(0, 200) : "";
      return title ? t("“{title}” is still working in this folder. Try again after that.", { title }) : t("A chat is still working in this folder. Try again after that.");
    }
    return code === "undo_gone" ? t("The earlier versions aren’t kept anymore.")
      : code === "access_denied" ? t(STAYS.access)
      : code === "folder_gone" ? t("The folder isn’t there anymore, or another one is in its place.")
      : App.connectAccess.unproven(device, code) || App.connectAccess.unreached(device, error);
  }

  // `turn.changes.files` is the page's own copy: what the computer says about
  // each file is written there, so the chat drawn again shows the same.
  async function step(turn, { back, paths }) {
    const { device, chat } = App.connect.chat(turn.plan_chat);
    if (!await App.connectAccess.ready(device)) return null;
    let found;
    try {
      found = await App.connect.ask(device, "POST", `/agent/chats/${chat}/turns/${turn.id || turn.turn_id}/undo`, { back, ...(paths ? { paths } : {}) }, { sign: true });
    } catch (error) {
      if (error?.name === "AbortError") throw error;
      return { said: refused(device, error) };
    }
    const said = new Map((Array.isArray(found?.files) ? found.files : []).map(file => [file?.path, file]));
    const stays = {};
    for (const file of turn.changes.files) {
      const one = said.get(file.path);
      if (!one) continue;
      if (one.back === true) file.back = true; else delete file.back;
      if (one.why) stays[file.path] = why(one.why);
    }
    const notes = [];
    if (!paths && back) {
      if (turn.changes.more) notes.push(t("Files that aren’t listed here stay as they are."));
      // No warning before it: only who asks for everything has to know what is not in it.
      if ((turn.agent_activity || []).some(item => item.name === "vm_exec")) notes.push(t("What commands did outside this folder can’t be taken back."));
    }
    return { stays, said: notes.join(" ") };
  }

  // connect-copy.js says the same of what it brings over.
  App.connectUndo = Object.freeze({ step, refused, stays: why });
})();
