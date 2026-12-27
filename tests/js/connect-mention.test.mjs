// App.connectMention (static/js/connect-mention.js): whom an "@" can name in a
// chat on the user's computer, and whom of consens a message really names.
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

const MAC = "dev_1";
const AT_CONSENS = [["gemini-3-pro", "Gemini 3 Pro", "gemini"], ["gemini-3", "Gemini 3", "gemini"], ["gpt", "GPT-5.6 Sol", "openai"],
  ["deepseek", "DeepSeek V4.1", "deepseek"], ["grok", "Grok 5", "grok"], ["kimi", "Kimi K3", "moonshot"]]
  .map(([id, label, provider]) => ({ id, label, provider }));

let ctx;
afterEach(() => { ctx?.window.close(); ctx = null; });

function boot({ able = true, images = false, cloud = false, several = [], steering = null } = {}) {
  const device = { id: MAC, consensHelpers: able, consensImages: images, consensCloud: cloud };
  const model = (plan, id, label) => ({ id: `plan:${plan}:${id}#${MAC}`, model_id: `plan:${plan}:${id}`, device_id: MAC, device, plan, label, available: true });
  ctx = loadScripts(["static/js/app-core.js", "static/js/connect-mention.js"], {
    body: '<textarea id="questionInput"></textarea>',
    before(w) {
      w.HTMLElement.prototype.scrollIntoView = () => {};
      w.App = {
        popover: { register: vi.fn(), opened: vi.fn(), closed: vi.fn() },
        connect: { PROVIDERS: { claude: { family: "anthropic", short: "Claude plan" }, chatgpt: { family: "openai", short: "ChatGPT plan" } },
          owns: id => id.startsWith("plan:"), planOf: id => id.split(":")[1],
          groups: () => [{ kind: "", models: [model("claude", "opus", "Opus 5.6")] }, { kind: "", models: [model("chatgpt", "sol", "GPT-5.6 Sol")] }] },
        connectSeveral: { chosen: () => several },
        agentChat: { pick: () => ({ model_id: "plan:claude:opus", device_id: MAC }), looksAgent: () => true, steering: () => steering, consensModels: () => AT_CONSENS },
      };
    },
  });
  const { window: w, document: d } = ctx;
  const field = d.getElementById("questionInput");
  const type = words => {
    field.focus();
    field.value = words;
    field.setSelectionRange(words.length, words.length);
    field.dispatchEvent(new w.Event("input", { bubbles: true }));
    const menu = d.getElementById("mentionMenu");
    return menu && !menu.hidden ? [...menu.querySelectorAll("[role=option]")].map(row => row.querySelector(".mention-name").textContent) : [];
  };
  const press = (key, init) => field.dispatchEvent(new w.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }));
  const named = words => w.App.connectMention.named(words, MAC).map(one => one.model_id);
  return { w, d, field, type, press, named };
}

const LABELS = AT_CONSENS.map(({ label }) => label);

describe("the menu behind an @", () => {
  it.each([{ isComposing: true }, { isComposing: false, keyCode: 229 }])("leaves the choice to the keyboard (%j)", ime => {
    const { field, type, press } = boot();
    expect(type("日本語 @")[0]).toBe("GPT-5.6 Sol");
    for (const key of ["Enter", "ArrowDown", "Tab", "Escape"]) expect(press(key, ime)).toBe(true);
    expect(field.value).toBe("日本語 @");
    expect(press("Enter")).toBe(false);
    expect(field.value).toBe("日本語 @GPT-5.6 Sol ");
  });

  it("lists the plans first and then, with what it costs, the models of consens", () => {
    const { d, field, type, press } = boot();
    expect(type("Let @")).toEqual(["GPT-5.6 Sol", ...LABELS]);
    const group = d.querySelector("#mentionList [role=group]");
    expect(group.querySelectorAll("[role=option]")).toHaveLength(LABELS.length);
    expect(d.getElementById(group.getAttribute("aria-describedby")).textContent).toBe("What you give them goes to consens and uses your daily allowance.");
    press("ArrowDown");
    const row = d.querySelector("[aria-selected=true]");
    expect([row.querySelector(".mention-name").textContent, field.getAttribute("aria-activedescendant")]).toEqual(["Gemini 3 Pro", row.id]);
    press("ArrowUp");
    press("ArrowUp");
    expect(d.querySelector("[aria-selected=true] .mention-name").textContent).toBe("Kimi K3");
    press("Enter");
    expect(field.value).toBe("Let @Kimi K3 ");
  });

  it("writes whose model it is where the plan has the same", () => {
    const { field, type, press, named } = boot();
    type("@gpt");
    press("ArrowDown");
    press("Enter");
    expect(field.value).toBe("@GPT-5.6 Sol (consens) ");
    expect(named(field.value)).toEqual(["consens:gpt"]);
    expect(named("@GPT-5.6 Sol checks")).toEqual([]);
  });

  it.each([["an older program or server", { able: false }], ["several models at once", { several: [{}, {}] }], ["words into a running answer", { steering: {} }]])(
    "has no models of consens with %s", (_, options) => {
      const { d, type } = boot(options);
      expect(type("Let @")).toEqual(["GPT-5.6 Sol"]);
      expect(d.querySelector("[role=group]")).toBe(null);
    });

  it("has pictures beside those models, in the words of the page, until the message has them", () => {
    const { w, d, field, type, press } = boot({ images: true });
    w.App.t = words => ({ Image: "Bild" })[words] || words;
    expect(type("@")).toEqual(["GPT-5.6 Sol", "Bild", ...LABELS]);
    expect(d.querySelector("#mentionList [role=group] [role=option]").textContent).toBe("Bildgoes to an image provider");
    type("Mach ein @bi");
    expect(d.getElementById("mentionConsensCost").textContent).toBe("Description and photo go to consens and use your daily allowance.");
    press("Enter");
    expect(field.value).toBe("Mach ein @Bild ");
    expect(type("@Bild von einem Boot, @")).not.toContain("Bild");
    expect(boot({ images: true, able: false }).type("@")).toEqual(["GPT-5.6 Sol", "Image"]);
    expect(boot({ images: true, steering: {} }).type("@")).toEqual(["GPT-5.6 Sol"]);
  });

  it("offers no fifth, and none twice", () => {
    const { type } = boot();
    expect(type("@Gemini 3, @")).not.toContain("Gemini 3");
    expect(type("@Gemini 3, @Gemini 3 Pro, @Grok 5, @Kimi K3, @")).toEqual(["GPT-5.6 Sol"]);
  });
});

