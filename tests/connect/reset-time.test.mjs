/** When a used-up plan is free again: what the refusal says, and what its windows know. */
import assert from "node:assert/strict";
import test from "node:test";

import { ChatGPTTurn } from "../../connect/providers/chatgpt.mjs";
import { ClaudeTurn } from "../../connect/providers/claude.mjs";
import { computer, newChat, question } from "./helpers.mjs";

const full = (window, resets_at) => ({ window, used: 1, resets_at });
const FIVE = 1_900_000_000, WEEK = 1_900_300_000;

function claudeFailure(options, status, rejected) {
  const turn = new ClaudeTurn(options);
  if (rejected) turn.message({ type: "rate_limit_event", rate_limit_info: {
    status: "rejected", resetsAt: FIVE,
    unifiedWindows: { five_hour: { utilization: 1, resetsAt: FIVE }, seven_day: { utilization: 1, resetsAt: WEEK } },
  } });
  turn.message({ type: "assistant", error: status === 401 ? "authentication_failed" : "rate_limit", api_error_status: status,
    message: { content: [{ type: "text", text: "API Error: " + status }] } });
  turn.message({ type: "result", subtype: "success", is_error: true, api_error_status: status });
}

function codexFailure(options, status, rejected) {
  const turn = new ChatGPTTurn(options);
  if (rejected) turn.notification("account/rateLimits/updated", { rateLimits: {
    primary: { windowDurationMins: 300, usedPercent: 100, resetsAt: FIVE },
    secondary: { windowDurationMins: 10080, usedPercent: 100, resetsAt: WEEK },
  } });
  const error = { codexErrorInfo: rejected ? "usageLimitExceeded" : { responseStreamConnectionFailed: { httpStatusCode: status } } };
  turn.notification("error", { error, willRetry: false });
  turn.notification("turn/completed", { turn: { status: "failed", error } });
}

for (const [provider, model, fail] of [["claude", "opus", claudeFailure], ["chatgpt", "gpt-test", codexFailure]]) {
  test(`${provider}: only a refused plan waits for the last full window, even after an older success`, async (t) => {
    const { app: { providers, runs }, drivers, server } = await computer(t);
    const driver = drivers[provider];
    const open = driver.open.bind(driver);
    const ask = async (status, rejected = false) => {
      driver.open = async (options) => Object.assign(await open(options), {
        ask: async (_text, emit, { begin }) => {
          const end = await begin();
          if (end) return end;
          if (status === 401) driver.signedIn = false;
          return new Promise(finish => fail({ emit, finish }, status, rejected));
        },
      });
      const { frames } = await server.ask("POST", "/agent", question(await newChat(server), "hi", { model_id: `plan:${provider}:${model}` }));
      const { code, resets_at } = frames.at(-1).data;
      return [code, resets_at];
    };
    assert.deepEqual(await ask(429), ["provider_busy", undefined]);
    assert.equal(providers.usedUp(provider), false);
    assert.deepEqual(await ask(401), ["signed_out", undefined]);
    await providers.looking[provider];
    assert.equal(providers.shown()[provider].state, "signed_out");
    driver.signedIn = true;
    await providers.refresh(provider);
    const who = providers.account(provider);
    const earlier = runs.asking(provider, () => ({ who }));
    assert.deepEqual(await ask(429, true), ["limit_reached", new Date(WEEK * 1000).toISOString()]);
    earlier.ended({ k: "done" });
    assert.equal(providers.shown()[provider].state, "limited");
    assert.equal(providers.freeAt[provider], WEEK * 1000);
    assert.equal(drivers[provider === "claude" ? "chatgpt" : "claude"].log.length, 0);
  });
}

for (const [name, windows, resets_at, wanted] of [
  ["a refusal without a time has the one of the full window", [full("five_hour", FIVE)], undefined, FIVE],
  ["with two windows full the later one counts, whichever the refusal names", [full("five_hour", FIVE), full("seven_day", WEEK)], FIVE, WEEK],
  ["where nobody knows, none is said", [], undefined, null],
]) {
  test(name, async (t) => {
    const { server, drivers, app } = await computer(t);
    const open = drivers.claude.open.bind(drivers.claude);
    drivers.claude.open = async (options) => Object.assign(await open(options), {
      ask: async (_text, emit) => {
        if (windows.length) emit({ k: "limits", windows });
        return { k: "failed", code: "limit_reached", session: "s", ...(resets_at ? { resets_at } : {}) };
      },
    });
    const chat = await newChat(server);
    const { frames } = await server.ask("POST", "/agent", question(chat, "hi"));
    const [turn] = (await server.ask("GET", `/bookmarks/${chat}/conversation`)).json.turns;
    const said = wanted ? new Date(wanted * 1000).toISOString() : undefined;
    assert.deepEqual([turn.agent_failure.code, turn.agent_failure.resets_at, frames.at(-1).data.resets_at], ["limit_reached", said, said]);
    assert.equal(app.providers.usedUp("claude"), true);
    if (wanted) assert.equal(app.providers.freeAt.claude, wanted * 1000);
  });
}
