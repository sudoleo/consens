import { describe, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

const CHAT = "a".repeat(32);

function boot() {
  const setup = loadScripts(["static/js/agent-live.js"]);
  setup.window.App.agentLive.SILENCE_MS = 20;
  // Most tests here start silent without headers either (a proxy that holds
  // everything back); the tests of the headers set their own.
  setup.window.App.agentLive.UNANSWERED_MS = 20;
  setup.window.App.agentLive.POLL_MS = 10;
  setup.window.App.agentLive.RUNNING_ELSEWHERE_MS = 10;
  setup.window.App.agentLive.GONE_MS = 30;
  setup.window.App.agentLive.STREAM_QUIET_MS = 200;
  return setup;
}

function reply(body, status = 200) {
  return { ok: status < 400, status, json: async () => structuredClone(body) };
}

function watcher(w, overrides = {}) {
  const delivered = [];
  const seen = w.App.agentLive.sequence();
  const options = {
    chatId: CHAT, requestId: "req-1", headers: { Authorization: "Bearer t" },
    signal: new w.AbortController().signal,
    deliver: (type, data, seq) => { if (seen.accept(seq, type)) delivered.push([type, data, seq]); },
    cursor: () => seen.last, onEngage: vi.fn(), recover: vi.fn(async () => null), ...overrides,
  };
  return { live: w.App.agentLive.watch(options), delivered, options, seen };
}

describe("agent live fallback", () => {
  it("accepts every sequence number once and frames without one always", () => {
    const { window: w, dom } = boot();
    const seen = w.App.agentLive.sequence();
    expect([1, 2, 2, 1, 3].map(seq => seen.accept(seq))).toEqual([true, true, false, false, true]);
    expect(seen.accept(undefined)).toBe(true);
    expect(seen.accept("4")).toBe(true);
    expect(seen.accept("4")).toBe(false);
    expect(seen.last).toBe(4);
    dom.window.close();
  });

  it("polls after a silent start and feeds the frames in order", async () => {
    const { window: w, dom } = boot();
    const pages = [
      { known: true, done: false, last_seq: 2, events: [
        { seq: 1, type: "accepted", data: { chat_id: CHAT, turn_id: "t" } },
        { seq: 2, type: "activity", data: { kind: "reasoning", text: "Thinking about it" } }] },
      { known: true, done: false, last_seq: 3, events: [{ seq: 3, type: "delta", data: { text: "Partial" } }] },
      { known: true, done: false, last_seq: 3, events: [] },
    ];
    w.fetch = vi.fn(async () => reply(pages.length > 1 ? pages.shift() : pages[0]));
    const { live, delivered, options } = watcher(w);
    expect(w.fetch).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(delivered.map(item => item[2])).toEqual([1, 2, 3]));
    const urls = w.fetch.mock.calls.map(call => call[0]);
    expect(urls[0]).toBe(`/agent/chats/${CHAT}/live?request_id=req-1&after=0`);
    expect(urls[1]).toContain("after=2");
    expect(w.fetch.mock.calls[0][1].headers).toEqual({ Authorization: "Bearer t" });
    expect(options.onEngage).toHaveBeenCalledTimes(1);
    expect(live.polling).toBe(true);
    // A late flush of the buffered stream through the same guard adds nothing.
    for (const [type, data, seq] of [...delivered]) options.deliver(type, data, String(seq));
    expect(delivered).toHaveLength(3);
    live.stop();
    const calls = w.fetch.mock.calls.length;
    await new Promise(resolve => setTimeout(resolve, 60));
    expect(w.fetch.mock.calls.length).toBe(calls);
    dom.window.close();
  });

  it("never polls when the stream answers in time, and pauses when bytes resume", async () => {
    const { window: w, dom } = boot();
    w.fetch = vi.fn(async () => reply({ known: true, done: false, last_seq: 0, events: [] }));
    const quick = watcher(w);
    quick.live.bytes();
    await new Promise(resolve => setTimeout(resolve, 60));
    expect(w.fetch).not.toHaveBeenCalled();
    expect(quick.options.onEngage).not.toHaveBeenCalled();
    quick.live.stop();

    const slow = watcher(w);
    await vi.waitFor(() => expect(w.fetch).toHaveBeenCalled());
    await vi.waitFor(() => expect(slow.options.onEngage).toHaveBeenCalled());
    slow.live.bytes(); // the proxy released the stream
    expect(slow.live.polling).toBe(false);
    const calls = w.fetch.mock.calls.length;
    await new Promise(resolve => setTimeout(resolve, 15));
    expect(w.fetch.mock.calls.length).toBe(calls);
    // Renewed silence on a network known to buffer resumes polling.
    await vi.waitFor(() => expect(w.fetch.mock.calls.length).toBeGreaterThan(calls));
    slow.live.stop();
    dom.window.close();
  });

  // Counted from before the POST, the silence made a slow start on the
  // server (its reads before the headers) poll for nothing and count as a
  // buffering network.
  it("counts the silence from the response's headers, not from the request", async () => {
    const { window: w, dom } = boot();
    w.App.agentLive.UNANSWERED_MS = 5000;
    w.fetch = vi.fn(async () => reply({ known: true, done: false, last_seq: 0, events: [] }));
    // A slow start: the headers come after more than the silence, the bytes right after them.
    const slow = watcher(w);
    await new Promise(resolve => setTimeout(resolve, 60));
    expect(w.fetch).not.toHaveBeenCalled();
    slow.live.responded();
    slow.live.bytes();
    await new Promise(resolve => setTimeout(resolve, 60));
    expect(w.fetch).not.toHaveBeenCalled();
    expect(slow.options.onEngage).not.toHaveBeenCalled();
    slow.live.stop();

    // A proxy that lets the headers through and holds the body back.
    const held = watcher(w);
    held.live.responded();
    await vi.waitFor(() => expect(w.fetch).toHaveBeenCalled());
    await vi.waitFor(() => expect(held.options.onEngage).toHaveBeenCalledTimes(1));
    expect(held.live.polling).toBe(true);
    held.live.stop();
    dom.window.close();
  });

  it("polls after the longer wait when even the headers are held back", async () => {
    const { window: w, dom } = boot();
    w.App.agentLive.UNANSWERED_MS = 80;
    const polled = [];
    w.fetch = vi.fn(async () => { polled.push(Date.now()); return reply({ known: true, done: false, last_seq: 0, events: [] }); });
    const started = Date.now();
    const { live, options } = watcher(w);
    await vi.waitFor(() => expect(options.onEngage).toHaveBeenCalledTimes(1));
    // Not after the silence of 20 ms: only after the wait for the headers.
    expect(polled[0] - started).toBeGreaterThanOrEqual(75);
    // Headers that come late change nothing about the polling under way.
    live.responded();
    expect(live.polling).toBe(true);
    live.stop();
    dom.window.close();
  });

  it("finishes with the terminal frame exactly like the stream would", async () => {
    const { window: w, dom } = boot();
    const final = { response: "Answer", turn: { id: "t", consensus: "Answer" }, bookmark_meta: { id: "b" } };
    w.fetch = vi.fn(async () => reply({ known: true, done: true, last_seq: 2, events: [
      { seq: 1, type: "delta", data: { text: "Answer" } }, { seq: 2, type: "final", data: final }] }));
    const { live, delivered, options } = watcher(w);
    await expect(live.finished).resolves.toEqual({ ok: true, status: 200, data: final, streamed: true });
    expect(delivered.map(item => item[0])).toEqual(["delta"]);
    expect(options.recover).not.toHaveBeenCalled();
    dom.window.close();
  });

  it("asks for the saved answer when the run is done without a terminal frame", async () => {
    const { window: w, dom } = boot();
    const saved = { ok: true, status: 200, streamed: false, data: { turn: { id: "t" }, response: "Saved" } };
    w.fetch = vi.fn(async () => reply({ known: true, done: true, last_seq: 1, events: [{ seq: 1, type: "accepted", data: {} }] }));
    const { live, options } = watcher(w, { recover: vi.fn(async () => saved) });
    await expect(live.finished).resolves.toBe(saved);
    expect(options.recover).toHaveBeenCalledTimes(1);
    expect(w.fetch).toHaveBeenCalledTimes(1);
    dom.window.close();
  });

  it("keeps following when the stream breaks while the saved answer is asked for", async () => {
    // Buffering mode found the run done and waits for recover(); reconnect()
    // meanwhile cannot poll (one at a time) and leaves the next one to it.
    const { window: w, dom } = boot();
    const saved = { ok: true, status: 200, streamed: false, data: { turn: { id: "t" }, response: "Saved" } };
    w.fetch = vi.fn(async () => reply({ known: true, done: true, last_seq: 1, events: [{ seq: 1, type: "accepted", data: {} }] }));
    let release;
    const answers = [new Promise(resolve => { release = resolve; }), saved];
    const { live, options } = watcher(w, { recover: vi.fn(() => answers.shift()) });
    await vi.waitFor(() => expect(options.recover).toHaveBeenCalledTimes(1));
    live.reconnect();
    release("running");
    const late = new Promise(resolve => setTimeout(() => resolve("still waiting"), 1000));
    await expect(Promise.race([live.finished, late])).resolves.toBe(saved);
    expect(options.recover).toHaveBeenCalledTimes(2);
    dom.window.close();
  });

  it("gives up on a process without the run and stops on abort", async () => {
    const { window: w, dom } = boot();
    w.fetch = vi.fn(async () => reply({ known: false, done: false, last_seq: 0, events: [] }));
    const unknown = watcher(w);
    await vi.waitFor(() => expect(w.fetch).toHaveBeenCalledTimes(4));
    await new Promise(resolve => setTimeout(resolve, 60));
    expect(w.fetch).toHaveBeenCalledTimes(4);
    expect(unknown.live.polling).toBe(false);
    expect(unknown.options.onEngage).not.toHaveBeenCalled();

    w.fetch = vi.fn(async () => reply({ known: true, done: false, last_seq: 0, events: [] }));
    const controller = new w.AbortController();
    const aborted = watcher(w, { signal: controller.signal });
    await vi.waitFor(() => expect(w.fetch).toHaveBeenCalled());
    controller.abort();
    const calls = w.fetch.mock.calls.length;
    await new Promise(resolve => setTimeout(resolve, 60));
    expect(w.fetch.mock.calls.length).toBe(calls);
    expect(aborted.live.polling).toBe(false);
    dom.window.close();
  });

  it("hands over what was written out of reach as one, and says whose connection is missing", async () => {
    const { window: w, dom } = boot();
    const away = () => reply({ code: "device_offline" }, 503);
    const page = (from, more = {}) => reply({ known: true, done: false, last_seq: from + 1,
      events: [from, from + 1].map(seq => ({ seq, type: "delta", data: { text: String(seq) } })), ...more });
    const answers = [() => { throw new TypeError("Failed to fetch"); }, away, () => page(1, { more: true }), () => page(3), () => page(5)];
    w.fetch = vi.fn(async () => (answers.shift() || (() => reply({ known: true, done: false, last_seq: 6, events: [] })))());
    const said = [], handed = [];
    const { live, delivered } = watcher(w, { recover: async () => "offline",
      onState: ({ offline, unreachable }) => said.push(offline ? unreachable ? "network" : "computer" : "back"),
      catchUp: apply => { const before = delivered.length; apply(); handed.push(delivered.length - before); } });
    live.reconnect();
    await vi.waitFor(() => expect(delivered).toHaveLength(6));
    expect(said).toEqual(["back", "network", "computer", "back"]);
    // The pages of the gap together; what comes after it is live again.
    expect(handed).toEqual([4]);
    live.stop();
    dom.window.close();
  });

  it("keeps following a turn through network errors and ends with its final frame", async () => {
    const { window: w, dom } = boot();
    const final = { response: "Answer", turn: { id: "t", consensus: "Answer" } };
    let calls = 0;
    w.fetch = vi.fn(async () => {
      calls += 1;
      if (calls <= 3) throw new TypeError("Failed to fetch");
      return reply({ known: true, done: true, last_seq: 5, reset: { seq: 3, text: "So far " },
        events: [{ seq: 4, type: "delta", data: { text: "and more" } }, { seq: 5, type: "final", data: final }] });
    });
    const states = [];
    const tokens = ["t1", "t2", "t3", "t4"];
    const { live, delivered, options } = watcher(w, { headers: async () => ({ Authorization: `Bearer ${tokens.shift()}` }),
      onState: state => states.push(state) });
    live.reconnect();
    await expect(live.finished).resolves.toEqual({ ok: true, status: 200, data: final, streamed: true });
    expect(delivered).toEqual([["reset", { text: "So far " }, 3], ["delta", { text: "and more" }, 4]]);
    // Every poll asks for a fresh token; offline polls are no verdict.
    expect(w.fetch.mock.calls.map(call => call[1].headers.Authorization)).toEqual(["Bearer t1", "Bearer t2", "Bearer t3", "Bearer t4"]);
    expect(options.recover).not.toHaveBeenCalled();
    expect(states.some(state => state.reconnecting && state.offline)).toBe(true);
    expect(states.at(-1)).toEqual({ reconnecting: false, offline: false, unreachable: false });
    expect(options.onEngage).not.toHaveBeenCalled();
    dom.window.close();
  });

  it("keeps following when a frame could not be applied", async () => {
    // A frame whose handler threw ended the polling without a next poll,
    // and the turn stood still until the tab was hidden and shown again.
    const { window: w, dom } = boot();
    const final = { response: "Answer", turn: { id: "t", consensus: "Answer" } };
    const pages = [
      { known: true, done: false, last_seq: 1, events: [{ seq: 1, type: "activity", data: { kind: "broken" } }] },
      { known: true, done: true, last_seq: 3, events: [{ seq: 2, type: "delta", data: { text: "Answer" } },
        { seq: 3, type: "final", data: final }] },
    ];
    w.fetch = vi.fn(async () => reply(pages.length > 1 ? pages.shift() : pages[0]));
    const delivered = [];
    const { live } = watcher(w, { deliver: (type, data, seq) => {
      if (data?.kind === "broken") throw new TypeError("Cannot read properties of undefined");
      delivered.push([type, data, seq]);
    } });
    live.reconnect();
    await expect(live.finished).resolves.toEqual({ ok: true, status: 200, data: final, streamed: true });
    expect(delivered).toEqual([["delta", { text: "Answer" }, 2]]);
    expect(String(w.fetch.mock.calls[1][0])).toContain("after=1");
    dom.window.close();
  });

  it("polls at once when the network returns or the tab becomes visible", async () => {
    const { window: w, dom } = boot();
    w.App.agentLive.POLL_MS = 400; // backoff far longer than the test waits
    w.fetch = vi.fn(async () => { throw new TypeError("Failed to fetch"); });
    const { live } = watcher(w);
    live.reconnect();
    await vi.waitFor(() => expect(w.fetch).toHaveBeenCalledTimes(1));
    await new Promise(resolve => setTimeout(resolve, 20));
    w.dispatchEvent(new w.Event("online"));
    await vi.waitFor(() => expect(w.fetch).toHaveBeenCalledTimes(2));
    w.document.dispatchEvent(new w.Event("visibilitychange"));
    await vi.waitFor(() => expect(w.fetch).toHaveBeenCalledTimes(3));
    live.stop();
    await expect(live.finished).resolves.toBe(null);
    dom.window.close();
  });

  // The relay answers 503 for a computer that is away (connect_relay.py), and
  // so does the question for the saved turn. That is no news of the turn.
  it("says once that a computer is away, and once that it is back", async () => {
    const { window: w, dom } = boot();
    const final = { response: "Answer", turn: { id: "t" } };
    let polls = 0;
    w.fetch = vi.fn(async () => {
      polls += 1;
      if (polls <= 4) return reply({ code: "device_offline" }, 503);
      return reply(polls === 5 ? { known: true, done: false, last_seq: 1, events: [] }
        : { known: true, done: true, last_seq: 2, events: [{ seq: 2, type: "final", data: final }] });
    });
    const states = [];
    const { live } = watcher(w, { recover: vi.fn(async () => "offline"), onState: state => states.push(state.offline) });
    live.reconnect();
    await expect(live.finished).resolves.toMatchObject({ data: final });
    expect(states).toEqual([false, true, false, false]);
    dom.window.close();
  });

  it("asks an absent computer less often, but within seconds while someone looks", async () => {
    vi.useFakeTimers();
    try {
      const { window: w, dom } = boot();
      w.setTimeout = setTimeout; w.clearTimeout = clearTimeout; w.Date = Date;
      w.App.agentLive.POLL_MS = 1500;
      const at = [];
      w.fetch = vi.fn(async () => { at.push(Date.now()); return reply({ code: "device_offline" }, 503); });
      const { live } = watcher(w, { recover: async () => "offline" });
      live.reconnect();
      await vi.advanceTimersByTimeAsync(12000);
      const gaps = () => at.slice(1).map((time, index) => time - at[index]);
      expect(gaps()[1]).toBeGreaterThan(gaps()[0]);
      expect(Math.max(...gaps())).toBeLessThanOrEqual(3000);
      Object.defineProperty(w.document, "visibilityState", { value: "hidden", configurable: true });
      at.length = 0;
      await vi.advanceTimersByTimeAsync(40000);
      expect(Math.max(...gaps())).toBe(10000);
      live.stop();
      dom.window.close();
    } finally { vi.useRealTimers(); }
  });

  it("does not wait for a request that hangs from before the network came back", async () => {
    const { window: w, dom } = boot();
    let calls = 0;
    w.fetch = vi.fn((url, { signal }) => {
      calls += 1;
      if (calls === 1) return Promise.reject(new TypeError("Failed to fetch"));
      return new Promise((resolve, reject) => signal.addEventListener("abort", () => reject(new Error("aborted"))));
    });
    const { live } = watcher(w);
    live.reconnect();
    await vi.waitFor(() => expect(w.fetch).toHaveBeenCalledTimes(2));
    w.dispatchEvent(new w.Event("online"));
    await vi.waitFor(() => expect(w.fetch).toHaveBeenCalledTimes(3), { timeout: 500 });
    live.stop();
    dom.window.close();
  });

  it("follows the saved turn when this server does not hold it", async () => {
    const { window: w, dom } = boot();
    w.fetch = vi.fn(async () => reply({ known: false, done: false, last_seq: 0, events: [] }));
    const saved = { ok: true, status: 200, streamed: false, data: { turn: { id: "t" }, response: "Saved" } };
    const answers = ["running", "offline", "running", saved];
    const { live, options } = watcher(w, { recover: vi.fn(async () => answers.shift()) });
    live.reconnect();
    await expect(live.finished).resolves.toBe(saved);
    expect(options.recover).toHaveBeenCalledTimes(4);
    dom.window.close();
  });

  it("ends a followed turn with null when it is gone for good", async () => {
    const { window: w, dom } = boot();
    w.fetch = vi.fn(async () => reply({ known: false, done: false, last_seq: 0, events: [] }));
    const { live, options } = watcher(w);
    const started = Date.now();
    live.reconnect();
    await expect(live.finished).resolves.toBe(null);
    // Not before three answers and the grace time: a turn may still be in preparation.
    expect(options.recover.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(Date.now() - started).toBeGreaterThanOrEqual(30);
    expect(live.reconnecting).toBe(false);
    dom.window.close();
  });

  it("never runs two polls at once and resolves null when its signal aborts", async () => {
    const { window: w, dom } = boot();
    let release;
    w.fetch = vi.fn(() => new Promise(resolve => { release = () => resolve(reply({ known: true, done: false, last_seq: 0, events: [] })); }));
    const controller = new w.AbortController();
    const { live } = watcher(w, { signal: controller.signal });
    live.reconnect();
    await vi.waitFor(() => expect(w.fetch).toHaveBeenCalledTimes(1));
    w.dispatchEvent(new w.Event("online"));
    live.reconnect();
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(w.fetch).toHaveBeenCalledTimes(1);
    release();
    controller.abort();
    await expect(live.finished).resolves.toBe(null);
    dom.window.close();
  });

  it("can still reconnect after the buffering fallback gave up", async () => {
    const { window: w, dom } = boot();
    const final = { response: "Answer", turn: { id: "t" } };
    let known = false;
    w.fetch = vi.fn(async () => reply(known
      ? { known: true, done: true, last_seq: 1, events: [{ seq: 1, type: "final", data: final }] }
      : { known: false, done: false, last_seq: 0, events: [] }));
    const { live } = watcher(w);
    await vi.waitFor(() => expect(w.fetch).toHaveBeenCalledTimes(4));
    await new Promise(resolve => setTimeout(resolve, 40));
    expect(live.polling).toBe(false);
    known = true; // the turn's buffer exists now; then the stream breaks
    live.reconnect();
    await expect(live.finished).resolves.toEqual({ ok: true, status: 200, data: final, streamed: true });
    dom.window.close();
  });

  it("holds polls back while the stream still delivers bytes", async () => {
    const { window: w, dom } = boot();
    w.fetch = vi.fn(async () => reply({ known: true, done: false, last_seq: 0, events: [] }));
    const { live } = watcher(w);
    live.reconnect();
    live.bytes(); // the stream answered right after all
    const ticker = setInterval(() => live.bytes(), 20);
    await new Promise(resolve => setTimeout(resolve, 150));
    const during = w.fetch.mock.calls.length;
    expect(during).toBeLessThanOrEqual(2);
    clearInterval(ticker);
    // Silent longer than STREAM_QUIET_MS: polling resumes.
    await vi.waitFor(() => expect(w.fetch.mock.calls.length).toBeGreaterThan(during), { timeout: 1000 });
    live.stop();
    dom.window.close();
  });

  it("checks a turn running elsewhere less and less often", async () => {
    const { window: w, dom } = boot();
    // Gaps of 50, 100, 200 ms: a busy machine stretches one gap by tens of
    // milliseconds, which at 10/20/40 ms turned the order around.
    w.App.agentLive.RUNNING_ELSEWHERE_MS = 50;
    w.fetch = vi.fn(async () => reply({ known: false, done: false, last_seq: 0, events: [] }));
    const times = [];
    const { live } = watcher(w, { recover: vi.fn(async () => { times.push(Date.now()); return "running"; }) });
    live.reconnect();
    await vi.waitFor(() => expect(times.length).toBeGreaterThanOrEqual(4), { timeout: 2000 });
    const gaps = times.slice(1).map((time, index) => time - times[index]);
    expect(gaps[2]).toBeGreaterThan(gaps[0]);
    live.stop();
    dom.window.close();
  });

  // The follow limit counted
  // from the start of following, so a healthy run followed for 40 minutes
  // ended with the next tab switch ("Connection lost"), its pause card too.
  // The page's clock is faked; the timers stay real and short.
  it("follows a run past 40 minutes while it streams, polls frames or waits for the user", async () => {
    const { window: w, dom } = boot();
    let now = Date.now();
    w.Date.now = () => now;
    const minutes = count => { now += count * 60000; };
    let page = { known: true, done: false, last_seq: 0, events: [] };
    w.fetch = vi.fn(async () => reply(page));
    let paused = false;
    const { live } = watcher(w, { paused: () => paused });
    live.reconnect();
    await vi.waitFor(() => expect(w.fetch).toHaveBeenCalled());
    // 41 minutes of a healthy stream (bytes), then the tab comes back: it polls and follows on.
    minutes(41);
    live.bytes();
    now += 250; // the stream fell silent (STREAM_QUIET_MS here is 200 ms)
    let calls = w.fetch.mock.calls.length;
    w.document.dispatchEvent(new w.Event("visibilitychange"));
    await vi.waitFor(() => expect(w.fetch.mock.calls.length).toBeGreaterThan(calls));
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(live.reconnecting).toBe(true);
    // 41 quiet minutes, then a poll that brings frames: they count, the run goes on.
    minutes(41);
    page = { known: true, done: false, last_seq: 1, events: [{ seq: 1, type: "activity", data: { kind: "status" } }] };
    calls = w.fetch.mock.calls.length;
    await vi.waitFor(() => expect(w.fetch.mock.calls.length).toBeGreaterThan(calls + 1));
    expect(live.reconnecting).toBe(true);
    // A pause waits for the user: no frame for 41 minutes, empty polls, still followed.
    page = { known: true, done: false, last_seq: 1, events: [] };
    paused = true;
    minutes(41);
    calls = w.fetch.mock.calls.length;
    await vi.waitFor(() => expect(w.fetch.mock.calls.length).toBeGreaterThan(calls + 2));
    expect(live.reconnecting).toBe(true);
    // Decided, then nothing at all for 41 minutes: an empty poll ends the follow.
    paused = false;
    minutes(41);
    await expect(live.finished).resolves.toBe(null);
    expect(live.reconnecting).toBe(false);
    dom.window.close();
  });

  // The computer asleep, a night without network: that time is no silence of
  // the run, and a server that says "running" has news of it.
  it.each([["the saved turn says it runs", { known: false }], ["its frames are held, with nothing new", { known: true, done: false, last_seq: 0, events: [] }]])(
    "goes on following after 41 minutes out of reach when %s", async (_, page) => {
      const { window: w, dom } = boot();
      let now = Date.now(), reachable = false;
      w.Date.now = () => now;
      w.fetch = vi.fn(async () => { if (!reachable) throw new Error("offline"); return reply(page); });
      const recover = vi.fn(async () => "running");
      const { live } = watcher(w, { recover });
      live.reconnect();
      await vi.waitFor(() => expect(w.fetch).toHaveBeenCalled());
      now += 41 * 60000;
      reachable = true;
      const calls = w.fetch.mock.calls.length;
      w.dispatchEvent(new w.Event("online"));
      await vi.waitFor(() => expect(w.fetch.mock.calls.length).toBeGreaterThan(calls + 2));
      expect(live.reconnecting).toBe(true);
      live.stop();
      dom.window.close();
    });

  it("goes on following a turn that another server confirms for more than 40 minutes", async () => {
    const { window: w, dom } = boot();
    let now = Date.now();
    w.Date.now = () => now;
    w.fetch = vi.fn(async () => reply({ known: false }));
    const recover = vi.fn(async () => "running");
    const { live } = watcher(w, { recover });
    live.reconnect();
    for (let round = 0; round < 3; round += 1) {
      const asked = recover.mock.calls.length;
      await vi.waitFor(() => expect(recover.mock.calls.length).toBeGreaterThan(asked));
      now += 25 * 60000;
    }
    const asked = recover.mock.calls.length;
    await vi.waitFor(() => expect(recover.mock.calls.length).toBeGreaterThan(asked), { timeout: 2000 });
    expect(live.reconnecting).toBe(true);
    live.stop();
    dom.window.close();
  });

  it("delivers lasting frames from the dropped window before the reset", async () => {
    const { window: w, dom } = boot();
    w.fetch = vi.fn(async () => reply({ known: true, done: false, last_seq: 7,
      reset: { seq: 6, text: "So far", frames: [{ seq: 1, type: "accepted", data: { turn_id: "t" } }, { seq: 4, type: "quota", data: { token_budget: {} } }] },
      events: [{ seq: 7, type: "delta", data: { text: "!" } }] }));
    const { live, delivered } = watcher(w);
    live.reconnect();
    await vi.waitFor(() => expect(delivered.map(item => item[2])).toEqual([1, 4, 6, 7]));
    expect(delivered.map(item => item[0])).toEqual(["accepted", "quota", "reset", "delta"]);
    live.stop();
    dom.window.close();
  });

  it("applies the reset when the lasting frame dropped last carries its number", async () => {
    // agent_live.py keeps the frame it dropped last under its own number,
    // which is the reset's: a quota after a step, so on many long runs. The
    // reset was dropped as already applied, and the answer lost its start.
    const { window: w, dom } = boot();
    w.fetch = vi.fn(async () => reply({ known: true, done: false, last_seq: 7,
      reset: { seq: 6, text: "So far", frames: [{ seq: 6, type: "quota", data: { token_budget: {} } }] },
      events: [{ seq: 7, type: "delta", data: { text: "!" } }] }));
    const { live, delivered, seen } = watcher(w);
    live.reconnect();
    await vi.waitFor(() => expect(delivered.map(item => item[0])).toEqual(["quota", "reset", "delta"]));
    expect(delivered.map(item => item[2])).toEqual([6, 6, 7]);
    // Only a reset counts at the number already reached, and never behind it.
    expect([seen.accept(7, "delta"), seen.accept(7, "reset"), seen.accept(6, "reset")]).toEqual([false, true, false]);
    live.stop();
    dom.window.close();
  });
});
