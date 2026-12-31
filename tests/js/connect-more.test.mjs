/**
 * The card with which the AI of a chat asks for the whole computer
 * (static/js/connect-more.js): what it says, the one click that lets the same
 * chat go on, and when there is none.
 */
import { afterEach, describe, expect, it } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

const MAC = "a".repeat(16), CHAT = `pc_${MAC}_1`;
const settle = () => new Promise(done => setTimeout(done, 5));
const turn = (more = {}) => ({ id: "t1", plan_chat: CHAT, status: "completed", agent_settings: { model_id: "claude" }, access_wanted: { reason: "Der Ordner Fotos liegt außerhalb." }, ...more });

let env;
afterEach(() => { env?.window.close(); env = null; });

function boot({ most = "all", ready = true } = {}) {
  const state = { access: "folder", most, ready, busy: false, open: CHAT, done: [], asking: false, listener: null };
  env = loadScripts(["static/js/connect-more-gate.js", "static/js/connect-more.js"], {
    body: '<div><div id="agentAnswerBody">Done.</div></div><div class="old"><div id="old">Old.</div></div>',
    before(w) {
      w.App = {
        t: (text, values = {}) => text.replace(/\{(\w+)\}/g, (_, name) => values[name]),
        connect: { PROVIDERS: { claude: { name: "Claude" } }, planOf: id => id, chat: () => ({ device: MAC }), deviceName: () => "Mac",
          project: () => ({ access: state.access }), subscribe: listener => { state.listener = listener; } },
        connectAccess: { of: () => ({ most: state.most }), ready: async () => state.ready, refresh() {}, choose: async (access, folder, device, { only }) => { state.done.push(["choose", access, only]); },
          askThere: async (_, what, wanted) => { state.asking = true; state.done.push(["ask", what, wanted]); }, waiting: () => (state.asking ? "Confirm it on Mac." : "") },
        agentChat: { answering: () => state.busy, openChat: () => state.open, act: action => state.done.push(["act", action]) },
      };
    },
  });
  const { window: w, document: d } = env;
  const body = d.getElementById("agentAnswerBody");
  const card = () => d.querySelector(".access-wanted");
  return { state, d, card, show: (one = turn(), where = body) => w.App.connectMore.under(where, one),
    click: async words => { [...card().querySelectorAll("button")].find(node => node.textContent === words).click(); await settle(); },
    told: async () => { state.listener({}); await settle(); }, words: () => [...card().querySelectorAll("h3, p")].map(node => node.textContent) };
}

describe("App.connectMore", () => {
  it("only loads for a request and discards a late card after a new answer or account change", async () => {
    const { show, card } = boot();
    const app = env.window.App, real = app.connectMoreCard;
    delete app.connectMoreCard;
    const loads = [];
    let finish;
    app.authState = { generation: 1 };
    app.later = { ready: () => false, load: name => new Promise(resolve => { loads.push(name); finish = resolve; }) };
    await show(turn({ access_wanted: null }));
    expect(loads).toEqual([]);
    for (const change of [() => show(null), () => app.authState.generation++, () => {}]) {
      const shown = show();
      change();
      app.connectMoreCard = real;
      finish(true);
      await shown;
      expect(Boolean(card())).toBe(loads.length === 3);
      delete app.connectMoreCard;
    }
    expect(loads).toEqual(["connect-more", "connect-more", "connect-more"]);
  });

  it("says who needs it, why and what it means, and one click lets the same chat go on", async () => {
    const { state, show, words, click } = boot();
    show();
    expect(words()).toEqual(["Claude needs access to the whole computer", "Der Ordner Fotos liegt außerhalb.",
      "It can then read and change files everywhere on Mac and doesn’t ask first."]);
    await click("Allow and continue");
    expect(state.done).toEqual([["choose", "all", true], ["act", "continue"]]);
  });

  it("asks at the computer first where it was never granted, and goes on by itself once it was", async () => {
    const { state, show, words, click, told } = boot({ most: "folder" });
    show();
    await click("Allow and continue");
    expect(state.done).toEqual([["ask", "access", "all"]]);
    expect(words()[2]).toBe("Confirm it on Mac.");
    state.most = "all";
    state.asking = false;
    await told();
    await told();
    expect(state.done.slice(1)).toEqual([["choose", "all", true], ["act", "continue"]]);
  });

  it("does nothing where this browser is not approved or another chat stands there meanwhile", async () => {
    const strange = boot({ ready: false });
    strange.show();
    await strange.click("Allow and continue");
    expect(strange.state.done).toEqual([]);
    const { state, show, click, told } = boot({ most: "folder" });
    show();
    await click("Allow and continue");
    Object.assign(state, { most: "all", open: "another" });
    await told();
    expect(state.done).toEqual([["ask", "access", "all"]]);
  });

  it("does not apply an earlier request to a later answer in the same chat", async () => {
    const { state, show, click, told } = boot({ most: "folder" });
    show();
    await click("Allow and continue");
    show(null);
    show(turn({ id: "t2" }));
    state.most = "all";
    await told();
    expect(state.done).toEqual([["ask", "access", "all"]]);
  });

  it("ignores an approval that returns after the original answer left the page", async () => {
    let resolve;
    const { state, show, click } = boot({ ready: new Promise(done => { resolve = done; }) });
    show();
    await click("Allow and continue");
    show(null);
    resolve(true);
    await settle();
    expect(state.done).toEqual([]);
  });

  it("goes with Not now, with the access, and stands under the newest finished answer alone", async () => {
    const { state, d, show, card, click, told } = boot();
    show(turn(), d.getElementById("old"));
    expect(card()).toBeNull();
    show(turn({ status: "failed" }));
    expect(card()).toBeNull();
    show();
    state.access = "all";
    await told();
    expect(card().hidden).toBe(true);
    state.access = "folder";
    await told();
    expect(card().hidden).toBe(false);
    await click("Not now");
    expect(card().hidden).toBe(true);
    show();
    expect(card().hidden).toBe(true);
    show(turn({ access_wanted: undefined }));
    expect(card()).toBeNull();
  });
});

it("only asks for access after retrying the failed load and approving the card", async () => {
  const { show, card, state, click } = boot();
  const app = env.window.App;
  let loaded = false;
  app.later = { ready: () => loaded, load: async () => loaded };
  await show();
  expect(card()?.textContent).toContain("Retry");
  expect(state.done).toEqual([]);
  loaded = true;
  await click("Retry");
  expect(card().textContent).toContain("Allow and continue");
  expect(state.done).toEqual([]);
});

it("locks Allow before waiting for device approval and until the choice completes", async () => {
  const { show, card, state } = boot();
  const pending = Promise.withResolvers();
  env.window.App.connectAccess.ready = () => pending.promise;
  await show();
  const allow = card().querySelector("button");
  allow.click();
  allow.click();
  expect(allow.disabled).toBe(true);
  pending.resolve(true);
  await settle();
  expect(state.done).toEqual([["choose", "all", true], ["act", "continue"]]);
});

it("retries only the same unanswered request from the same account", async () => {
  const { show, card, state } = boot();
  const app = env.window.App;
  app.authState = { generation: 1 };
  let loads = 0;
  app.later = { ready: () => false, load: async () => { loads++; return false; } };
  const request = turn();
  await Promise.all([show(request), show(request)]);
  expect(env.document.querySelectorAll(".access-wanted")).toHaveLength(1);
  const retry = card().querySelector("button");
  app.authState.generation++;
  retry.click();
  await show(null);
  expect(card()).toBeNull();
  retry.click();
  expect(loads).toBe(2);
  expect(state.done).toEqual([]);
});
