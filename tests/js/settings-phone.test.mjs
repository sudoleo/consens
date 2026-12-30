import { describe, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

// Settings on a phone: a page that is asked to turn round, or to go on,
// while it still moves does so from where it stands.
const BODY = `<dialog id="systemPromptModal" data-presentation="page"><div class="settings-modal-content">
  <h2 id="settingsTitle" tabindex="-1">Settings</h2><h2 id="settingsPageTitle" tabindex="-1"></h2>
  <button id="settingsBackButton"><span class="settings-back-label"></span></button>
  <button id="settingsPageAction"></button><button id="closeSystemPromptModal"></button>
  <div class="settings-layout">
    <div class="settings-side"><p class="settings-large-title">Settings</p>
      <nav class="settings-nav"><button data-settings-tab="displaySettingsSection">Display
        <span class="settings-nav-value"></span></button></nav></div>
    <div id="settingsBody"><section id="displaySettingsSection" class="settings-category">
      <div class="settings-section"><label class="settings-choice-row"><strong>Appearance</strong>
        <select id="themeSelect"><option value="">Automatic</option><option value="light">Light</option><option value="dark">Dark</option></select></label></div>
      <details id="ownKeySettings" data-settings-page><summary>Own key</summary></details>
    </section></div>
  </div></div></dialog><button id="editSystemPromptBtn"></button>`;

const settle = () => new Promise(resolve => setTimeout(resolve));

async function boot() {
  const { window, document } = loadScripts(["static/js/motion.js", "static/js/settings-phone.js"], {
    body: BODY,
    before(window) {
      window.matchMedia = query => ({ matches: query.includes("max-width"), addEventListener() {} });
      // Long after Settings opened: a section then slides in.
      Object.defineProperty(window.performance, "now", { value: () => 5000 });
    },
  });
  const motions = [];
  // Where a pane stands: at the start of its animation until at() moves it.
  window.Element.prototype.animate = function (frames, options) {
    const x = frame => parseFloat(/translateX\(([^p]+)px/.exec(frame.transform)[1]);
    const motion = { pane: this, from: x(frames[0]), to: x(frames[1]), options, cancel: vi.fn(() => { motion.x = null; }) };
    motion.x = motion.from;
    motion.finished = new Promise(resolve => { motion.finish = () => { motion.x = motion.to; resolve(); }; });
    motions.push(motion);
    return motion;
  };
  const computed = window.getComputedStyle.bind(window);
  window.getComputedStyle = (node, pseudo) => {
    const running = motions.findLast(motion => motion.pane === node && motion.x !== null);
    return running ? { transform: `matrix(1, 0, 0, 1, ${running.x}, 0)` } : computed(node, pseudo);
  };
  document.querySelector(".settings-layout").getBoundingClientRect = () => ({ width: 400 });
  const dialog = document.getElementById("systemPromptModal");
  dialog.setAttribute("open", "");
  await settle();
  return {
    window, document, dialog, motions,
    side: document.querySelector(".settings-side"),
    pane: document.getElementById("settingsBody"),
    section: () => window.App.settingsPhone.follow("displaySettingsSection", { via: "nav" }),
    page: () => document.querySelector("[data-settings-open-page]").click(),
    back: () => window.App.settingsPhone.back(),
    level: () => window.App.settingsPhone.level(),
    ghosts: () => Array.from(document.querySelectorAll(".is-settings-ghost")),
    last: count => motions.slice(-count).map(({ pane, from, to }) => [pane, from, to]),
  };
}

describe("Settings pages under a quick second tap", () => {
  it("turns an incoming section round where it stands, in the time that way takes", async () => {
    const p = await boot();
    p.section();
    expect(p.last(2)).toEqual([[p.pane, 400, 0], [p.side, 0, -120]]);
    const [top, under] = p.motions;
    top.x = 100;
    under.x = -90;
    p.back();
    expect(p.level()).toBe(0);
    expect(p.last(2)).toEqual([[p.pane, 100, 400], [p.side, -90, 0]]);
    expect(p.motions.at(-1).options.duration).toBe(0.75 * p.motions[0].options.duration);
    p.motions.at(-1).x = -30;
    p.motions.at(-2).x = 300;
    p.section();
    expect(p.last(2)).toEqual([[p.pane, 300, 0], [p.side, -30, -120]]);
    p.motions.slice(-2).forEach(motion => motion.finish());
    await settle();
    expect(p.level()).toBe(1);
    expect(p.document.querySelector("[data-settings-moving]")).toBeNull();
    expect(p.pane.style.zIndex).toBe("");
  });

  it.each(["pointerup", "pointercancel", "reset"])("settles a two-finger interruption on %s", async end => {
    const p = await boot();
    p.section();
    p.motions.forEach(motion => motion.finish());
    await settle();
    const pointer = (type, x, id = 1) => {
      const event = new p.window.MouseEvent(type, { bubbles: true, clientX: x });
      Object.defineProperties(event, {
        pointerType: { value: "touch" }, pointerId: { value: id }, isPrimary: { value: id === 1 },
      });
      p.dialog.dispatchEvent(event);
    };
    pointer("pointerdown", 8);
    pointer("pointermove", 205);
    expect(p.pane.style.transform).not.toBe("");
    pointer("pointerdown", 300, 2);
    pointer("pointerup", 300, 2);
    if (end === "reset") p.window.App.settingsPhone.follow("displaySettingsSection", { overview: true });
    else pointer(end, 205);
    p.motions.slice(-2).forEach(motion => motion.finish());
    await settle();
    expect(p.level()).toBe(end === "pointercancel" ? 1 : 0);
    expect(p.document.querySelector("[data-settings-moving]")).toBeNull();
    expect(p.pane.style.transform).toBe("");
    expect(p.side.style.transform).toBe("");
    expect(p.pane.style.zIndex).toBe("");
  });

  it("lets a page fly out to its end under a second Back", async () => {
    const p = await boot();
    p.section();
    p.motions.forEach(motion => motion.finish());
    await settle();
    p.page();
    p.motions.forEach(motion => motion.finish());
    await settle();
    expect([p.level(), p.ghosts().length]).toEqual([2, 0]);
    p.back();
    const [out, section] = p.motions.slice(-2);
    out.x = 180;
    section.x = -60;
    p.back();
    expect(p.level()).toBe(0);
    expect(p.last(2)).toEqual([[p.pane, -60, 400], [p.side, -120, 0]]);
    // Still on its own way, not wiped off half across the screen.
    expect(p.ghosts()).toEqual([out.pane]);
    expect(out.cancel).not.toHaveBeenCalled();
    out.finish();
    await settle();
    expect(p.ghosts()).toEqual([]);
  });

  it("brings the overview along when a page is opened before its section has covered it", async () => {
    const p = await boot();
    p.section();
    p.motions[0].x = 200;
    p.motions[1].x = -60;
    p.page();
    const [ghost] = p.ghosts();
    expect(p.last(3)).toEqual([[p.pane, 400, 0], [ghost, 200, -120], [p.side, -60, -120]]);
  });

  it("holds a slide at its start until the new page is painted", async () => {
    const p = await boot();
    const waiting = [];
    p.window.requestAnimationFrame = run => waiting.push(run);
    p.section();
    expect(p.motions).toHaveLength(0);
    expect(p.pane.style.transform).toBe("translateX(400px)");
    expect(p.side.style.transform).toBe("translateX(0px)");
    expect(p.document.querySelector("[data-settings-top]")).toBe(p.pane);
    expect(p.side.querySelector("[data-settings-tab]").hasAttribute("data-settings-going")).toBe(true);
    while (waiting.length) waiting.shift()();
    expect(p.motions).toHaveLength(2);
    expect([p.pane.style.transform, p.side.style.transform]).toEqual(["", ""]);
    p.motions.forEach(motion => motion.finish());
    await settle();
    expect(p.document.querySelector("[data-settings-going], [data-settings-top], [data-settings-moving]")).toBeNull();
  });

  it("goes back from where a page stands that has not begun to slide", async () => {
    const p = await boot();
    const waiting = [];
    p.window.requestAnimationFrame = run => waiting.push(run);
    p.section();
    p.back();
    while (waiting.length) waiting.shift()();
    p.motions.forEach(motion => motion.finish());
    await settle();
    expect(p.level()).toBe(0);
    expect([p.pane.style.transform, p.side.style.transform]).toEqual(["", ""]);
    expect(p.ghosts()).toHaveLength(0);
  });

  it("keeps the height a pane was seen at when the bar above grows or shrinks", async () => {
    const p = await boot();
    const layout = p.document.querySelector(".settings-layout");
    const content = p.document.querySelector(".settings-modal-content");
    Object.defineProperties(layout, { offsetHeight: { value: 600 },
      offsetTop: { get: () => (content.dataset.settingsLevel === "0" ? 68 : 56) } });
    const frames = [];
    const animate = p.window.Element.prototype.animate;
    p.window.Element.prototype.animate = function (keys, options) {
      frames.push([this, ...keys.map(key => key.transform)]);
      return animate.call(this, keys, options);
    };
    content.dataset.settingsLevel = "0";
    p.section();
    expect(frames).toEqual([[p.pane, "translateX(400px)", "translateX(0px)"],
      [p.side, "translateX(0px) translateY(12px)", "translateX(-120px) translateY(12px)"]]);
    p.motions.forEach(motion => motion.finish());
    await settle();
    p.back();
    expect(frames.slice(2)).toEqual([[p.pane, "translateX(0px) translateY(-12px)", "translateX(400px) translateY(-12px)"],
      [p.side, "translateX(-120px)", "translateX(0px)"]]);
  });

  it("shows in the picture of a page only what the page showed", async () => {
    const p = await boot();
    p.document.head.insertAdjacentHTML("beforeend", "<style>#hiddenById { display: none; }</style>");
    p.document.getElementById("displaySettingsSection").insertAdjacentHTML("beforeend", '<p id="hiddenById" class="secret">No</p>');
    p.section();
    p.motions.forEach(motion => motion.finish());
    await settle();
    p.page();
    const [ghost] = p.ghosts();
    expect(ghost.querySelector(".secret").style.display).toBe("none");
    expect(ghost.style.visibility).toBe("");
  });

  it("takes no frame while closed, reads its values at rest and has them as it opens", async () => {
    const p = await boot();
    const value = p.document.querySelector(".settings-nav-value");
    expect(value.textContent).toBe("Automatic");
    const select = p.document.getElementById("themeSelect");
    select.value = "light";
    p.document.body.classList.toggle("is-a");
    await settle();
    expect(value.textContent).toBe("Light");
    p.dialog.removeAttribute("open");
    await settle();
    const frames = vi.spyOn(p.window, "requestAnimationFrame");
    select.value = "dark";
    p.document.body.classList.add("dark-mode");
    p.document.body.classList.add("keyboard-open");
    await settle();
    expect(frames).not.toHaveBeenCalled();
    expect(value.textContent).toBe("Light");
    await vi.waitFor(() => expect(value.textContent).toBe("Dark"), { timeout: 3000 });
    expect(frames).not.toHaveBeenCalled();
    select.value = "light";
    p.dialog.setAttribute("open", "");
    await settle();
    expect(value.textContent).toBe("Light");
  });
});
