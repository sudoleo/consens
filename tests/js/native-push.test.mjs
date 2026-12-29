import { describe, expect, it } from "vitest";
import { filterRecovery } from "./helpers/pushFilter.mjs";
import { loadScripts } from "./helpers/appWindow.mjs";

// static/js/native-push.js between push.js and run-notify.js, in the iPhone
// app: signing the phone on and off, for whom, and when iOS may ask.
const PREF = "consensio.runNotify.v1", RECORD = "consensio.push.v1";
const ID = "f".repeat(64);
const settle = (ms = 10) => new Promise(resolve => setTimeout(resolve, ms));

function boot({ uid = "u1", served = true, capable = true, permission = "default", answer = "granted", registered = false,
  token = "0a1b", storage = {}, answers = {}, reaches = true, start = null } = {}) {
  // `start`: where a display can be begun, null in an app that has none, an Error where iOS did not say.
  const phone = { permission, registered, token, start };
  const calls = { order: [], requests: [], toasts: [] };
  let hidden = false;
  const state = () => ({ ok: true, permission: phone.permission, connected: phone.registered });
  const push = async action => {
    calls.order.push(action);
    if (action === "ask" && phone.permission === "default") phone.permission = answer;
    if (action === "register") {
      if (phone.permission !== "granted" || !reaches) throw Object.assign(new Error(""), { code: "failed" });
      phone.registered = true;
      return { ok: true, token: phone.token, environment: "production" };
    }
    if (action === "unregister") phone.registered = false;
    return state();
  };
  const { window, document } = loadScripts(["static/js/tab-status.js", "static/js/push.js", "static/js/native-push.js", "static/js/run-notify.js"], {
    body: `<div id="runNotifySetting" data-push-key="" ${served ? "data-push-app" : ""} hidden>
      <small></small><input type="checkbox" id="runNotifySwitch"><p id="runNotifyPermission"></p></div>`,
    before(w) {
      Object.entries(storage).forEach(([name, value]) => w.localStorage.setItem(name, typeof value === "string" ? value : JSON.stringify(value)));
      Object.defineProperty(w, "isSecureContext", { configurable: true, value: true });
      Object.defineProperty(w.document, "hidden", { configurable: true, get: () => hidden });
      // WebKit in an app has no Notification at all.
      delete w.Notification;
      w.auth = { currentUser: uid ? { getIdToken: async () => `token-${uid}` } : null };
      w.fetch = async (url, options) => {
        calls.requests.push({ method: options.method, url, who: options.headers.Authorization, body: options.body ? JSON.parse(options.body) : null });
        calls.order.push(options.method);
        const status = answers[options.method] || (options.method === "DELETE" ? 204 : 200);
        return new Response(status === 204 ? null : JSON.stringify({ id: ID }), { status });
      };
      w.App = {
        native: {
          can: name => capable && (name === "push" || (name === "live-runs" && phone.start !== null)), push,
          liveRuns: async action => {
            calls.live = (calls.live || []).concat(action);
            if (phone.start instanceof Error) throw phone.start;
            return { ok: true, ...(phone.start ? { token: phone.start, environment: "production" } : {}) };
          },
        }, t: text => text, trackAppEvent() {},
        toast: options => calls.toasts.push(options), authState: { known: true, uid },
        runRegistry: { list: () => [], get: () => null, visible: () => null, isVisible: () => false, isExecuting: () => false },
      };
    },
  });
  document.dispatchEvent(new window.Event("DOMContentLoaded"));
  const { App } = window;
  const row = document.getElementById("runNotifySetting"), input = document.getElementById("runNotifySwitch");
  return {
    window, App, calls, phone, row, input,
    note: () => document.getElementById("runNotifyPermission").textContent,
    record: () => JSON.parse(window.localStorage.getItem(RECORD)),
    async flip(checked) {
      input.checked = checked;
      input.dispatchEvent(new window.Event("change", { bubbles: true }));
      await settle();
    },
    async account(next) {
      App.authState = { known: true, uid: next };
      window.auth.currentUser = next ? { getIdToken: async () => `token-${next}` } : null;
      window.dispatchEvent(new window.CustomEvent("consensio:auth-state", { detail: { known: true, uid: next } }));
      await settle();
    },
    async back() {
      hidden = false;
      document.dispatchEvent(new window.Event("visibilitychange"));
      await settle();
    },
  };
}
const ON = { permission: "granted", storage: { [PREF]: "on" } };
const signedOn = async (options = {}) => { const app = boot({ ...ON, ...options }); await settle(); return app; };
const kept = (more = {}) => ({ [PREF]: "on", [RECORD]: { uid: "u1", id: ID, token: "0a1b", at: Date.now(), ...more } });

