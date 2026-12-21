/** A streaming update can project the same state many times per second. */
import { afterEach, expect, it } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

const contexts = [];
afterEach(() => contexts.splice(0).forEach(ctx => ctx.window.close()));

it("keeps the glyphs and focus through sending, steering and stopping", () => {
  let running = false, steering = false;
  const ctx = loadScripts(["static/js/query-send.js"], {
    body: `<button id="sendButton" class="input-action-btn-primary" data-icon="send">
      <svg class="send-arrow"></svg><svg class="send-stop"></svg>
    </button>`,
    before(window) {
      window.App = {
        agentChat: { steering: () => steering && { title: "Send message" } },
        runRegistry: { opening: () => "", visible: () => ({ runId: "r" }), get: () => ({ runId: "r" }), isExecuting: () => running },
      };
    },
  });
  contexts.push(ctx);
  const { window, document } = ctx;
  const button = document.getElementById("sendButton");
  const [send, stop] = button.children;
  button.focus();
  function check(icon, title) {
    window.App.syncSendButtonRunning();
    window.App.syncSendButtonRunning();
    expect(document.activeElement).toBe(button);
    expect(button.firstElementChild).toBe(send);
    expect(button.lastElementChild).toBe(stop);
    expect(button.dataset.icon).toBe(icon);
    expect(button.getAttribute("aria-label")).toBe(title);
    expect(button.classList.contains("is-cancel-action")).toBe(icon === "stop");
  }
  check("send", "Send question");
  running = true;
  check("stop", "Cancel this run");
  steering = true;
  check("send", "Send message");
  steering = false;
  check("stop", "Cancel this run");
  running = false;
  check("send", "Send question");
});
