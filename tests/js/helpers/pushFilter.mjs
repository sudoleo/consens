import { expect, it, vi } from "vitest";

const choice = app => app.window.document.getElementById("runNotifyQuestionsOnly");
const kinds = ["done", "failed", "waiting"];

// Both transports use the same device PUT. Losing its reply is different from
// losing the request: the server is already filtering the next delivery.
function server(app, initial = false) {
  let only = initial;
  const fetch = app.window.fetch;
  const writes = [];
  app.window.fetch = async (url, options) => {
    const response = await fetch(url, options);
    if (options.method === "PUT") {
      const next = Boolean(JSON.parse(options.body).questions_only);
      writes.push(next);
      if (writes.length === 2) throw new Error("offline");
      only = next;
      if (writes.length === 1) throw new Error("reply lost");
    }
    return response;
  };
  return { writes, deliver: () => kinds.filter(kind => !only || kind === "waiting") };
}

export function filterRecovery(signedOn, web = false) {
  it("retries a missing device registration after an offline start without a reload", async () => {
    const answers = { PUT: 503 };
    const app = await signedOn({ answers });
    expect(app.App.push.active()).toBe(false);
    expect(app.record()).toBeNull();
    answers.PUT = 200;
    app.window.dispatchEvent(new app.window.Event("online"));
    await vi.waitFor(() => expect(app.App.push.active()).toBe(true));
    expect(app.record().uid).toBe("u1");
    expect(app.calls.requests.map(r => r.method)).toEqual(["PUT", "PUT"]);
  });

  it("leaves an offline device off after the switch was turned off", async () => {
    const answers = { PUT: 503 };
    const app = await signedOn({ answers });
    await app.flip(false);
    answers.PUT = 200;
    app.window.dispatchEvent(new app.window.Event("online"));
    await app.App.push.sync();
    expect(app.calls.requests.map(r => r.method)).toEqual(["PUT"]);
    expect(app.App.push.active()).toBe(false);
    expect(web ? Boolean(app.state.subscription) : app.phone.registered).toBe(false);
  });

  it.each(["online", "visible"])("reconciles an uncertain filter when the tab is %s", async event => {
    const app = await signedOn();
    const remote = server(app);
    choice(app).click();
    await vi.waitFor(() => expect(remote.writes).toEqual([true, false]));
    expect(remote.deliver()).toEqual(["waiting"]);
    if (event === "online") app.window.dispatchEvent(new app.window.Event(event));
    else if (web) { app.hide(true); app.hide(false); }
    else await app.back();
    await vi.waitFor(() => expect(remote.writes).toEqual([true, false, false]));
    expect(remote.deliver()).toEqual(kinds);
  });

  it("clears the failed filter notice when the user retries", async () => {
    const app = await signedOn();
    const remote = server(app);
    const dismiss = vi.fn();
    app.App.toast = vi.fn(() => ({ dismiss }));
    choice(app).click();
    await vi.waitFor(() => expect(remote.writes).toEqual([true, false]));
    expect(app.App.toast).toHaveBeenCalledOnce();
    expect(dismiss).not.toHaveBeenCalled();
    choice(app).click();
    await vi.waitFor(() => expect(remote.writes).toEqual([true, false, true]));
    expect(dismiss).toHaveBeenCalledOnce();
    expect(choice(app).checked).toBe(true);
    expect(remote.deliver()).toEqual(["waiting"]);
  });

  it.each([false, true])("restores the previous deliveries after a lost reply and an offline rollback (initial filter %s)", async initial => {
    const app = await signedOn();
    const filter = choice(app);
    if (initial) {
      filter.click();
      await app.App.push.sync();
    }
    const remote = server(app, initial);
    filter.click();
    await vi.waitFor(() => expect(remote.writes).toEqual([!initial, initial]));
    expect(filter.disabled).toBe(false);
    expect(filter.checked).toBe(initial);
    expect(app.calls.toasts).toHaveLength(1);
    expect(remote.deliver()).toEqual(initial ? kinds : ["waiting"]);
    const storage = { ...app.window.localStorage };
    const { endpoint, id, uid } = app.record();
    expect([uid, Boolean(id)]).toEqual(["u1", true]);

    await app.App.push.sync();
    await app.App.push.sync();
    expect(remote.writes).toEqual([!initial, initial, initial]);
    expect(remote.deliver()).toEqual(initial ? ["waiting"] : kinds);
    if (app.kept) expect(app.kept.get("questionsOnly")).toBe(initial);

    // Reopen from the offline snapshot, with exactly the same address.
    const reopened = await signedOn({ storage, registered: true, subscribed: [endpoint, null] });
    expect(reopened.calls.requests.map(r => [r.who, Boolean(r.body.questions_only)])).toEqual([["Bearer token-u1", initial]]);
    expect(choice(reopened).checked).toBe(initial);
    if (reopened.kept) expect(reopened.kept.get("questionsOnly")).toBe(initial);
  });

  it("does not roll back the next account's device filter on a late failure", async () => {
    const app = await signedOn();
    const fetch = app.window.fetch;
    const sent = Promise.withResolvers(), reply = Promise.withResolvers();
    app.window.fetch = async (url, options) => {
      const response = await fetch(url, options);
      if (options.headers.Authorization === "Bearer token-u1") {
        sent.resolve();
        await reply.promise;
      }
      return response;
    };
    choice(app).click();
    await sent.promise;
    const switched = app.account("u2");
    reply.reject(new Error("reply lost"));
    await switched;
    await app.App.push.sync();
    expect(app.calls.requests.slice(1).map(r => [r.who, r.body.questions_only])).toEqual([
      ["Bearer token-u1", true], ["Bearer token-u2", true],
    ]);
    expect(app.record()).toMatchObject({ uid: "u2", questions_only: true });
    expect(choice(app).checked).toBe(true);
    expect(app.calls.toasts).toEqual([]);
  });
}
