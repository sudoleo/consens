/**
 * app-init.js -- der Start von /app, wenn localStorage nicht mitspielt.
 *
 * Bei gesperrtem Speicher (blockierte Cookies, manche privaten Modi) wirft
 * schon der ZUGRIFF auf window.localStorage. Ein einziger ungeschuetzter
 * Lesezugriff in initApp brach den ganzen Start ab: Theme, Sidebar,
 * Bookmarks, Tooltips blieben unverdrahtet. Geladen werden deshalb die echten
 * Klassik-Skripte von /app (Gruppen head + app aus bundles.json) in ihrer
 * Ladereihenfolge - nicht app-init.js allein mit Attrappen.
 */

import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { loadScripts, ROOT } from "./helpers/appWindow.mjs";

const bundles = JSON.parse(readFileSync(path.join(ROOT, "static/js/bundles.json"), "utf8"));
const APP_SCRIPTS = bundles.groups
  .filter((group) => group.kind === "classic" && ["head", "auth", "app"].includes(group.name))
  .flatMap((group) => group.files.map((entry) => (typeof entry === "string" ? entry : entry.file)))
  // The overlay modules of the auth group (dialogs, popovers, notices) are
  // part of the app; the auth watchdog needs the Firebase module it watches.
  .filter((file) => !file.endsWith("auth-bootstrap.js"));

// Nur die Stellen aus templates/index.html, die initApp ohne "?." anfasst
// oder die hier geprueft werden.
const APP_MARKUP = `
  <button id="toggleSidebarButton" class="sidebar-toggle" type="button"></button>
  <aside id="appSidebar" class="sidebar">
    <div class="bookmarks-section">
      <div id="bookmarksContainer"></div>
    </div>
  </aside>
  <select id="themeSelect"><option value="">Automatic</option><option value="light">Light</option><option value="dark">Dark</option></select>
  <button id="reasoningToggle" type="button"></button>
  <button id="feedbackButton" type="button"></button>
  <div id="feedbackModal"><button id="closeFeedbackModal" type="button"></button></div>
  <textarea id="questionInput"></textarea>
  <button id="sendButton" type="button"></button>
  <input id="openrouterKey">
`;

async function bootApp({ storage = {}, prefersDark = false, narrow = false } = {}) {
  const errors = [];
  const media = { prefersDark, narrow };
  const loaded = loadScripts(APP_SCRIPTS, {
    body: APP_MARKUP,
    before(window) {
      window.addEventListener("error", (event) => errors.push(event.error || event.message));
      if (storage === "blocked") {
        Object.defineProperty(window, "localStorage", {
          configurable: true,
          get() { throw new window.DOMException("The operation is insecure.", "SecurityError"); },
        });
      } else {
        Object.entries(storage).forEach(([key, value]) => window.localStorage.setItem(key, value));
      }
      window.matchMedia = (query) => ({
        media: query,
        matches: query.includes("prefers-color-scheme: dark") ? media.prefersDark
          : query.includes("max-width") ? media.narrow : false,
        addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
      });
      window.fetch = () => new Promise(() => {});
      // jsdom zeichnet nicht; ohne Kontext bleibt letter-clouds.js still,
      // statt bei jedem Aufruf „Not implemented“ nach stderr zu schreiben.
      window.HTMLCanvasElement.prototype.getContext = () => null;
      // Kommt aus static/demo.js (ES-Modul, hier nicht geladen).
      window.createStartDemoChip = () => { window.demoChipShown = true; };
    },
  });
  // Was app-bootstrap.js in den ersten Frame malt, bevor initApp laeuft.
  const firstFrameCollapsed = loaded.document.getElementById("appSidebar").classList.contains("collapsed");
  // initApp startet mit DOMContentLoaded, genau wie im Browser.
  if (loaded.document.readyState === "loading") {
    await new Promise((resolve) => loaded.document.addEventListener("DOMContentLoaded", resolve));
  }
  return { ...loaded, errors, media, firstFrameCollapsed };
}

// Beobachter (MutationObserver, Timer) der Module laufen nach dem Klick;
// erst danach ist sicher, dass auch sie nichts geworfen haben.
function settle(window) {
  return new Promise((resolve) => window.setTimeout(resolve, 0));
}

function storedValue(window, key) {
  return window.localStorage.getItem(key);
}

