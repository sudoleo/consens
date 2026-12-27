// App.connectTools: the skills and tools (MCP) somebody has set up for Claude
// Code or Codex, for chats that may work on the whole computer (docs/connect.md
// "Eigene Skills und Werkzeuge"). The page gets their names and whether each is
// on. The switches live in the settings window (connect-approve.js).
//
// A computer whose program knows none (`tools` in GET /access) shows nothing.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const { connect, connectAccess: access } = App;
  if (!connect || !access) return;
  const t = (text, vars) => App.t(text, vars);
  const SOURCES = { claude: "Claude Code", codex: "Codex" }; // i18n-ignore
  const PLANS = { claude: "Claude", chatgpt: "ChatGPT" };

  const text = (value, limit) => (typeof value === "string" ? value.trim().slice(0, limit) : "");

  // `tools` of GET /access; null from a program that knows none.
  function read(raw) {
    if (!Array.isArray(raw)) return null;
    // Some want the user to log in there (connect-login.js).
    if (raw.some(item => Object.keys(item?.logins || {}).length)) App.later?.load("connect-login", { quiet: true });
    return raw.slice(0, 300).filter(item => item && typeof item === "object" && /^[0-9a-f]{12}$/.test(item.id) && text(item.name, 80))
      .map(item => ({ id: item.id, name: text(item.name, 80), kind: item.kind === "skill" ? "skill" : "server", source: SOURCES[item.source] ? item.source : "claude",
        folder: text(item.folder, 40), on: item.on === true, only: PLANS[item.only] ? item.only : "",
        logins: item.logins && typeof item.logins === "object" ? { ...item.logins } : {} }))
      .sort((one, other) => one.name.localeCompare(other.name) || one.id.localeCompare(other.id));
  }

  function description(own, item) {
    const folder = item.folder && own.folders.find(one => one.id === item.folder);
    return [t(item.kind === "skill" ? "Skill" : "Tools"), SOURCES[item.source], folder?.name, item.only && t("Only with {provider}", { provider: PLANS[item.only] })].filter(Boolean).join(" · ");
  }

  // Names of the skills the next message can call with "/" (composer-slash.js).
  function skills() {
    const pick = App.agentChat?.pick?.();
    const next = access.next();
    if (next?.access !== "all") return [];
    access.refresh(next.device);
    const plan = connect.entry(pick)?.plan;
    const found = (access.of(next.device)?.tools || []).filter(item => item.kind === "skill" && item.on && (!item.only || item.only === plan)
      && (!item.folder || item.folder === next.id));
    return [...new Set(found.map(item => item.name))];
  }

  App.connectTools = Object.freeze({ read, description, skills });
})();
