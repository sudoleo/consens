// =====================================================================
// connect-warm.js
// While the person writes to one of their own plans, the program of that plan
// opens on their computer (connect/runs.mjs warmUp), so that Send does not
// have to wait for it. Nothing of what is written leaves the page for this,
// and no model is asked: the computer hears where the message will go and
// what it will be asked with.
//
// A new chat gets its id there on the way, which its first message then uses.
//
// Exports: window.App.connectWarm
//   take(device)   the id of the chat made for the message that goes out now,
//                  once, or ""
// =====================================================================
(function () {
  "use strict";
  const App = window.App = window.App || {};
  // So long nothing is said again, as long as nothing changes.
  const AGAIN_MS = 60_000;
  // The computer keeps an unused chat for five minutes after the last word of it.
  const KEEPS_MS = 2 * 60_000;

  let said = { key: "", at: 0 }, spare = null, pending = null;
  const field = () => document.getElementById("questionInput");
  const now = () => performance.now();
  const current = () => (spare && spare.uid === App.connect.user() && now() - spare.at < KEEPS_MS ? spare : null);

  // Where the message in the field will go and with what, or null where it
  // begins no answer of a plan, or one that nobody can open ahead.
  function wanted() {
    const agent = App.agentChat, registry = App.runRegistry;
    if (!agent?.isSelected() || agent.answering() || App.aiConsent?.needed() || App.connectSeveral?.chosen().length) return null;
    const pick = agent.pick(), own = pick && App.connect.entry(pick);
    const device = own?.available && App.connect.devices().find(item => item.id === own.device_id);
    if (!device?.warm || own.plan === "auto") return null;
    const chat = registry.getSelectedConversationIdentity()?.chatId || "";
    if (chat ? App.connect.chat(chat)?.device !== own.device_id || App.connect.isTemporary(chat) : App.temporaryChat?.armed() || App.temporaryChat?.unanswered()) return null;
    // What a new chat's project has to say reaches the computer with its first message, and so does the wish for a copy.
    if (!chat && App.chatProjects?.guiding()) return null;
    if (App.connectAccess?.apart(own.device_id, chat)) return null;
    const project = App.connectAccess?.known(own.device_id, chat);
    const check = App.planChecker?.wish(own.plan, own.device_id);
    let timezone = "";
    try { timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch (_) { /* the computer has its own */ }
    return { device: own.device_id, chat, body: { model_id: pick.model_id, reasoning_effort: document.getElementById("agentReasoningEffort")?.value || "default",
      timezone, ...(device.access ? { raises: true } : {}), ...App.nextMessage?.asked(), ...(project ? { project } : {}), ...(check ? { check } : {}) } };
  }

  // Resolves to the id of the chat the program opens for, "" where there is none.
  async function warm({ device, chat, body }, known) {
    const sign = App.connect.inFiles(chat, body.project) || App.connectAccess?.of(device)?.key.state === "allowed";
    const { chat_id: id } = await App.connect.ask(device, "POST", "/chats/warm", { ...body, ...(known ? { chat_id: App.connect.chat(known).chat } : {}) }, { sign });
    return App.connect.chatId(device, id);
  }

  async function tell() {
    const uid = App.connect.user(), wish = uid && !pending && field()?.value.trim() && wanted();
    if (!wish) return;
    const key = JSON.stringify([uid, wish]);
    if (said.key === key && now() - said.at < AGAIN_MS) return;
    said = { key, at: now() };
    const before = current()?.device === wish.device ? current().id : "";
    pending = warm(wish, wish.chat || before).catch(() => null);
    const id = await pending;
    pending = null;
    if (wish.chat || App.connect.user() !== uid) return;
    spare = id ? { id, uid, device: wish.device, at: now() } : null;
  }

  async function take(device) {
    // On its way it is there sooner than a chat asked for now.
    if (pending) await pending;
    const found = current();
    if (found?.device !== device) return "";
    spare = null;
    said = { key: "", at: 0 };
    return found.id;
  }

  // Only what somebody writes: a draft that comes back with the page opens nothing.
  document.addEventListener("input", event => {
    if (event.target === field() && (event.isTrusted || App.nativeChat?.isEdit(event))) tell();
  });

  App.connectWarm = Object.freeze({ take });
  // The first letters can be what brought this file (bundles.json `wakes`).
  if (document.activeElement === field() && navigator.userActivation?.hasBeenActive) tell();
})();