describe("app-init.js mit gesperrtem localStorage", () => {
  it("startet vollstaendig, obwohl schon der Zugriff auf localStorage wirft", async () => {
    const { window, document, errors } = await bootApp({ storage: "blocked", prefersDark: true });

    expect(errors).toEqual([]);
    // Der Tooltip ist das Letzte, was initApp anlegt.
    expect(document.querySelector(".global-tooltip")).not.toBeNull();
    expect(document.body.classList.contains("dark-mode")).toBe(true);
    expect(window.demoChipShown).toBe(true);

    window.App.theme.flip();
    expect(document.body.classList.contains("dark-mode")).toBe(false);

    await settle(window);
    expect(errors).toEqual([]);
    window.close();
  });

  it("haelt die Sidebar-Wahl fuer diese Seite, wenn der Speicher sie verweigert", async () => {
    const { window, document, errors, media } = await bootApp({ storage: "blocked" });
    const sidebar = document.querySelector(".sidebar");

    // Ein Gast ohne eigene Wahl beginnt eingeklappt.
    expect(sidebar.classList.contains("collapsed")).toBe(true);
    document.getElementById("toggleSidebarButton").click();
    expect(sidebar.classList.contains("collapsed")).toBe(false);

    // Ueber das Overlay-Layout und zurueck: die Wahl liest sich neu ein.
    media.narrow = true;
    window.dispatchEvent(new window.Event("resize"));
    media.narrow = false;
    window.dispatchEvent(new window.Event("resize"));
    expect(sidebar.classList.contains("collapsed")).toBe(false);
    await settle(window);
    expect(errors).toEqual([]);
    window.close();
  });
});

describe("app-init.js mit funktionierendem localStorage", () => {
  it("liest die gespeicherten Werte wie bisher", async () => {
    const { window, document, errors } = await bootApp({
      storage: {
        theme: "dark",
        sidebar_collapsed: "true",
        openrouterKey: "test-openrouter-key",
        marketingPopupShown: "true",
        demoChipDismissed: "true",
      },
    });

    expect(errors).toEqual([]);
    expect(document.body.classList.contains("dark-mode")).toBe(true);
    expect(document.querySelector(".sidebar").classList.contains("collapsed")).toBe(true);
    expect(document.getElementById("openrouterKey").value).toBe("test-openrouter-key");
    expect(window.demoChipShown).toBeUndefined();
    window.close();
  });

  it("schreibt Theme und Sidebar wie bisher", async () => {
    const { window, document, errors } = await bootApp({ prefersDark: true });

    // Ohne Wahl gilt das System; gemerkt wird nur eine Wahl, die davon abweicht.
    const select = document.getElementById("themeSelect");
    const choose = value => { select.value = value; select.dispatchEvent(new window.Event("change")); };
    expect(document.body.classList.contains("dark-mode")).toBe(true);
    expect(storedValue(window, "theme")).toBeNull();
    expect(select.value).toBe("");
    window.App.theme.flip();
    expect([storedValue(window, "theme"), select.value]).toEqual(["light", "light"]);
    window.App.theme.flip();
    expect(document.body.classList.contains("dark-mode")).toBe(true);
    expect([storedValue(window, "theme"), select.value]).toEqual([null, ""]);

    // Die Auswahl kennt den Weg zurueck zu "Automatisch".
    choose("light");
    expect([document.body.classList.contains("dark-mode"), storedValue(window, "theme")]).toEqual([false, "light"]);
    choose("");
    expect([document.body.classList.contains("dark-mode"), storedValue(window, "theme")]).toEqual([true, null]);

    // Der Gast beginnt eingeklappt; sein Klick oeffnet, und das wird gemerkt.
    document.getElementById("toggleSidebarButton").click();
    expect(storedValue(window, "sidebar_collapsed")).toBe("false");

    window.App.restoreQuestionDraft();
    expect(document.getElementById("questionInput").value).toBe("");
    window.localStorage.setItem("consensio.questionDraft.v1", "Was kostet das?");
    window.App.restoreQuestionDraft();
    expect(document.getElementById("questionInput").value).toBe("Was kostet das?");
    window.App.clearQuestionDraft();
    expect(storedValue(window, "consensio.questionDraft.v1")).toBeNull();

    // A guest's draft is kept whole (a pasted answer to check is long) and
    // only for a day.
    const long = "    print('2³')\n" + "x".repeat(6000) + "\n";
    window.App.saveQuestionDraft(long);
    document.getElementById("questionInput").value = "";
    window.App.restoreQuestionDraft();
    expect(document.getElementById("questionInput").value).toBe(long);
    window.localStorage.setItem("consensio.questionDraft.v1",
      JSON.stringify({ text: "Old", at: Date.now() - 25 * 60 * 60 * 1000 }));
    document.getElementById("questionInput").value = "";
    window.App.restoreQuestionDraft();
    expect(document.getElementById("questionInput").value).toBe("");
    expect(storedValue(window, "consensio.questionDraft.v1")).toBeNull();

    await settle(window);
    expect(errors).toEqual([]);
    window.close();
  });
});

