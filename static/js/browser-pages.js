// App.browserPages: where the browser of the AI on the user's computer is
// offered in the chat (docs/connect.md, "Der Browser der KI"): the button at
// the top, the line under an answer that opened pages for the user, and the
// one thing that opens the panel without a click, a page the AI shows because
// they asked for it. The browser itself is browser-view.js.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const t = (words, vars) => App.t?.(words, vars) ?? words;
  const own = chat => App.connect?.chat?.(chat) || null;
  const able = chat => Boolean(own(chat)) && App.connect.devices().find(device => device.id === own(chat).device)?.browser === true;
  const open = (chat, options) => App.browserView.open(chat, options);

  const shows = step => step?.name === "browser" && step.action === "show" && step.status === "succeeded";
  const pagesOf = steps => {
    const found = new Map();
    for (const step of steps) for (const page of Array.isArray(step.pages) ? step.pages : []) {
      if (typeof page?.url === "string" && /^https?:\/\//.test(page.url)) found.set(page.url, String(page.title || "").trim());
    }
    return [...found].map(([url, title]) => ({ url, title }));
  };

  // --- The answer that is being written ------------------------------------------------

  // {chat, seen: ids of the steps that showed something}. What was there when
  // the chat came onto the page opens nothing any more.
  let followed = null;
  // Below this width the panel covers the chat (connect-panel.js).
  const beside = window.matchMedia?.("(min-width: 1200px)");
  // Nothing may slide over the words someone is writing, nor over a helper they are reading; the line under the answer has the pages too.
  const writing = () => {
    const field = document.activeElement;
    return beside?.matches === false && Boolean(field?.matches?.("textarea, input, [contenteditable]") && (field.value || field.textContent || "").trim()); // i18n-ignore
  };
  function follow(spec) {
    const chat = spec?.chat || "";
    if (!chat || !own(chat)) { followed = null; return; }
    const steps = (spec.running ? spec.events || spec.turn?.agent_activity : spec.turn?.agent_activity || spec.events) || [];
    const shown = steps.filter(shows), before = followed?.chat === chat ? followed : null;
    const fresh = shown.filter(step => !before?.seen.has(step.id));
    followed = { chat, running: Boolean(spec.running), seen: new Set([...(before?.seen || []), ...shown.map(step => step.id)]),
      works: Boolean(spec.running) && steps.some(step => step?.name === "browser") };
    if (!able(chat)) return;
    if (followed.works) App.later?.load("project-view", { quiet: true });
    if (before?.running && fresh.length && !writing() && App.connectPanel.level() !== "helper") open(chat, { still: true });
  }

  // `level`: what the panel beside the chat shows (connect-panel.js).
  function button(chat, level) {
    const node = document.getElementById("browserButton");
    if (!node) return;
    node.hidden = !able(chat);
    node.setAttribute("aria-pressed", String(level === "browser"));
    const works = followed?.chat === chat && followed.works;
    node.classList.toggle("is-live", works && level !== "browser");
    const label = works ? "Browser. The AI is using it." : "Browser";
    if (node.dataset.label !== label) { node.dataset.label = label; node.setAttribute("aria-label", t(label)); }
  }

  // Beside the picture of a page in the steps of an answer (agent-activity.js).
  function opener() {
    const chat = followed?.chat;
    if (!chat || !able(chat)) return null;
    const node = Object.assign(document.createElement("button"), { type: "button", className: "browser-opener", textContent: t("Open browser") });
    node.dataset.i18nSkip = "";
    node.addEventListener("click", event => { event.stopPropagation(); open(chat, { from: node }); });
    return node;
  }

  // --- Under the answer -----------------------------------------------------------------

  const element = (tag, className, ...parts) => {
    const node = Object.assign(document.createElement(tag), { className });
    node.append(...parts);
    return node;
  };
  const host = url => { try { return new URL(url).host.replace(/^www\./, ""); } catch (_) { return url; } };
  function line(chat, pages) {
    const title = element("span", "agent-page-title", pages[0].title || host(pages[0].url)), meta = element("span", "agent-page-meta");
    title.translate = false;
    meta.textContent = pages.length === 1 ? host(pages[0].url) : pages.length === 2 ? t("and 1 more page") : t("and {count} more pages", { count: pages.length - 1 });
    const press = element("button", "agent-page-open", t("Open"));
    press.type = "button";
    press.setAttribute("aria-label", t("Open in the browser beside the chat"));
    press.addEventListener("click", () => open(chat, { from: press, pages: pages.map(({ url }) => url) }));
    const node = element("div", "agent-page-card agent-app-card project-line", element("div", "agent-page-info", element("div", "agent-page-text", title, meta), press));
    node.dataset.i18nSkip = "";
    return element("div", "browser-lines", node);
  }
  // `body`: the answer's text, `turn` null while it is written and for every other chat.
  function under(body, turn) {
    if (!body) return;
    const chat = turn?.plan_chat && turn.status !== "pending" && own(turn.plan_chat) ? turn.plan_chat : "";
    const pages = chat ? pagesOf((turn.agent_activity || []).filter(shows)) : [];
    if (!pages.length) { body._browser?.remove(); delete body._browser; return; }
    const said = JSON.stringify([chat, pages]);
    if (body._browser?._said !== said) {
      body._browser?.remove();
      body._browser = Object.assign(line(chat, pages), { _said: said, _of: chat });
    }
    const node = body._browser;
    node.querySelector(".agent-page-open").hidden = !able(chat);
    const above = [body._projects, body._documents, body._pages, body._pictures].find(one => one?.parentNode === body.parentNode) || body;
    if (above.nextElementSibling !== node) above.after(node);
  }
  App.connect?.subscribe?.(() => setTimeout(() => {
    if (window.document) for (const node of document.querySelectorAll(".browser-lines")) node.querySelector(".agent-page-open").hidden = !able(node._of);
  }));

  App.browserPages = Object.freeze({ able, follow, button, opener, under });
})();
