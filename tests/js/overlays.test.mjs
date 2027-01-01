import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { loadScripts, ROOT } from "./helpers/appWindow.mjs";
import { lineOf, parseCss, splitSelectors, walkRules } from "./helpers/css-rules.mjs";
import { ENGLISH_QUESTION, GERMAN_SCRIPTS, settleGerman, useGerman } from "./helpers/german.mjs";

/**
 * The layers above the page are one family:
 *   - no browser alert()/confirm() outside the admin, no full-screen blur;
 *   - every modal window is a native <dialog> opened through App.modalDialog,
 *     with the one scrim, the one surface and a way in and out;
 *   - exactly one popover is open, and every menu has the same keyboard;
 *   - one drawn close cross.
 */
const read = (relative) => readFileSync(path.join(ROOT, relative), "utf8").replace(/\r\n/g, "\n");

function files(dir, extensions) {
  const out = [];
  for (const name of readdirSync(path.join(ROOT, dir))) {
    const relative = path.posix.join(dir, name);
    const full = path.join(ROOT, relative);
    if (statSync(full).isDirectory()) {
      if (["dist", "vendor"].includes(name)) continue;
      out.push(...files(relative, extensions));
    } else if (extensions.some(ext => name.endsWith(ext))) {
      out.push(relative);
    }
  }
  return out;
}

const isAdmin = (file) => /(^|\/)admin[^/]*$/.test(file);