describe("Sidebar beim ersten Besuch (seit 2026-10-18)", () => {
  function isOpen(document) {
    return document.getElementById("toggleSidebarButton").getAttribute("aria-expanded") === "true";
  }

  it("ist fuer einen Gast vom ersten Frame an eingeklappt und oeffnet sich nach dem Login", async () => {
    const { window, document, errors, firstFrameCollapsed } = await bootApp();
    const sidebar = document.querySelector(".sidebar");

    expect(firstFrameCollapsed).toBe(true);
    expect(sidebar.classList.contains("collapsed")).toBe(true);
    expect(isOpen(document)).toBe(false);

    window.App.authState.publish("account-a");
    expect(sidebar.classList.contains("collapsed")).toBe(false);
    expect(isOpen(document)).toBe(true);
    // Die App hat sie geoeffnet, nicht der Leser: nichts gemerkt.
    expect(storedValue(window, "sidebar_collapsed")).toBeNull();
    expect(document.body.classList.contains("is-sidebar-settling")).toBe(false);

    window.App.authState.publish(null);
    expect(sidebar.classList.contains("collapsed")).toBe(true);
    await settle(window);
    expect(errors).toEqual([]);
    window.close();
  });

  it("malt ein gespeichertes Konto offen, ohne Sprung bis zur Anmeldung", async () => {
    const { window, document, errors, firstFrameCollapsed } = await bootApp({
      storage: { id_token: "stored-session" },
    });

    expect(firstFrameCollapsed).toBe(false);
    expect(document.querySelector(".sidebar").classList.contains("collapsed")).toBe(false);
    window.App.authState.publish("account-a");
    expect(document.querySelector(".sidebar").classList.contains("collapsed")).toBe(false);
    expect(errors).toEqual([]);
    window.close();
  });

  it("laesst eine eigene Wahl beim An- und Abmelden stehen", async () => {
    const shut = await bootApp({ storage: { sidebar_collapsed: "true", id_token: "stored-session" } });
    expect(shut.firstFrameCollapsed).toBe(true);
    shut.window.App.authState.publish("account-a");
    expect(shut.document.querySelector(".sidebar").classList.contains("collapsed")).toBe(true);
    shut.window.close();

    const open = await bootApp({ storage: { sidebar_collapsed: "false" } });
    expect(open.firstFrameCollapsed).toBe(false);
    open.window.App.authState.publish(null);
    expect(open.document.querySelector(".sidebar").classList.contains("collapsed")).toBe(false);
    open.window.close();
  });

  it("oeffnet das Overlay unter 1100px auch nach dem Login nicht", async () => {
    const { window, document, errors, firstFrameCollapsed } = await bootApp({ narrow: true });
    const sidebar = document.querySelector(".sidebar");

    expect(firstFrameCollapsed).toBe(true);
    window.App.authState.publish("account-a");
    expect(sidebar.classList.contains("collapsed")).toBe(true);
    expect(isOpen(document)).toBe(false);
    expect(errors).toEqual([]);
    window.close();
  });
});

describe("Das Feld, waehrend die Anmeldung wiederhergestellt wird", () => {
  it("nimmt den Tipp eines gespeicherten Kontos an, bevor Firebase antwortet", async () => {
    const { window, document, errors } = await bootApp({ storage: { id_token: "stored-session" } });
    const input = document.getElementById("questionInput");

    // A locked field loses the tap of the first seconds; in the iPhone app it
    // opens without the focus and without a keyboard.
    expect(input.disabled).toBe(false);
    expect(input.getAttribute("aria-disabled")).toBe("false");
    // Sending still waits for the account.
    expect(document.getElementById("sendButton").disabled).toBe(true);

    // A login that cannot load: nobody could send what is typed.
    document.documentElement.dataset.authUnavailable = "true";
    window.dispatchEvent(new window.Event("consensio:auth-unavailable"));
    expect(input.disabled).toBe(true);
    expect(errors).toEqual([]);
    window.close();
  });
});

describe("Send in the composer", () => {
  it("is offered for a file without words, and gone with it", async () => {
    const { window, document } = await bootApp();
    window.userCanAskQuestions = () => true;
    Object.assign(window.App, { agentChat: { isSelected: () => true, sendBlocker: () => null, syncComposer() {}, modeState: () => ({ family: "agent" }) } });
    let files = "";
    window.App.attachments = { messageText: () => files };
    const change = name => { files = name; window.dispatchEvent(new window.CustomEvent("consensio:attachments-change")); };
    const send = document.getElementById("sendButton");
    window.updateQuestionInputAccess();
    expect(send.disabled).toBe(true);
    change("offer.txt");
    expect(send.disabled).toBe(false);
    change("");
    expect(send.disabled).toBe(true);
    window.close();
  });
});
