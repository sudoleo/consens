// Files an answer of a subscription names (docs/connect.md, "Dateien in der
// Antwort"): "src/price.js:12" as code, or a link to a path of that computer,
// opens the file beside the chat at that line, a PDF as its pages and a picture
// as itself. The provider's program writes
// such links for a window on the same computer; on this page they lead nowhere.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const t = (text, vars) => App.t(text, vars);
  const FOUND = 6;
  // Also what the agent says between its steps.
  const ANSWERS = "#agentAnswerBody, #agentAnswerActivity .consensus-answer-body, .thread-history .consensus-answer-body";
  // A PDF or a picture may take a while over a phone's line.
  const WAITS_MS = 60_000;
  const PICTURE = /^image\/(?:png|jpeg|gif|webp|svg\+xml)$/;
  const PLACE = "(?:(?::|#L)\\d{1,7}(?:[:\\-\u2013]L?\\d{1,7}){0,2})?";
  // Words in code are a file only where they say so: with a folder before them or a line behind. No commands, addresses, packages or patterns.
  const FILE = String.raw`(?:[^\s:#?*"<>|{}]+\.[A-Za-z][A-Za-z0-9]{0,9}|(?:[^\s:#?*"<>|{}]+[/\\])?(?:Dockerfile|Makefile))`;
  const NAMED = new RegExp(String.raw`^(?!@|[\w-]+\.(?:com|org|net|io|de|dev|app)/)(?=.*[/\\:#])(?:[A-Za-z]:\\)?` + FILE + PLACE + "$");

  // What a link or a piece of code names, or "".
  function fileOf(node) {
    if (node.tagName === "A") {
      let href = node.getAttribute("href") || "";
      if (/^file:\/\/\//i.test(href)) href = href.slice(/^file:\/\/\/[A-Za-z]:/i.test(href) ? 8 : 7);
      else if (!href || /^(?:#|\/\/|\?)/.test(href) || (/^[a-z][a-z0-9+.-]+:/i.test(href) && !/^[A-Za-z]:[\\/]/.test(href) && !/^(?:[^:/]+\.[A-Za-z0-9]+|Dockerfile|Makefile):\d+/.test(href))) return "";
      try { return decodeURIComponent(href); } catch (_) { return href; }
    }
    const said = node.textContent.trim();
    return said.length <= 400 && NAMED.test(said) && !said.includes("//") && !said.split(/[/\\]/).includes("..") ? said : "";
  }

  const chatNow = () => App.connectPanel?.chat?.() || "";
  const able = chat => {
    const own = App.connect.chat(chat), device = own && App.connect.devices().find(({ id }) => id === own.device);
    return Boolean(device?.git) && App.connectAccess?.of(own.device)?.key.state === "allowed";
  };

  // Only looks change, and nothing moves: the words stay what they were.
  function mark() {
    const chat = chatNow(), can = Boolean(chat) && able(chat);
    for (const body of document.querySelectorAll(ANSWERS)) {
      for (const node of body.querySelectorAll("a[href], code")) {
        if (node.closest("pre, .src-ref") || (node.tagName === "CODE" && node.closest("a"))) continue;
        const names = can && fileOf(node);
        if (node.classList.contains("names-file") === Boolean(names)) continue;
        node.classList.toggle("names-file", Boolean(names));
        if (node.tagName !== "CODE") continue;
        if (names) Object.assign(node, { tabIndex: 0, role: "button" });
        else { node.removeAttribute("tabindex"); node.removeAttribute("role"); }
      }
    }
  }
  let waits = 0;
  const soon = () => { clearTimeout(waits); waits = setTimeout(mark, 250); };

  const WHY = {
    file_gone: "This file is not in the folder of this chat. Only files from that folder open here.",
    file_unclear: "There are several files with this name in the project.",
    file_unreadable: "This file can’t be shown here. Text up to 512 KB, PDFs and pictures up to 3 MB open here, but no files that may hold passwords or keys.",
  };
  // The viewer has one place. A slow read must not replace a later choice.
  let reading = null;
  async function open(said, node = null) {
    const chat = chatNow(), own = App.connect.chat(chat);
    if (node && reading?.node === node) return;
    if (!able(chat)) { App.toast?.({ message: t("Files open here once this browser is allowed on the computer.") }); return; }
    reading?.node?.removeAttribute("aria-busy");
    const mine = reading = { node }, generation = App.authState?.generation;
    const current = () => reading === mine && chatNow() === chat && App.authState?.generation === generation;
    node?.setAttribute("aria-busy", "true");
    try {
      const found = await App.connect.ask(own.device, "POST", `/agent/chats/${own.chat}/file`, { path: said }, { sign: true, timeoutMs: WAITS_MS });
      if (!current() || !able(chat)) return;
      const name = String(found?.path || "").slice(0, 1000), data = typeof found?.data === "string" ? found.data : "";
      if (data && PICTURE.test(found.mime)) {
        App.attachments?.openStored({ name: name.split("/").pop(), title: name, mime: found.mime, data, size: Math.floor(data.length * 3 / 4), trigger: node });
        return;
      }
      const mime = data && found.mime === "application/pdf" ? found.mime : "text/plain";
      if (mime === "text/plain" && typeof found?.text !== "string") return;
      const blob = new Blob([mime === "text/plain" ? found.text : Uint8Array.from(atob(data), char => char.charCodeAt(0))], { type: mime });
      const save = () => {
        const link = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: name.split("/").pop() });
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
      };
      App.fileViewer.open({ key: `pc-file:${chat}:${name}:${Date.now()}`, name, title: name, mime, line: Number.isSafeInteger(found.line) && found.line > 0 ? found.line : 0, trigger: node,
        load: async () => ({ blob, mime }), downloads: [{ label: "Download", run: save }] });
    } catch (error) {
      if (!current()) return;
      App.toast?.({ message: t(WHY[error?.code] || App.connectAccess?.unproven(own.device, error?.code) || "Your computer couldn’t do that. Try again.") });
    } finally {
      if (reading === mine) {
        reading = null;
        node?.removeAttribute("aria-busy");
      }
    }
  }

  function pressed(event) {
    const node = event.target instanceof Element && event.target.closest("a[href], code.names-file");
    if (!node?.closest(ANSWERS) || !App.connect.chat(chatNow())) return;
    if (event.type === "keydown" && (node.tagName !== "CODE" || !["Enter", " "].includes(event.key))) return;
    if (!fileOf(node)) return;
    event.preventDefault();
    event.stopPropagation();
    open(fileOf(node), node);
  }

  // The files of this chat's project for the palette (command-palette.js). `changed()` once the computer has answered.
  function rows(words, changed) {
    const chat = chatNow(), generation = App.authState?.generation;
    if (words.length < 2 || !able(chat)) return [];
    const result = App.connectFiles?.find(words, changed);
    const current = () => chatNow() === chat && App.authState?.generation === generation && result?.current?.() !== false;
    return (result?.files || []).filter(({ folder }) => !folder).slice(0, FOUND).map(({ path }) => {
      const cut = path.lastIndexOf("/");
      return { id: `file:${path}`, group: "Files", title: path.slice(cut + 1), note: path.slice(0, Math.max(0, cut)), own: true, run: () => current() && open(path) };
    });
  }
  document.addEventListener("click", pressed, true);
  document.addEventListener("keydown", pressed, true);

  const watched = new MutationObserver(soon);
  for (const id of ["agentAnswerBody", "agentAnswerActivity", "threadHistory"]) {
    const host = document.getElementById(id);
    if (host) watched.observe(host, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });
  }
  App.connect.subscribe?.(soon);
  soon();
  App.namedFiles = Object.freeze({ fileOf, mark, rows });
})();