describe("notifications in the iPhone app", () => {
  it("asks iOS only after the tap, then gives the server Apple's address", async () => {
    const app = boot();
    await settle();
    expect(app.calls.order).toEqual(["status"]);
    expect([app.row.hidden, app.input.checked]).toEqual([false, false]);
    await app.flip(true);
    expect(app.calls.order).toEqual(["status", "ask", "status", "register", "PUT"]);
    expect(app.calls.requests).toEqual([{ method: "PUT", url: "/api/my/push/devices", who: "Bearer token-u1",
      body: { transport: "apns", token: "0a1b", environment: "production" } }]);
    expect(app.App.push.active()).toBe(true);
    expect(app.input.checked).toBe(true);
    expect(app.record()).toMatchObject({ uid: "u1", id: ID, token: "0a1b" });
  });

  it("offers it in the live line of a run that takes a while", async () => {
    const app = boot();
    await settle();
    expect(app.row.querySelector("small").textContent).toContain("Live Activity");
    expect(app.App.runNotify.offer("r1", 25000)).toBe("ask");
    await app.App.runNotify.ask("offer", "r1");
    expect(app.App.runNotify.offer("r1", 26000)).toBe("set");
  });

  it("is not there without Apple's key on the server, nor in an older app", async () => {
    for (const app of [boot({ served: false }), boot({ capable: false })]) {
      await settle();
      expect(app.row.hidden).toBe(true);
      expect(app.App.runNotify.offer("r1", 25000)).toBeNull();
      expect(app.calls.requests).toEqual([]);
    }
  });

  it("says where to allow it after a no, and follows a change made there", async () => {
    const app = boot({ answer: "denied" });
    await settle();
    await app.flip(true);
    expect(app.calls.order).not.toContain("register");
    expect([app.input.checked, app.input.disabled, app.note()])
      .toEqual([false, true, "Switched off in the iPhone’s Settings under Notifications."]);
    app.phone.permission = "granted";
    await app.back();
    expect([app.input.disabled, app.input.checked]).toEqual([false, false]);
  });

  it("goes back to off when Apple or the server cannot be reached", async () => {
    for (const app of [boot({ reaches: false }), boot({ answers: { PUT: 404 } })]) {
      await settle();
      await app.flip(true);
      expect(app.input.checked).toBe(false);
      expect(app.App.push.active()).toBe(false);
      expect(app.calls.toasts).toHaveLength(1);
      expect(app.record()).toBeNull();
    }
  });

  it("tells the server again only for a new address or after a week", async () => {
    const quiet = await signedOn({ storage: kept(), registered: true });
    expect(quiet.calls.order).toEqual(["status", "register"]);
    expect(quiet.App.push.active()).toBe(true);
    const moved = await signedOn({ storage: kept({ token: "ffff" }), registered: true });
    const old = await signedOn({ storage: kept({ at: Date.now() - 8 * 86400000 }), registered: true });
    for (const app of [moved, old]) expect(app.calls.order).toEqual(["status", "register", "PUT"]);
  });

  it("restores a lost registration on return even with a fresh local record", async () => {
    const app = await signedOn();
    app.phone.registered = false;
    app.phone.token = "00ee";
    await app.back();
    expect(app.phone.registered).toBe(true);
    expect(app.record().token).toBe("00ee");
    expect(app.calls.requests.map(r => r.body.token)).toEqual(["0a1b", "00ee"]);
  });

  it("signs off with the switch, and when iOS no longer allows it", async () => {
    const app = await signedOn();
    app.calls.order.length = 0;
    await app.flip(false);
    expect(app.calls.order.sort()).toEqual(["DELETE", "status", "unregister"]);
    expect(app.calls.requests.at(-1).url).toBe(`/api/my/push/devices/${ID}`);
    expect(app.phone.registered).toBe(false);
    const refused = await signedOn();
    refused.phone.permission = "denied";
    await refused.back();
    expect(refused.phone.registered).toBe(false);
    expect(refused.calls.requests.at(-1).method).toBe("DELETE");
  });

  it("signs the phone off before the account's token goes", async () => {
    const app = await signedOn();
    await app.App.push.leave();
    expect(app.calls.requests.at(-1)).toMatchObject({ method: "DELETE", who: "Bearer token-u1" });
    expect(app.phone.registered).toBe(false);
    expect(app.record()).toBeNull();
    const asked = app.calls.requests.length;
    await app.account("");
    expect(app.calls.requests).toHaveLength(asked);
  });

  it("signs off here even when the server does not answer", async () => {
    const app = await signedOn({ answers: { DELETE: 503 } });
    await app.App.push.leave();
    expect([app.phone.registered, app.record()]).toEqual([false, null]);
  });

  it("belongs to the account that is signed in now", async () => {
    const app = await signedOn();
    app.calls.order.length = 0;
    await app.account("u2");
    expect(app.calls.order).toEqual(["status", "unregister", "register", "PUT"]);
    expect(app.record().uid).toBe("u2");
  });

  it("tells the server where a display can be begun, and only what changed of it", async () => {
    const app = await signedOn({ start: "5afe" });
    expect(app.calls.live).toEqual(["address"]);
    expect(app.calls.requests.at(-1).body).toEqual({ transport: "apns", token: "0a1b", environment: "production", start_token: "5afe" });
    expect(app.App.push.deviceId()).toBe(ID);
    const again = options => signedOn({ storage: kept({ start_token: "5afe" }), registered: true, ...options });
    expect((await again({ start: "5afe" })).calls.requests).toEqual([]);
    // iOS took too long: what it said last still stands.
    expect((await again({ start: new Error("") })).calls.requests).toEqual([]);
    expect((await again({ start: "beef" })).calls.requests.at(-1).body.start_token).toBe("beef");
    // Switched off in iOS.
    expect((await again({ start: "" })).calls.requests.at(-1).body).toEqual({ transport: "apns", token: "0a1b", environment: "production" });
    await app.App.push.leave();
    expect(app.App.push.deviceId()).toBe("");
  });

  it("silences a phone whose switch was forgotten", async () => {
    const app = boot({ permission: "granted", registered: true });
    await settle();
    expect(app.calls.order).toEqual(["status", "unregister"]);
    expect(app.input.checked).toBe(false);
  });
});

