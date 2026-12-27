import { describe, it, expect, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

const frame = (event, data) => new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
function boot(reader, fetchError) {
  return loadScripts(["static/js/markdown-stream.js"], { before(window) {
    window.TextDecoder = TextDecoder;
    window.fetch = async () => {
      if (fetchError) throw fetchError;
      return { ok: true, status: 200, headers: { get: () => "text/event-stream" },
        body: { getReader: () => reader } };
    };
  } });
}

describe("SSE completion and failure diagnostics", () => {
  it.each([false, true])("only dispatches a large final event after the rest arrives (cut = %s)", async cut => {
    const data = { answer: "a".repeat(70_000) };
    const last = frame("final", data);
    const received = [];
    const reader = { read: vi.fn().mockResolvedValueOnce({ value: frame("accepted", {}) })
      .mockResolvedValueOnce({ value: last.slice(0, 64 * 1024) }) };
    if (cut) reader.read.mockRejectedValueOnce(new Error("disconnected"));
    else reader.read.mockResolvedValueOnce({ value: last.slice(64 * 1024) }).mockResolvedValueOnce({ done: true });
    const { window, dom } = boot(reader);
    try {
      const reading = window.App.readEventStream(await window.fetch(), (name, body) => { received.push([name, body]); });
      if (cut) await expect(reading).rejects.toThrow("disconnected");
      else await reading;
      expect(received).toEqual(cut ? [["accepted", {}]] : [["accepted", {}], ["final", data]]);
    } finally { dom.window.close(); }
  });

  // The answer's headers go to the caller as they come: their Date sets the
  // clock of the workspace's start (agent-chat.js, start-progress.js).
  it("hands the response with its headers to onResponse", async () => {
    const reader = { read: vi.fn().mockResolvedValueOnce({ value: frame("final", { consensus_response: "Done" }) })
      .mockResolvedValue({ done: true }), releaseLock: vi.fn() };
    const { window, dom } = boot(reader);
    const onResponse = vi.fn();
    await window.streamSSERequest("/agent", {}, undefined, {}, { onResponse });
    expect(onResponse).toHaveBeenCalledOnce();
    expect(onResponse.mock.calls[0][0].headers.get("content-type")).toBe("text/event-stream");
    dom.window.close();
  });
  it.each(["\r\n", "\r", "\n"])("recognizes final frames with %j line endings across byte boundaries", async (newline) => {
    const bytes = new TextEncoder().encode(`: keepalive${newline}${newline}event: final${newline}data: {"consensus_response":"Grüße"}${newline}${newline}`);
    let index = 0;
    const reader = { read: vi.fn(async () => {
      if (index === bytes.length) throw new TypeError("connection lost after final");
      return { value: bytes.slice(index, ++index) };
    }) };
    const { window, dom } = boot(reader);
    const result = await window.streamSSERequest("/consensus", {});
    expect(result.data.consensus_response).toBe("Grüße");
    dom.window.close();
  });
  it.each(["final", "error"])("accepts %s without waiting for a later failing read", async (event) => {
    const data = event === "final" ? { consensus_response: "Complete" } : { error: "Provider failed" };
    const reader = { read: vi.fn().mockResolvedValueOnce({ value: frame(event, data) })
      .mockRejectedValue(new TypeError("network lost")),
      cancel: vi.fn().mockRejectedValue(new Error("cleanup failed")), releaseLock: vi.fn() };
    const { window, dom } = boot(reader);
    const result = await window.streamSSERequest("/consensus", {});
    expect(result.data).toEqual(data);
    expect(reader.read).toHaveBeenCalledTimes(1);
    expect(reader.cancel).toHaveBeenCalledOnce();
    expect(reader.releaseLock).toHaveBeenCalledOnce();
    dom.window.close();
  });

  it("keeps reading after consensus.final and keepalives until the persisted final", async () => {
    const chunks = [frame("consensus.final", { text: "Answer" }), new TextEncoder().encode(": keepalive\n\n"),
      frame("final", { consensus_response: "Answer", bookmark_persisted: true })];
    const reader = { read: vi.fn(async () => ({ value: chunks.shift() })) };
    const { window, dom } = boot(reader);
    const receive = vi.fn();
    const result = await window.streamSSERequest("/consensus", {}, undefined, { "consensus.final": { receive } });
    expect(receive).toHaveBeenCalledWith({ text: "Answer" });
    expect(result.data.bookmark_persisted).toBe(true);
    expect(reader.read).toHaveBeenCalledTimes(3);
    dom.window.close();
  });

  it("ignores the 2 KiB padding comment and hands the frame id to the renderer", async () => {
    const chunks = [new TextEncoder().encode(":" + " ".repeat(2045) + "\n\n"),
      new TextEncoder().encode('id: 7\nevent: delta\ndata: {"text":"Hi"}\n\n'),
      new TextEncoder().encode('id: 8\nevent: final\ndata: {"response":"Hi"}\n\n')];
    const reader = { read: vi.fn(async () => ({ value: chunks.shift() })) };
    const { window, dom } = boot(reader);
    const receive = vi.fn(), onProgress = vi.fn(), onResponse = vi.fn();
    const result = await window.streamSSERequest("/agent", {}, undefined, { delta: { receive } }, { onProgress, onResponse });
    expect(receive.mock.calls).toEqual([[{ text: "Hi" }, "7"]]);
    expect(onProgress).toHaveBeenCalledTimes(3); // the padding alone already counts as a live byte
    // The headers come first (agent-live.js counts its silence from them).
    expect(onResponse).toHaveBeenCalledOnce();
    expect(onResponse.mock.invocationCallOrder[0]).toBeLessThan(onProgress.mock.invocationCallOrder[0]);
    expect(result.data).toEqual({ response: "Hi" });
    dom.window.close();
  });

  it.each([
    ["request_failed", null, new TypeError("fetch failed")],
    ["stream_read_failed", { read: async () => { throw new TypeError("read failed"); } }],
    ["stream_incomplete", { read: async () => ({ done: true }) }],
    ["stream_handler_failed", { read: async () => ({ value: frame("consensus.delta", { text: "Answer" }) }) }]
  ])("distinguishes %s and stops renderers", async (kind, reader, fetchError) => {
    const { window, dom } = boot(reader, fetchError);
    const stop = vi.fn();
    await expect(window.streamSSERequest("/consensus", {}, undefined, {
      "consensus.delta": { append() { throw new ReferenceError("render failed"); }, stop }
    })).rejects.toMatchObject({ streamFailureKind: kind });
    expect(stop).toHaveBeenCalledOnce();
    dom.window.close();
  });

  it("preserves deliberate cancellation as AbortError", async () => {
    const { window, dom } = boot(null, new DOMException("cancelled", "AbortError"));
    await expect(window.streamSSERequest("/consensus", {})).rejects.toMatchObject({ name: "AbortError" });
    dom.window.close();
  });
});