describe("no browser windows and no full-screen glass (E1, G1)", () => {
  const sources = [...files("static", [".js"]), ...files("templates", [".html"])].filter(file => !isAdmin(file));

  it("never calls alert() or confirm() outside the admin", () => {
    const offenders = [];
    for (const file of sources) {
      read(file).split("\n").forEach((line, index) => {
        const code = line.trim();
        if (code.startsWith("//") || code.startsWith("*") || code.startsWith("/*")) return;
        if (/(?<![\w.$-])(?:window\.)?(?:alert|confirm)\s*\(/.test(code) && !/function\s+confirm\s*\(/.test(code)) {
          offenders.push(`${file}:${index + 1}: ${code}`);
        }
      });
    }
    expect(offenders).toEqual([]);
  });

  it("limits the optional backdrop to small menu, confirmation and settings controls", () => {
    const offenders = [];
    for (const file of files("static", [".css"]).filter(file => !isAdmin(file))) {
      const css = read(file);
      for (const rule of walkRules(parseCss(css))) {
        for (const [, value] of rule.body.matchAll(/(?:-webkit-)?backdrop-filter\s*:\s*([^;}]+)/g)) {
          if (value.trim() === "none") continue;
          // The iPhone app's sheets are glass (native-glass.css), a browser's never.
          if (file === "static/css/native-glass.css" && ["var(--glass-filter)", "blur(9px)"].includes(value.trim())
            && splitSelectors(rule.selector).every(selector => /^html\.native-app\S*:not\(\.raw-display\) body$/.test(selector))) continue;
          for (const selector of splitSelectors(rule.selector)) {
            const menu = file === "static/css/overlays.css" && (selector.endsWith("[data-popover]:not([data-sheet])")
              || selector === "body #memorySelectionMenu"
              || selector === ".confirm-dialog > .confirm-modal-content");
            const navigation = file === "static/css/native-navigation.css" && [
              'html.native-tabs-ready #systemPromptModal[data-presentation="page"] #settingsBackButton:not([hidden])',
              "html.native-tabs-ready .page-back",
              "html.native-tabs-ready .project-top > .project-back",
              'html.native-tabs-ready dialog.wd-detail[data-presentation="page"] > .modal-content > .wd-sheet-close',
            ].includes(selector);
            if ((!menu && !navigation) || value.trim() !== "var(--menu-filter, none)") {
              offenders.push(`${file}:${lineOf(css, rule.start)}: ${selector}`);
            }
          }
        }
      }
    }
    for (const file of sources) {
      if (/backdropFilter\s*=|["']backdrop-filter["']\s*,/.test(read(file))) offenders.push(file);
    }
    expect(offenders).toEqual([]);
    const material = read("static/css/overlays.css");
    expect(material).toMatch(/@media not \(prefers-reduced-transparency: reduce\)\s*\{\s*html:not\(\.raw-display\) body \{[^}]*--menu-filter: [^;]*blur/);
    expect(material).toMatch(/@media \(prefers-contrast: more\), \(forced-colors: active\)\s*\{[^}]*--menu-filter: none/);
  });

  it("keeps the app's glass readable over anything, and solid where the person asks for it", () => {
    const css = read("static/css/native-glass.css");
    // Every rule of the file belongs to the app alone.
    for (const rule of walkRules(parseCss(css))) {
      if (/^html/.test(rule.selector)) for (const selector of splitSelectors(rule.selector)) expect(selector).toMatch(/^html\.native-app/);
    }
    expect(css).toMatch(/html\.native-app\.no-glass:not\(\.raw-display\) body \{[^}]*--glass-filter: none/);
    // Names that took the page's grey have to take the surface's as well.
    for (const name of ["ink-2", "ink-3", "sidebar-text-muted"]) expect(css.split(`--${name}: var(--glass-ink-3)`)).toHaveLength(3);
    const light = value => { const c = value / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
    const contrast = (a, b) => (Math.max(light(a), light(b)) + 0.05) / (Math.min(light(a), light(b)) + 0.05);
    const token = (block, name) => block.match(new RegExp(`--${name}: ([^;]+);`))[1];
    const [day, night] = ["body", "body.dark-mode"].map(body => css.split(`html.native-app:not(.raw-display) ${body} {`)[1].split("}")[0]);
    for (const block of [day, night]) {
      const [tone, , , alpha] = token(block, "glass-fill").match(/[\d.]+/g).map(Number);
      const brightness = Number(token(block, "glass-filter").match(/brightness\(([\d.]+)\)/)[1]);
      const ink = parseInt(token(block, "glass-ink-3").slice(1, 3), 16);
      // The claim's card has no dimming under it: black and white as they are.
      for (const behind of [0, 255]) {
        const surface = tone * alpha + Math.min(255, behind * brightness) * (1 - alpha);
        expect(contrast(ink, surface)).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("keeps one scrim token behind every modal layer", () => {
    const overlays = read("static/css/overlays.css");
    for (const layer of ["dialog.modal", ".memory-edit-backdrop", ".agent-google-overlay", ".claim-sheet-backdrop"]) {
      expect(overlays).toMatch(new RegExp(`${layer.replace(/\./g, "\\.")}[^{]*\\{[^}]*background: var\\(--scrim\\)`));
    }
    expect(overlays).toContain(".answer-reader-dialog::backdrop {\n  background: var(--scrim");
    expect(read("static/css/shell.css")).toMatch(/body::after \{[^}]*background: var\(--scrim\)/);
    // The Agent activity sheet dims with the same token; an --ink tint turned
    // pale in dark mode.
    expect(read("static/css/agent-chat.css")).toMatch(/\.agent-sidebar-scrim \{[^}]*background: var\(--scrim\);/);
    const foundation = read("static/css/foundation.css");
    expect(foundation).toMatch(/:root \{[\s\S]*--scrim: rgba/);
    expect(foundation).toMatch(/\.dark-mode \{\s*--scrim: rgba/);
  });
});

describe("one dialog material and motion (C1, G1)", () => {
  const template = read("templates/index.html");

  it("makes every modal window a native <dialog class=\"modal\">", () => {
    expect(template).not.toMatch(/<div[^>]+class="modal[ "]/);
    expect(template).not.toMatch(/role="dialog"[^>]*aria-modal="true"/);
    for (const id of ["loginModal", "feedbackModal", "shareModal", "attachmentViewerModal", "proFeatureModal", "systemPromptModal", "helpModal"]) {
      expect(template).toMatch(new RegExp(`<dialog id="${id}" class="modal`));
    }
  });

  it("fades and rises in and goes back out, with the one surface", () => {
    const overlays = read("static/css/overlays.css");
    expect(overlays).toContain("display var(--dur-state) allow-discrete");
    expect(overlays).toContain("overlay var(--dur-state) allow-discrete");
    expect(overlays).toMatch(/@starting-style \{\s*dialog\.modal\[open\] \{ opacity: 0; \}\s*dialog\.modal\[open\] > \.modal-content \{ translate: 0 8px; scale: 0\.98; \}/);
    expect(overlays).toMatch(/dialog\.modal > \.modal-content \{\s*translate: 0 8px;\s*scale: 0\.98;\s*transition:\s*translate var\(--dur-state\) var\(--ease-in\)/);
    expect(overlays).toMatch(/> :is\(\.modal-content[^)]*\) \{[^}]*border-radius: var\(--radius-lg\);\s*background: var\(--raise\);\s*box-shadow: var\(--lift\);/);
  });
});

describe("App.modalDialog", () => {
  const contexts = [];
  afterEach(() => contexts.splice(0).forEach(ctx => ctx.window.close()));

  function boot(body) {
    const ctx = loadScripts(["static/js/motion.js", "static/js/modal-dialog.js", "static/js/popover.js"], {
      body,
      // jsdom lays nothing out; every control here is on screen.
      before(window) { window.HTMLElement.prototype.getClientRects = () => [{ width: 10, height: 10 }]; },
    });
    contexts.push(ctx);
    return ctx;
  }

  it("keeps Tab inside, closes on Escape and gives focus back (E6)", () => {
    const { window, document } = boot(`
      <button id="opener">Open</button>
      <dialog id="d" class="modal"><button id="first">One</button><a id="mid" href="#x">Two</a><button id="last">Three</button></dialog>`);
    const dialog = document.getElementById("d");
    document.getElementById("opener").focus();
    window.App.modalDialog.open(dialog, { focus: document.getElementById("first") });
    expect(document.activeElement.id).toBe("first");
    const tab = (shiftKey) => {
      const event = new window.KeyboardEvent("keydown", { key: "Tab", shiftKey, bubbles: true, cancelable: true });
      document.activeElement.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(tab(true)).toBe(true);
    expect(document.activeElement.id).toBe("last");
    expect(tab(false)).toBe(true);
    expect(document.activeElement.id).toBe("first");
    document.activeElement.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(dialog.open).toBe(false);
    expect(document.activeElement.id).toBe("opener");
  });

  it("closes an open popover when a dialog opens", () => {
    const { window, document } = boot(`<div id="menu"></div><dialog id="d" class="modal"><button>x</button></dialog>`);
    const close = vi.fn();
    const menu = document.getElementById("menu");
    window.App.popover.register(menu, { close });
    window.App.popover.opened(menu);
    window.App.modalDialog.open(document.getElementById("d"));
    expect(close).toHaveBeenCalledOnce();
    expect(window.App.popover.isOpen(menu)).toBe(false);
  });

  // A dialog chosen in a menu ("Shared links", "Log
  // out") gave focus back to nothing, as its menu item was gone by then.
  it("gives focus back to the menu's control after a dialog chosen in that menu", () => {
    const { window, document } = boot(`
      <button id="avatar">A</button>
      <div id="menu" hidden><button id="item" role="menuitem">Shared links</button></div>
      <dialog id="d" class="modal"><button id="inside">x</button></dialog>`);
    const menu = document.getElementById("menu");
    const avatar = document.getElementById("avatar");
    const close = () => { menu.hidden = true; window.App.popover.closed(menu); };
    window.App.popover.register(menu, { close });
    // The item opens the dialog while its menu is still open ...
    menu.hidden = false;
    window.App.popover.opened(menu, { trigger: avatar });
    document.getElementById("item").focus();
    window.App.modalDialog.open(document.getElementById("d"));
    window.App.modalDialog.close(document.getElementById("d"));
    expect(document.activeElement).toBe(avatar);
    // ... or closes the menu first, and focus has fallen to <body>.
    menu.hidden = false;
    window.App.popover.opened(menu, { trigger: avatar });
    document.getElementById("item").focus();
    close();
    document.activeElement.blur();
    expect(document.activeElement).toBe(document.body);
    window.App.modalDialog.open(document.getElementById("d"));
    window.App.modalDialog.close(document.getElementById("d"));
    expect(document.activeElement).toBe(avatar);
  });

  // The login fallback opens #loginModal before firebase.js binds it with
  // keepOpen and onClose; those must still count once firebase.js binds.
  it("takes the owner's settings when it binds a dialog that was opened bare", () => {
    const { window, document } = boot(`
      <button id="opener">Log in</button>
      <dialog id="d" class="modal"><input id="field"><button id="inside">x</button></dialog>`);
    const dialog = document.getElementById("d");
    const { modalDialog } = window.App;
    modalDialog.open(dialog, { opener: document.getElementById("opener") });
    modalDialog.close(dialog);

    const onClose = vi.fn();
    modalDialog.bind(dialog, { keepOpen: () => Boolean(document.getElementById("field").value), onClose });
    modalDialog.open(dialog);
    modalDialog.bind(dialog);
    document.getElementById("field").value = "max@example.com";
    dialog.dispatchEvent(new window.MouseEvent("pointerdown", { bubbles: true }));
    dialog.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    expect(dialog.open).toBe(true);

    modalDialog.close(dialog);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("hands out the one drawn close cross (G3)", () => {
    const { window } = boot("");
    expect(window.App.closeIcon()).toContain('class="close-icon"');
    expect(window.App.closeIcon()).toContain('viewBox="0 0 16 16"');
  });
});

describe("App.popover (C4, E6, E10)", () => {
  const contexts = [];
  afterEach(() => contexts.splice(0).forEach(ctx => ctx.window.close()));

  function boot(body) {
    const ctx = loadScripts(["static/js/motion.js", "static/js/popover.js"], { body });
    contexts.push(ctx);
    return ctx;
  }

  it("keeps exactly one open, even when the opener stopped its click", () => {
    const { window, document } = boot(`<div id="account"></div><div id="quota"></div>`);
    const account = document.getElementById("account");
    const quota = document.getElementById("quota");
    const closeAccount = vi.fn(() => window.App.popover.closed(account));
    window.App.popover.register(account, { close: closeAccount });
    window.App.popover.register(quota, { close: () => {} });
    window.App.popover.opened(account);
    window.App.popover.opened(quota);
    expect(closeAccount).toHaveBeenCalledOnce();
    expect(window.App.popover.isOpen(quota)).toBe(true);
    expect(window.App.popover.isOpen(account)).toBe(false);
  });

  it("aims the way in from the control that opened it", () => {
    const { window, document } = boot(`<button id="low">+</button><div id="menu"></div>`);
    const trigger = document.getElementById("low");
    window.innerHeight = 800;
    trigger.getBoundingClientRect = () => ({ top: 700, height: 32, width: 32, left: 10 });
    const menu = document.getElementById("menu");
    window.App.popover.opened(menu, { trigger });
    expect(menu.style.getPropertyValue("--popover-shift")).toBe("4px");
    expect(menu.style.getPropertyValue("--popover-origin-y")).toBe("100%");
    trigger.getBoundingClientRect = () => ({ top: 40, height: 32, width: 32, left: 10 });
    window.App.popover.opened(menu, { trigger });
    expect(menu.style.getPropertyValue("--popover-shift")).toBe("-4px");
  });

  it("moves through a menu like the account menu and gives focus back on Escape", () => {
    const { window, document } = boot(`
      <button id="opener">+</button>
      <div id="menu"><button>One</button><button>Two</button><button>Three</button></div>`);
    const menu = document.getElementById("menu");
    const items = () => Array.from(menu.querySelectorAll("button"));
    const close = vi.fn();
    window.App.popover.menuKeys(menu, { items, close, opener: document.getElementById("opener") });
    items()[0].focus();
    const key = (name) => document.activeElement.dispatchEvent(new window.KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }));
    key("ArrowDown");
    expect(document.activeElement.textContent).toBe("Two");
    key("End");
    expect(document.activeElement.textContent).toBe("Three");
    key("ArrowDown");
    expect(document.activeElement.textContent).toBe("One");
    key("ArrowUp");
    expect(document.activeElement.textContent).toBe("Three");
    key("Home");
    expect(document.activeElement.textContent).toBe("One");
    key("Escape");
    expect(close).toHaveBeenCalledWith(expect.objectContaining({ reason: "escape" }));
    expect(document.activeElement.id).toBe("opener");
  });

  it("goes on from the opener with Tab, also from a menu at the end of the page", () => {
    const { window, document } = boot(`<button id="opener">…</button><button id="next">Next</button><div id="menu"><button>One</button></div>`);
    const menu = document.getElementById("menu");
    const close = vi.fn(() => menu.remove());
    window.App.popover.menuKeys(menu, { items: () => [...menu.querySelectorAll("button")], close, opener: document.getElementById("opener") });
    menu.querySelector("button").focus();
    const event = new window.KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
    document.activeElement.dispatchEvent(event);
    // The browser moves on from here itself.
    expect(event.defaultPrevented).toBe(false);
    expect(close).toHaveBeenCalledWith(expect.objectContaining({ reason: "tab" }));
    expect(document.activeElement.id).toBe("opener");
  });

  it("gives every popover a way in and a way out in CSS", () => {
    const overlays = read("static/css/overlays.css");
    for (const popover of [".attach-menu", ".email-popup", ".model-picker-menu", ".sidebar-quota",
      ".consensus-actions-menu", ".claim-popover", ".bookmark-menu", ".agent-files-menu"]) {
      expect(overlays).toContain(popover);
    }
    expect(overlays).toContain("transition-behavior: allow-discrete;");
    expect(overlays).toMatch(/\[data-popover\]\.is-leaving\) \{\s*opacity: 0;\s*translate: 0 var\(--popover-shift, -4px\);\s*scale: 0\.98;/);
  });
});

describe("one close cross (G3)", () => {
  it("uses no font glyph for closing anything in the app", () => {
    const offenders = [];
    for (const file of [...files("static/js", [".js"]), "templates/index.html", "static/firebase.js"]) {
      if (isAdmin(file)) continue;
      read(file).split("\n").forEach((line, index) => {
        if (/&times;|&#10005;|&#215;|[×✕]/.test(line) && /close|dismiss|remove|exclude/i.test(line)) {
          offenders.push(`${file}:${index + 1}: ${line.trim()}`);
        }
      });
    }
    expect(offenders).toEqual([]);
  });

  it("draws it once, in foundation.css", () => {
    const foundation = read("static/css/foundation.css");
    expect(foundation).toMatch(/\.close-button \{[^}]*width: 32px;\s*height: 32px;/);
    expect(foundation).toMatch(/\.close-icon \{[^}]*width: 16px;\s*height: 16px;[^}]*stroke-width: 1\.75;/);
    expect(foundation).toMatch(/@media \(pointer: coarse\) \{\s*\.close-button::after \{[^}]*inset: -6px;/);
  });
});

describe("one tooltip (E12)", () => {
  const contexts = [];
  afterEach(() => { vi.useRealTimers(); contexts.splice(0).forEach(ctx => ctx.window.close()); });

  // Every event is another step of the pointer, unless told where it rests.
  let steps = 0;
  function pointer(window, type, target, pointerType = "mouse", relatedTarget = null, clientX = steps += 1) {
    const event = new window.Event(type, { bubbles: true });
    Object.defineProperty(event, "clientX", { value: clientX });
    Object.defineProperty(event, "clientY", { value: 0 });
    Object.defineProperty(event, "pointerType", { value: pointerType });
    Object.defineProperty(event, "relatedTarget", { value: relatedTarget });
    target.dispatchEvent(event);
  }

  it("names the keys of a button after its words, also when these change under the pointer", async () => {
    const ctx = loadScripts(["static/js/tooltip.js"], { body: '<button id="bar" title="Collapse sidebar" data-shortcut="⇧⌘S"></button>' });
    contexts.push(ctx);
    const { window, document } = ctx;
    const button = document.getElementById("bar");
    window.App.tooltip.init();
    pointer(window, "pointerover", button);
    window.App.tooltip.show(button);
    const tip = document.querySelector(".global-tooltip.visible");
    expect([tip.textContent, tip.querySelector("kbd").textContent]).toEqual(["Collapse sidebar ⇧⌘S", "⇧⌘S"]);
    button.title = "Open sidebar";
    await vi.waitFor(() => expect(tip.textContent).toBe("Open sidebar ⇧⌘S"));
  });

  it("shows a message's own local time only on hover and forgets it on reuse", async () => {
    const ctx = loadScripts(["static/js/tooltip.js"], {
      body: '<div id="body"><p>Text</p></div>',
      before(window) { window.matchMedia = media => ({ matches: media.includes("hover: hover") }); },
    });
    contexts.push(ctx);
    const { window, document } = ctx;
    const body = document.getElementById("body"), tip = window.App.tooltip;
    tip.init();
    const shown = () => document.querySelector(".global-tooltip.visible");
    const date = new window.Date(2026, 8, 10, 9, 7);
    tip.answerTime(body, date.toISOString());
    pointer(window, "pointerover", body.firstChild, "touch");
    expect(shown()).toBeNull();
    pointer(window, "pointerover", body.firstChild);
    tip.show(body);
    expect(shown().textContent).toBe("09:07");
    expect(body.textContent).toBe("Text");
    tip.answerTime(body, null);
    await vi.waitFor(() => expect(shown()).toBeNull());
    expect(body.hasAttribute("aria-describedby")).toBe(false);
    tip.answerTime(body, "invalid");
    tip.show(body);
    expect(shown()).toBeNull();
  });

  it.each(["hidden", "removed"])("dismisses a tip when its message controls are %s without a pointer event", async how => {
    const ctx = loadScripts(["static/js/tooltip.js"], {
      body: '<div><button title="Stop the step" aria-describedby="hint">Send now</button></div>'
    });
    contexts.push(ctx);
    const { window, document } = ctx, now = document.querySelector("button");
    window.App.tooltip.init();
    pointer(window, "pointerover", now);
    window.App.tooltip.show(now);
    const tip = document.querySelector(".global-tooltip");
    expect(tip.classList.contains("visible")).toBe(true);
    if (how === "hidden") now.hidden = true;
    else now.parentElement.remove();
    await Promise.resolve();
    expect(tip.getAttribute("aria-hidden")).toBe("true");
    expect(now.getAttribute("aria-describedby")).toBe("hint");
    expect(now.title).toBe("Stop the step");
  });

  // The pointer rests on the send button after a message: its line said
  // "Cancel this run" long after the run had ended.
  it("follows a button that gets another name under the resting pointer", async () => {
    const ctx = loadScripts(["static/js/tooltip.js"], { body: '<button id="send" type="button" title="Cancel this run"></button>' });
    contexts.push(ctx);
    const { window, document } = ctx, send = document.getElementById("send");
    window.App.tooltip.init();
    const tip = document.querySelector(".global-tooltip");
    pointer(window, "pointerover", send);
    window.App.tooltip.show(send);
    expect(tip.textContent).toBe("Cancel this run");
    send.title = "Send question";
    await vi.waitFor(() => expect(tip.textContent).toBe("Send question"));
    // The browser draws no second line of its own.
    expect(send.hasAttribute("title")).toBe(false);
    pointer(window, "pointerout", send, "mouse", document.body);
    expect(send.title).toBe("Send question");
    expect(send.hasAttribute("data-tooltip-title")).toBe(false);
  });

  // A message sent into the running answer stands above the button that sent
  // it, with its pencil and cross: the button's line must not lie over them.
  it("keeps quiet on a button that was pressed, until the pointer has left it", () => {
    vi.useFakeTimers();
    const ctx = loadScripts(["static/js/tooltip.js"], { body: '<button id="send" type="button" title="Send question"><svg></svg></button>' });
    contexts.push(ctx);
    const { window, document } = ctx, send = document.getElementById("send");
    window.App.tooltip.init();
    const shown = () => { vi.advanceTimersByTime(1000); return document.querySelector(".global-tooltip").classList.contains("visible"); };
    pointer(window, "pointerover", send);
    pointer(window, "pointerdown", send);
    send.innerHTML = "<svg></svg>";
    pointer(window, "pointerover", send.firstElementChild);
    expect(shown()).toBe(false);
    expect(send.hasAttribute("title")).toBe(false);
    pointer(window, "pointerout", send, "mouse", document.body);
    expect(send.title).toBe("Send question");
    pointer(window, "pointerover", send);
    expect(shown()).toBe(true);
  });

  it("keeps quiet on the next of a list that moves under the pointer where one was taken out", () => {
    vi.useFakeTimers();
    const ctx = loadScripts(["static/js/tooltip.js"], { body: '<button id="one" title="Remove"></button><button id="two" title="Remove"></button>' });
    contexts.push(ctx);
    const { window, document } = ctx, two = document.getElementById("two");
    window.App.tooltip.init();
    const shown = () => { vi.advanceTimersByTime(1000); return document.querySelector(".global-tooltip").classList.contains("visible"); };
    pointer(window, "pointerdown", document.getElementById("one"), "mouse", null, 900);
    document.getElementById("one").remove();
    pointer(window, "pointerover", two, "mouse", null, 900);
    expect(shown()).toBe(false);
    pointer(window, "pointerout", two, "mouse", document.body);
    pointer(window, "pointerover", two);
    expect(shown()).toBe(true);
  });

  // On a phone the open drawer takes the focus (its panel glyph), and the
  // browser counts a focus set by script as :focus-visible: "Collapse
  // sidebar" appeared under the finger and stayed, nothing takes it away
  // there. The keyboard's line needs a key.
  it("shows the keyboard's line after a key, not for a focus the app moves after a tap", () => {
    vi.useFakeTimers();
    const ctx = loadScripts(["static/js/tooltip.js"], {
      body: `<button id="menu" type="button">Menu</button>
        <button id="close" type="button" title="Collapse sidebar" aria-label="Collapse sidebar"></button>`,
    });
    contexts.push(ctx);
    const { window, document } = ctx;
    window.App.tooltip.init();
    const tip = document.querySelector(".global-tooltip");
    const close = document.getElementById("close");
    // jsdom knows no :focus-visible; a real browser says yes in both cases.
    const matches = close.matches.bind(close);
    close.matches = selector => selector === ":focus-visible" || matches(selector);

    pointer(window, "pointerdown", document.getElementById("menu"), "touch");
    close.focus();
    vi.advanceTimersByTime(1000);
    expect(tip.classList.contains("visible")).toBe(false);
    close.blur();

    document.body.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    close.focus();
    vi.advanceTimersByTime(499);
    expect(tip.classList.contains("visible")).toBe(false);
    vi.advanceTimersByTime(10);
    expect(tip.classList.contains("visible")).toBe(true);
    expect(tip.textContent).toBe("Collapse sidebar");
    close.blur();
    expect(tip.classList.contains("visible")).toBe(false);

    // A click in between is a pointer again.
    pointer(window, "pointerdown", document.getElementById("menu"));
    close.focus();
    vi.advanceTimersByTime(1000);
    expect(tip.classList.contains("visible")).toBe(false);
  });

  // A phone's on-screen keyboard sends a keydown for every letter, and the
  // browser then counts a focus the app moves (a dialog giving it back to
  // its opener) as :focus-visible: the mark's line appeared by itself.
  it("on a screen without hover counts only Tab as reading by keys", () => {
    vi.useFakeTimers();
    const ctx = loadScripts(["static/js/tooltip.js"], {
      body: `<textarea id="field"></textarea>
        <button id="send" type="button" title="Write a message to send" aria-label="Write a message to send"></button>`,
      before(window) {
        window.matchMedia = query => ({ matches: query === "(hover: none)", media: query });
      },
    });
    contexts.push(ctx);
    const { window, document } = ctx;
    window.App.tooltip.init();
    const tip = document.querySelector(".global-tooltip");
    const send = document.getElementById("send");
    const matches = send.matches.bind(send);
    send.matches = selector => selector === ":focus-visible" || matches(selector);
    const field = document.getElementById("field");

    field.focus();
    for (const key of ["T", "e", "Enter"]) {
      field.dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true }));
    }
    send.focus();
    vi.advanceTimersByTime(1000);
    expect(tip.classList.contains("visible")).toBe(false);
    send.blur();

    // A hardware keyboard on a tablet still walks the marks with Tab.
    document.body.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    send.focus();
    vi.advanceTimersByTime(510);
    expect(tip.classList.contains("visible")).toBe(true);
    expect(tip.textContent).toBe("Write a message to send");
  });

  it("takes over a title for the pointer and gives it back, and shows a mark's on a tap", () => {
    vi.useFakeTimers();
    const ctx = loadScripts(["static/js/tooltip.js"], {
      body: `<button id="send" title="Send question" aria-label="Send question"></button>
        <span id="mark" role="img" title="OpenAI · GPT-6 Luna"></span>
        <button id="same" title="Settings">Settings</button>`,
    });
    contexts.push(ctx);
    const { window, document } = ctx;
    window.App.tooltip.init();
    const tip = document.querySelector(".global-tooltip");
    expect(tip.getAttribute("role")).toBe("tooltip");
    const send = document.getElementById("send");
    pointer(window, "pointerover", send);
    // The browser's own grey tooltip has nothing to show while ours waits.
    expect(send.hasAttribute("title")).toBe(false);
    vi.advanceTimersByTime(499);
    expect(tip.classList.contains("visible")).toBe(false);
    vi.advanceTimersByTime(10);
    expect(tip.classList.contains("visible")).toBe(true);
    expect(tip.textContent).toBe("Send question");
    expect(send.getAttribute("aria-describedby")).toBe(tip.id);
    pointer(window, "pointerout", send);
    expect(tip.classList.contains("visible")).toBe(false);
    expect(send.getAttribute("title")).toBe("Send question");

    // A tooltip that only repeats the visible label is not shown.
    pointer(window, "pointerover", document.getElementById("same"));
    vi.advanceTimersByTime(600);
    expect(tip.classList.contains("visible")).toBe(false);
    pointer(window, "pointerout", document.getElementById("same"));

    // Under a finger never: neither a finger coming over a mark nor a tap
    // on it draws the line.
    const mark = document.getElementById("mark");
    pointer(window, "pointerover", mark, "touch");
    pointer(window, "pointerdown", mark, "touch");
    pointer(window, "pointerup", mark, "touch");
    vi.advanceTimersByTime(600);
    expect(tip.classList.contains("visible")).toBe(false);
    expect(mark.hasAttribute("aria-describedby")).toBe(false);
  });

  it("never covers an open menu", () => {
    vi.useFakeTimers();
    const ctx = loadScripts(["static/js/popover.js", "static/js/tooltip.js"], {
      body: `<div id="chip" title="How many models answer side by side">
          <button id="display" aria-expanded="false">1 model</button>
          <div id="menu" role="listbox"><div id="option" role="option">Claude Haiku</div></div>
        </div>
        <button id="send" title="Write a message to send" aria-label="Send"></button>
        <button id="far" title="Settings" aria-label="Open settings"></button>`,
    });
    contexts.push(ctx);
    const { window, document } = ctx;
    const rect = (left, top, right, bottom) => () => ({ left, top, right, bottom, width: right - left, height: bottom - top });
    const menu = document.getElementById("menu");
    const display = document.getElementById("display");
    menu.getBoundingClientRect = rect(400, 300, 700, 736);
    document.getElementById("send").getBoundingClientRect = rect(560, 740, 600, 760);
    document.getElementById("far").getBoundingClientRect = rect(20, 20, 60, 60);
    window.App.tooltip.init();
    window.App.popover.register(menu, { close: () => {} });
    const tip = document.querySelector(".global-tooltip");
    const shown = (element) => {
      pointer(window, "pointerover", element);
      vi.advanceTimersByTime(600);
      const visible = tip.classList.contains("visible");
      pointer(window, "pointerout", element);
      return visible;
    };

    expect(shown(display)).toBe(true);
    window.App.popover.opened(menu, { trigger: display });
    display.setAttribute("aria-expanded", "true");
    // Inside the chip's menu the chip's line has nothing to explain.
    expect(shown(document.getElementById("option"))).toBe(false);
    // The control whose menu is open says nothing over it.
    expect(shown(display)).toBe(false);
    expect(document.getElementById("chip").getAttribute("title")).toBe("How many models answer side by side");
    // The send button sits under the menu's edge: its line above would cover it.
    expect(shown(document.getElementById("send"))).toBe(false);
    expect(shown(document.getElementById("far"))).toBe(true);

    window.App.popover.closed(menu);
    display.setAttribute("aria-expanded", "false");
    expect(shown(document.getElementById("send"))).toBe(true);
  });

  // aria-expanded also marks an open disclosure (the sidebar, a list): only
  // a control whose menu is open stays quiet.
  it("keeps the line of an open disclosure and of a menu control without App.popover", () => {
    vi.useFakeTimers();
    const ctx = loadScripts(["static/js/popover.js", "static/js/tooltip.js"], {
      body: `<button id="collapse" aria-controls="side" aria-expanded="true" title="Collapse sidebar"></button>
        <div id="side"><div id="head" title="All your chats"><button id="list" aria-expanded="true" aria-controls="items"></button></div></div>
        <button id="menuButton" aria-haspopup="menu" aria-expanded="true" title="More actions"></button>
        <button id="quota" aria-controls="card" aria-expanded="false" title="Today's allowance"></button>
        <div id="card"></div>`,
    });
    contexts.push(ctx);
    const { window, document } = ctx;
    window.App.tooltip.init();
    const tip = document.querySelector(".global-tooltip");
    const shown = (element) => {
      pointer(window, "pointerover", element);
      vi.advanceTimersByTime(600);
      const visible = tip.classList.contains("visible");
      pointer(window, "pointerout", element);
      return visible;
    };

    expect(shown(document.getElementById("collapse"))).toBe(true);
    expect(shown(document.getElementById("list"))).toBe(true);
    // A menu control that says so keeps quiet even without App.popover.
    expect(shown(document.getElementById("menuButton"))).toBe(false);
    // A control whose card App.popover holds open keeps quiet without aria-haspopup.
    const quota = document.getElementById("quota");
    const card = document.getElementById("card");
    window.App.popover.opened(card, { trigger: quota });
    quota.setAttribute("aria-expanded", "true");
    expect(shown(quota)).toBe(false);
    window.App.popover.closed(card);
    quota.setAttribute("aria-expanded", "false");
    expect(shown(quota)).toBe(true);
  });

  it("uses free space beside the last attachment, then above the draft unless at the screen edge", () => {
    const ctx = loadScripts(["static/js/tooltip.js"], {
      body: '<div id="attachmentBar"><div class="attachment-chip"><button title="Remove attachment">×</button></div></div>',
    });
    contexts.push(ctx);
    const { window, document } = ctx;
    window.App.tooltip.init();
    const tip = document.querySelector(".global-tooltip");
    tip.getBoundingClientRect = () => ({ width: 140, height: 40 });
    const button = document.querySelector("button");
    for (const [right, top, expected] of [[580, 250, 255], [380, 250, 204], [380, 12, 68]]) {
      document.getElementById("attachmentBar").getBoundingClientRect = () => ({ right });
      button.parentElement.getBoundingClientRect = () => ({ left: 140, width: 190, right: 330, top, height: 50, bottom: top + 50 });
      window.App.tooltip.show(button);
      expect(tip.style.top).toBe(expected + "px");
      window.App.tooltip.hide();
    }
  });

  // A cut-off chat title is shown whole as it was asked; a title that is the
  // page's own word arrives translated from its element.
  it("shows a chat title as asked on a German page, and the page's words in German", async () => {
    const ctx = loadScripts([...GERMAN_SCRIPTS, "static/js/tooltip.js"], {
      body: `<div class="bookmark"><p id="chat" data-tooltip-overflow></p></div><button id="gear"></button>`,
      before: useGerman,
    });
    contexts.push(ctx);
    const { window, document } = ctx;
    const chat = document.getElementById("chat");
    chat.textContent = ENGLISH_QUESTION;
    document.getElementById("gear").title = "Settings";
    Object.defineProperty(chat, "scrollWidth", { value: 300 });
    Object.defineProperty(chat, "clientWidth", { value: 120 });
    window.App.tooltip.init();
    await settleGerman(window);
    vi.useFakeTimers();
    const tip = document.querySelector(".global-tooltip");
    pointer(window, "pointerover", chat);
    vi.advanceTimersByTime(600);
    await settleGerman(window);
    expect(tip.textContent).toBe(ENGLISH_QUESTION);
    pointer(window, "pointerout", chat);
    pointer(window, "pointerover", document.getElementById("gear"));
    vi.advanceTimersByTime(600);
    await settleGerman(window);
    expect(tip.textContent).toBe("Einstellungen");
  });
});

describe("App.confirm's optional parts", () => {
  const contexts = [];
  afterEach(() => contexts.splice(0).forEach(ctx => ctx.window.close()));

  it("lists names with their logo, adds small print and a link, and drops them for the next question", async () => {
    const ctx = loadScripts(["static/js/motion.js", "static/js/modal-dialog.js", "static/js/confirm-dialog.js"]);
    contexts.push(ctx);
    const { window, document } = ctx;
    const answer = window.App.confirm({
      title: "A quick note", body: "These:", note: "Small print.",
      list: [{ text: "OpenAI", icon: "/logo.png", iconClass: "chatgpt-logo" }, { text: "Mistral" }, { text: "" }],
      link: { href: "/privacy#providers", label: "More" },
    });
    const list = document.getElementById("appConfirmList");
    expect(list.hidden).toBe(false);
    expect([...list.querySelectorAll("li")].map(row => row.textContent)).toEqual(["OpenAI", "Mistral"]);
    expect(list.querySelector("img").className).toBe("confirm-modal-list-icon chatgpt-logo");
    expect(list.querySelector("img").getAttribute("alt")).toBe("");
    // Names, not words: the German page leaves them alone.
    expect(list.hasAttribute("data-i18n-skip")).toBe(true);
    expect(document.getElementById("appConfirmNote").textContent).toBe("Small print.");
    expect(document.getElementById("appConfirmLink").hidden).toBe(false);
    document.querySelector("#appConfirmDialog .confirm-accept").click();
    expect(await answer).toBe(true);

    window.App.confirm({ title: "Sign out?" });
    expect(list.hidden).toBe(true);
    expect(list.children).toHaveLength(0);
    expect(document.getElementById("appConfirmNote").hidden).toBe(true);
    expect(document.getElementById("appConfirmLink").hidden).toBe(true);
  });
});