describe("the phone’s chat filter", () => {
  filterRecovery(signedOn);

  it("updates even a fresh registration, keeps it on restart and can switch back without another permission prompt", async () => {
    const app = await signedOn({ storage: kept(), registered: true });
    app.window.document.getElementById("runNotifyQuestionsOnly").click();
    await settle();
    expect(app.calls.requests.map(r => r.body)).toEqual([{ transport: "apns", environment: "production", token: "0a1b", questions_only: true }]);
    const again = await signedOn({ storage: { ...app.window.localStorage }, registered: true });
    expect(again.calls.requests).toEqual([]);
    const filter = again.window.document.getElementById("runNotifyQuestionsOnly");
    expect(filter.checked).toBe(true);
    filter.click();
    await settle();
    expect(again.calls.requests.map(r => r.body)).toEqual([{ transport: "apns", environment: "production", token: "0a1b" }]);
    expect(again.calls.order).not.toContain("ask");
  });

  it("does not claim to mute a phone when the server refused the change", async () => {
    const app = await signedOn({ storage: kept(), registered: true, answers: { PUT: 503 } });
    const filter = app.window.document.getElementById("runNotifyQuestionsOnly");
    filter.click();
    await settle();
    expect([filter.checked, app.App.push.active(), app.input.checked]).toEqual([false, true, true]);
    expect(app.calls.toasts).toHaveLength(1);
  });
});
