// "@" and the files of a chat's folder (static/js/connect-files.js with
// connect-mention.js): what the menu shows while the computer still looks,
// what goes into the field, and that one press takes it out again.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

const MAC = "dev_1";
let ctx;
beforeEach(() => vi.useFakeTimers());
afterEach(() => { ctx?.window.close(); ctx = null; vi.useRealTimers(); });

function boot({ able = true, online = true, chat = "c1", ahead = "", steering = null, scripts = [], more = {} } = {}) {
  const device = { id: MAC, files: able, online, consensHelpers: false };
  const state = { chat, pending: [], ahead };
  const model = (plan, id, label) => ({ id: `plan:${plan}:${id}#${MAC}`, model_id: `plan:${plan}:${id}`, device_id: MAC, device, plan, label, available: true });
  ctx = loadScripts(["static/js/app-core.js", "static/js/connect-files.js", "static/js/connect-mention.js", ...scripts], {
    body: '<div class="chat-input-container"><textarea id="questionInput"></textarea></div>',
    before(w) {
      Object.assign(w, { setTimeout, clearTimeout, Date });
      w.HTMLElement.prototype.scrollIntoView = () => {};
      w.App = {
        popover: { register: vi.fn(), opened: vi.fn(), closed: vi.fn() },
        connect: { PROVIDERS: { claude: { family: "anthropic", short: "Claude plan" }, chatgpt: { family: "openai", short: "ChatGPT plan" } },
          owns: id => id.startsWith("plan:"), planOf: id => id.split(":")[1], entry: () => ({ device }), user: () => "anna",
          chat: id => id ? { device: MAC, chat: id } : null,
          ask: vi.fn((_, method, path, { words }, options) => new Promise((resolve, reject) => state.pending.push({ words, path, sign: options.sign, answer: (...files) => resolve({ files: files.map(file => file.endsWith("/") ? { path: file.slice(0, -1), folder: true } : { path: file }) }), fail: reject }))),
          groups: () => [{ kind: "", models: [model("claude", "opus", "Opus 5.6"), model("claude", "sonnet", "Sonnet 5.6")] }, { kind: "", models: [model("chatgpt", "sol", "GPT-5.6 Sol")] }] },
        connectAccess: { folderAhead: () => state.ahead },
        ...more,
        agentChat: { pick: () => ({ model_id: "plan:claude:opus", device_id: MAC }), looksAgent: () => true, steering: () => steering, consensModels: () => [], nextChat: () => state.chat },
      };
    },
  });
  const { window: w, document: d } = ctx;
  const field = d.getElementById("questionInput");
  const shown = () => {
    const menu = d.getElementById("mentionMenu");
    return menu && !menu.hidden ? [...menu.querySelectorAll("[role=option]")].map(row => row.title || row.querySelector(".mention-name").textContent) : null;
  };
  const type = words => {
    field.focus();
    field.value = words;
    field.setSelectionRange(words.length, words.length);
    field.dispatchEvent(new w.Event("input", { bubbles: true }));
    return shown();
  };
  const press = key => { const event = new w.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }); field.dispatchEvent(event); return event.defaultPrevented; };
  const wait = ms => vi.advanceTimersByTimeAsync(ms);
  const say = async (...files) => { state.pending.shift().answer(...files); await wait(0); };
  const chosen = () => d.querySelector("[aria-selected=true]")?.title;
  const remove = (inputType = "deleteContentBackward") => {
    const event = new w.InputEvent("beforeinput", { inputType, bubbles: true, cancelable: true });
    field.dispatchEvent(event);
    return event.defaultPrevented;
  };
  return { w, d, state, field, shown, type, press, wait, say, chosen, remove };
}
const MODELS = ["GPT-5.6 Sol", "Sonnet 5.6"];

