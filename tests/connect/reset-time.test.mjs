/** When a used-up plan is free again: what the refusal says, and what its windows know. */
import assert from "node:assert/strict";
import test from "node:test";

import { computer, newChat, question } from "./helpers.mjs";

const full = (window, resets_at) => ({ window, used: 1, resets_at });
const FIVE = 1_900_000_000, WEEK = 1_900_300_000;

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