describe("whom a message names", () => {
  it.each([
    ["@Gemini 3 Pro soll die Quellen gegenprüfen", ["consens:gemini-3-pro"]],
    ["Erst (@gemini 3), dann @DeepSeek V4.1.", ["consens:gemini-3", "consens:deepseek"]],
    ["@Gemini 3.5, @Gemini 30 und @Kimi K3x", []],
    ["max@Grok 5", []],
    ["Grok 5 soll prüfen", []],
    ["@Grok 5 und noch einmal @Grok 5", ["consens:grok"]],
    ["@Grok 5 @Kimi K3 @Gemini 3 @Gemini 3 Pro @DeepSeek V4.1", ["consens:grok", "consens:kimi", "consens:gemini-3", "consens:gemini-3-pro"]],
  ])("%s", (words, ids) => { expect(boot().named(words)).toEqual(ids); });

  it.each([["@Bild ein Boot", true], ["Mal mir ein Boot (@image)", true], ["@Image, bitte", true], ["@Bilder", false], ["@bild.png", false], ["@Bild/a.png", false],
    ["ein Bild", false], ["max@image", false], [undefined, false]])("allows pictures: %s", (words, allowed) => {
    expect(boot({ images: true }).w.App.connectMention.images(words, MAC)).toBe(allowed);
    expect(boot().w.App.connectMention.images(words, MAC)).toBe(false);
  });

  it("puts the word before what is written when a picture is to be changed, once", () => {
    const { w, d, field } = boot({ images: true });
    w.App.connect.chat = id => id === "pc" ? { device: MAC } : null;
    field.value = "mit Abendlicht";
    w.App.connectMention.picture("consens-chat");
    expect(field.value).toBe("mit Abendlicht");
    field.focus();
    w.App.connectMention.picture("pc");
    w.App.connectMention.picture("pc");
    expect(field.value).toBe("@Image mit Abendlicht");
    expect(d.getElementById("mentionMenu")?.hidden ?? true).toBe(true);
  });

  it("names nobody where the computer cannot do it", () => { expect(boot({ able: false }).named("@Grok 5")).toEqual([]); });
});

describe("@Cloud", () => {
  it("stands beside the models only where the computer and the account have it, and is read back out of the words", () => {
    const { w, d, field, type, press } = boot({ cloud: true });
    expect(type("@clo")).toEqual(["Cloud"]);
    expect(d.querySelector("[role=option]").textContent).toContain("your computer at consens");
    press("Enter");
    expect(field.value).toBe("@Cloud ");
    const { cloud, images } = w.App.connectMention;
    expect(["@Cloud compare the prices", "please, @cloud: go", "(@Cloud)"].map(words => cloud(words, MAC))).toEqual([true, true, true]);
    // A file, a folder, a longer word and an address name nobody.
    expect(["@Cloudflare", "@cloud/readme.md", "@cloud.md", "me@cloud", "no word"].map(words => cloud(words, MAC))).toEqual([false, false, false, false, false]);
    expect(images("@Cloud", MAC)).toBe(false);
    // Named once is enough.
    expect(type("@Cloud and @clo")).toEqual([]);
  });

  it("is not offered, and names nothing, where the computer cannot", () => {
    const { w, type } = boot();
    expect(type("@clo")).toEqual([]);
    expect(w.App.connectMention.cloud("@Cloud go", MAC)).toBe(false);
  });
});