describe("the files behind an @", () => {
  it("come first, all at once with the models", async () => {
    const { d, state, type, shown, say } = boot();
    expect(type("Look at @")).toBe(null);
    expect(state.pending[0]).toMatchObject({ words: "", path: "/agent/chats/c1/find", sign: false });
    await say("src/", "README.md");
    expect(shown()).toEqual(["src", "README.md", ...MODELS]);
    expect(d.getElementById("mentionHeading").textContent).toBe("Files and folders");
    expect(d.querySelector("#mentionList [role=group] .mention-heading").textContent).toBe("Give a part to another model");
  });

  it("wait for no computer that is slow, and then move nothing", async () => {
    const { type, shown, say, wait } = boot();
    type("@");
    await wait(399);
    expect(shown()).toBe(null);
    await wait(20);
    expect(shown()).toEqual(MODELS);
    await say("a.js");
    expect(shown()).toEqual([...MODELS, "a.js"]);
  });

  it("ask once for what was typed last, and never show an older answer", async () => {
    const { state, type, shown, say, wait, chosen } = boot();
    type("@");
    await say("app/", "api.js", "zoo.js");
    expect(type("@a")).toEqual(["app", "api.js"]);
    type("@ap");
    expect(type("@app")).toEqual(["app"]);
    await wait(70);
    expect(state.pending.map(({ words }) => words)).toEqual(["app"]);
    type("@appl");
    await say("app/", "wrong.js");
    expect(shown(), "nothing fits, the rows stay for the moment").toEqual(["app"]);
    expect(chosen()).toBe(undefined);
    await wait(70);
    await say("src/apple.js");
    expect([shown(), chosen()]).toEqual([["src/apple.js"], "src/apple.js"]);
  });

  it("Enter takes nothing that no longer fits, and sends nothing either", async () => {
    const { field, type, press, say } = boot();
    type("@");
    await say("app/");
    type("@x");
    expect(press("Enter")).toBe(true);
    expect(field.value).toBe("@x");
  });

  it("does not submit a partial path or take the fading menu while the next file is loading", async () => {
    const { d, type, say, press, field, shown, wait } = boot();
    type("@");
    await say("one.txt");
    press("Enter");
    type("@one.txt @tw");
    expect(d.getElementById("mentionMenu").getAttribute("aria-hidden")).toBe("true");
    expect(press("Enter")).toBe(true);
    expect(field.value).toBe("@one.txt @tw");
    await wait(70);
    await say("two.txt");
    expect(shown()).toEqual(["two.txt"]);
    expect(d.getElementById("mentionMenu").hasAttribute("aria-hidden")).toBe(false);
    press("Tab");
    expect(field.value).toBe("@one.txt @two.txt ");
  });

  it("Escape dismisses a file search even before the computer answers", async () => {
    const { type, say, press, shown } = boot();
    type("@");
    expect(press("Escape")).toBe(true);
    await say("late.txt");
    expect(shown()).toBe(null);
    expect(press("Enter")).toBe(false);
  });

  it("keep the row somebody went to", async () => {
    const { type, press, say, wait, chosen } = boot();
    type("@");
    await say("a1.js", "a2.js", "a3.js");
    press("ArrowDown");
    press("ArrowDown");
    type("@a");
    expect(chosen()).toBe("a3.js");
    await wait(70);
    await say("a9.js", "a3.js");
    expect(chosen()).toBe("a3.js");
  });

  it("give way to a model whose name begins so", async () => {
    const { type, shown, say, wait } = boot();
    type("@");
    await say("solve.js");
    type("@so");
    await wait(70);
    await say("solve.js");
    expect(shown()).toEqual([...MODELS, "solve.js"]);
  });

  it.each(["max@example.com", "max@", "a@src", "@src and more", "@@"])("%s opens nothing", async words => {
    const { state, type, wait } = boot();
    expect(type(words)).toBe(null);
    await wait(500);
    expect(state.pending).toEqual([]);
  });

  it.each([["an older program", { able: false }], ["a computer that is off", { online: false }], ["a new chat without a folder", { chat: "" }]])("%s: the models as before, at once", (_, options) => {
    const { state, type, d } = boot(options);
    expect(type("@")).toEqual(MODELS);
    expect(d.getElementById("mentionHeading").textContent).toBe("Give a part to another model");
    expect(state.pending).toEqual([]);
  });

  it("before the first message asks for the chosen folder, signed", async () => {
    const { state, type } = boot({ chat: "", ahead: "0123456789ab" });
    type("@");
    expect(state.pending[0]).toMatchObject({ path: "/access/folders/0123456789ab/find", sign: true });
  });

  it("does not insert the old project's suggestion after switching folders", async () => {
    const { state, field, type, say, press, shown } = boot({ chat: "", ahead: "one" });
    type("@");
    await say("original.txt");
    expect(shown()).toContain("original.txt");
    state.ahead = "two";
    expect(press("Enter")).toBe(true);
    expect(field.value).toBe("@");
    expect(shown() || []).not.toContain("original.txt");
    expect(state.pending[0].path).toBe("/access/folders/two/find");
    await say("next.txt");
    press("Enter");
    expect(field.value).toBe("@next.txt ");
  });

  it("does not send a delayed query to the previous folder", async () => {
    const { state, type, wait } = boot({ chat: "", ahead: "one" });
    type("@report");
    await wait(0); // Let the caret's selectionchange reach the picker first.
    state.ahead = "two";
    await wait(70);
    expect(state.pending).toEqual([]);
  });

  it.each(["offline", "empty", "previous"])("refreshes @ on a new attempt after the %s result", async outcome => {
    const { state, type, say, shown, wait } = boot();
    type("@");
    if (outcome === "offline") state.pending.shift().fail(new Error("offline"));
    else await say(...(outcome === "previous" ? ["old.txt"] : []));
    await wait(1);
    expect(state.pending).toHaveLength(0);
    type("");
    type("@");
    expect(state.pending).toHaveLength(1);
    await say("created.txt");
    expect(shown()).toContain("created.txt");
    expect(shown()).not.toContain("old.txt");
  });

  it("are there for words into a running answer too", async () => {
    const { type, shown, say } = boot({ steering: { title: "" } });
    type("@");
    await say("a.js");
    expect(shown()).toContain("a.js");
  });

  it("an error leaves the models, and another chat or account gets no answer of the first", async () => {
    const { w, state, type, shown, wait, say } = boot();
    type("@");
    state.pending.shift().fail(new Error("offline"));
    await wait(0);
    expect(shown()).toEqual(MODELS);
    type("");
    type("@a");
    await wait(70);
    state.chat = "c2";
    await say("secret.js");
    expect(shown() || []).not.toContain("secret.js");
    w.dispatchEvent(new w.CustomEvent("consensio:auth-state", { detail: { uid: "anna" } }));
    state.chat = "c1";
    type("");
    type("@b");
    await wait(70);
    w.dispatchEvent(new w.CustomEvent("consensio:auth-state", { detail: { uid: "" } }));
    await say("b.js");
    expect(shown() || []).not.toContain("b.js");
  });

  it("keeps markup in a name as text", async () => {
    const { d, type, say } = boot();
    type("@");
    await say("x/<img src=x>.js");
    expect(d.querySelector("#mentionMenu img")).toBe(null);
    expect(d.querySelector(".mention-name").textContent).toBe("<img src=x>.js");
    expect(d.querySelector(".mention-folder").textContent).toBe("x");
  });
});

