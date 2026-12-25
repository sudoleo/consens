// App.connectTools: the skills and tools (MCP) somebody has set up for Claude
// Code or Codex, for chats that may work on the whole computer (docs/connect.md
// "Eigene Skills und Werkzeuge"). The page gets their names and whether each is
// on. It switches off; switching on is a question the computer asks there.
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

  // What the open question about it waits for, or why there is none.
  function waiting(device, own, item) {
    if (own.tool?.id !== item.id) return "";
    if (own.tool.trouble) return own.tool.trouble;
    if (own.asking !== "tool") return "";
    const where = { computer: connect.deviceName(device) };
    return own.tool.command ? t("Type this on {computer}: {command}", { ...where, command: access.line(device, "asks") }) : t("Confirm it on {computer}.", where);
  }

  function from(own, item) {
    const folder = item.folder && own.folders.find(one => one.id === item.folder);
    return [t(item.kind === "skill" ? "Skill" : "Tools"), SOURCES[item.source], folder?.name, item.only && t("Only with {provider}", { provider: PLANS[item.only] })].filter(Boolean).join(" · ");
  }

  async function turnOn(device, id) {
    const own = access.of(device);
    if (!own) return;
    const asked = own.tool = { id, command: "", trouble: "" };
    try {
      const data = await connect.ask(device, "POST", "/access/ask", { what: "tool", tool: id });
      asked.command = text(data?.command, 100);
      own.asking = "tool";
    } catch (error) {
      if (error?.name === "AbortError") return;
      const where = { computer: connect.deviceName(device) };
      asked.trouble = error?.code === "busy" ? t("Another question is still open on {computer}.", where)
        : error?.code === "declined" ? t("This was declined on {computer}. You can ask again in an hour.", where)
          : ["tool_unknown", "access_denied"].includes(error?.code) ? t("That didn’t work. Try again.") : t("{computer} didn’t answer. Try again.", where);
    }
    connect.changed();
    // Looks again until it is answered there (connect-access.js watch).
    await access.refresh(device, { force: true });
  }

  async function turnOff(device, id) {
    try { await connect.ask(device, "DELETE", `/access/tools/${id}`); } catch (error) {
      if (error?.name !== "AbortError") App.toast?.({ message: t("It couldn’t be turned off. Try again."), tone: "error" });
    }
    await access.refresh(device, { force: true });
    connect.changed();
  }

  // The row of one computer in Settings › Connections, beside its folders and
  // devices (connect-approve.js rows); null where there is nothing to switch.
  function row(device, { openRow, node, data, action }) {
    const own = access.of(device.id);
    if (!own?.tools?.length || own.most !== "all") return null;
    const on = own.tools.filter(item => item.on).length;
    return openRow(device, "tools", "Skills and tools", on ? t("{count} on", { count: on }) : t("Off"), () => [
      node("li", "connect-access-note", "For chats with access to the whole computer."),
      ...own.tools.map(item => {
        const line = node("li", "connect-access-entry");
        const words = node("span", "connect-access-words");
        const login = item.on && App.connectLogin?.of(device.id, item);
        const note = data("small", "", waiting(device.id, own, item) || (login && login.words) || [from(own, item), login?.also].filter(Boolean).join(" · "));
        note.setAttribute("role", "status");
        words.append(data("span", "connect-access-name", item.name), note);
        const label = item.on ? "Turn off" : "Turn on";
        const press = action(device, `tool-${item.id}`, label, () => (item.on ? turnOff : turnOn)(device.id, item.id));
        press.setAttribute("aria-label", `${t(label)}: ${item.name}`);
        line.append(words);
        if (login?.label) {
          const enter = action(device, `login-${item.id}`, login.label, login.run);
          enter.setAttribute("aria-label", `${t(login.label)}: ${item.name}`);
          line.append(enter);
        }
        line.append(press);
        return line;
      }),
    ]);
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

  App.connectTools = Object.freeze({ read, row, skills });
})();