describe("a path in the field", () => {
  async function chosen(file, before = "See @") {
    const all = boot();
    all.type(before);
    await all.say(file);
    all.press("Enter");
    return all;
  }

  it.each([["src/app.js", "See @src/app.js "], ["src/", "See @src/ "], ["my notes/a b.md", 'See @"my notes/a b.md" ']])("%s", async (file, value) => {
    const { field, shown } = await chosen(file);
    expect(field.value).toBe(value);
    expect(shown()).toBe(null);
  });

  it("is marked, and Backspace takes all of it", async () => {
    const { d, field, type, remove, wait, shown } = await chosen("src/app.js");
    const marks = () => [...d.querySelectorAll(".composer-paths span")].map(node => node.textContent);
    expect(marks()).toEqual(["@src/app.js"]);
    expect(d.querySelector(".composer-paths > div").textContent).toBe("See @src/app.js \n");
    type("See @src/app.js");
    await wait(500);
    expect(shown(), "it stands already").toBe(null);
    expect(remove()).toBe(true);
    expect(field.value).toBe("See ");
    expect(d.querySelector(".composer-paths")).toBe(null);
    expect(remove()).toBe(false);
  });

  it("in the middle or before it, too, but only what is one", async () => {
    const { field, type, remove } = await chosen("src/app.js");
    type("@src/app.js, @src/app.jsx");
    expect(remove()).toBe(false);
    field.setSelectionRange(0, 0);
    expect(remove("deleteContentForward")).toBe(true);
    expect(field.value).toBe(", @src/app.jsx");
  });

  it("names no model of consens", async () => {
    const { w } = boot();
    w.App.connect.groups = () => [{ models: [{ device_id: MAC, device: { consensHelpers: true }, label: "Opus" }] }];
    w.App.agentChat.consensModels = () => [{ id: "g", label: "Grok", provider: "grok" }];
    const named = words => w.App.connectMention.named(words, MAC).length;
    expect(["@Grok", "@Grok, please", "@Grok."].map(named)).toEqual([1, 1, 1]);
    expect(["@grok/a.js", "@grok.js", '@"grok a.js"'].map(named)).toEqual([0, 0, 0]);
  });
});

describe("beside the list behind a /", () => {
  it("only one of the two is open, and a skill, a file and a model stand in one message", async () => {
    const { d, field, type, shown, say, press, wait } = boot({ scripts: ["static/js/composer-slash.js"],
      more: { commands: { available: () => [], run: vi.fn() }, connectTools: { skills: () => ["review"] } } });
    const slash = () => { const menu = d.getElementById("slashMenu"); return Boolean(menu && !menu.hidden); };
    expect([type("/re"), slash()]).toEqual([null, true]);
    press("Enter");
    expect([field.value, slash(), shown()]).toEqual(["/review ", false, null]);
    type("/review @app");
    await wait(100);
    await say("src/app.js");
    expect([shown(), slash()]).toEqual([["src/app.js"], false]);
    press("Enter");
    expect([field.value, shown(), slash()]).toEqual(["/review @src/app.js ", null, false]);
    type("/review @src/app.js @Sonnet");
    await wait(100);
    await say();
    expect([shown(), slash()]).toEqual([["Sonnet 5.6"], false]);
    press("Enter");
    expect(field.value).toMatch(/^\/review @src\/app\.js @Sonnet 5\.6/);
    // A path at the very beginning is no command.
    type("@src/");
    await wait(100);
    await say("src/");
    expect([shown(), slash()]).toEqual([["src"], false]);
  });
});
