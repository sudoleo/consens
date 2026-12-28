/**
 * An answer that stands still because the person has to decide first: a
 * reviewer stopped the work (along.mjs). The provider program is interrupted
 * and closed, as after a Stop, because only then nothing it began goes on:
 * Codex lets a command run on after an interrupt (measured with 0.179.0). Its
 * session goes on afterwards where it was cut off.
 *
 * Where the program waits for the person anyway, nothing is interrupted. Its
 * own question comes first, and it hears the answer once both are decided.
 *
 * The helpers of the answer (helpers.mjs) stand still the same way and go on
 * with it.
 */
import { randomUUID } from "node:crypto";

import { ownWords } from "./spoken.mjs";

/** As long as consens' own agent waits (agent_delegation.HOLD_TIMEOUT_SECONDS). */
export const PAUSE_SECONDS = 1800;

const GOES_ON = "[consens.io, written by the app: the work was paused for the user and goes on now. Continue where it was cut off. A step that was running then may have run in part or in full, so check before you repeat it.]";
/** What the provider hears when the work goes on, with the person's own words if there are any. */
export const goesOn = (words) => [GOES_ON, words].filter(Boolean).join("\n\n");

/**
 * Gives a run `pause(halt)` and `resume(text)`. `stop(reason)` ends it. `halt`
 * is what the card shows; `running` says of a step that did something whether
 * it still runs. `still(until)` hears of every pause, and `run.rest(until)`
 * makes a helper stand still with the answer it helps, until that goes on or
 * the helper itself is stopped.
 */
export function pausable(run, stop, still = () => {}) {
  run.rest = (until) => {
    if (run.over || run.stopping || run.paused) return;
    const paused = { cut: Boolean(run.session && run.sentAt) && !run.holds.open, until: Promise.race([until.then((said) => said && {}), run.halted.then(() => null)]), drop() {} };
    run.paused = paused;
    paused.until.then(() => { run.paused = null; });
    if (!paused.cut) return;
    run.cut = paused;
    run.session.stop();
  };
  /** Puts `halt` before the person. False when the answer stands or waits for a decision like this one already. */
  run.pause = ({ running, ...halt }) => {
    if (run.over || run.stopping || run.paused || !run.session) return false;
    const cut = !run.holds.open;
    let done;
    let withdraw;
    const paused = { cut, until: new Promise((resolve) => { done = resolve; }), drop: () => withdraw() };
    run.paused = paused;
    if (cut) {
      run.cut = paused;
      run.session.stop();
    }
    still(paused.until);
    run.resume = (text = "") => {
      if (run.paused !== paused) return;
      run.paused = null;
      if (text) run.writer.handle({ k: "note", id: randomUUID(), text: ownWords(text), dictated: text !== ownWords(text) });
      done({ text });
    };
    // Going on must not look like leave for something that happened already.
    const ran = running === undefined ? {} : { ran: !running ? "yes" : cut ? "cut" : "no" };
    run.holds.ask({ halt: { ...halt, ...ran }, seconds: PAUSE_SECONDS }, new Promise((resolve) => { withdraw = resolve; })).then(({ action, text }) => {
      if (["continue", "steer"].includes(action)) {
        run.resume(text);
        return;
      }
      run.paused = null;
      done(null);
      if (action === "deny" || action === "timeout") stop(action === "deny" ? "cancelled" : "hold_timeout");
    });
    return true;
  };
}

/** The result of an answer that may have been cut off for a decision. `close()` ends the provider program, `again(words)` lets the provider go on. */
export async function afterPauses(run, result, { close, again }) {
  let now = result;
  while (run.cut) {
    const { cut } = run;
    run.cut = null;
    // It was finished in the same moment: there is nothing left to decide.
    if (now.k === "done") cut.drop();
    if (now.k === "done" || now.code !== "cancelled" || run.stopping) return now;
    close();
    // What it had said so far was not the answer yet.
    if (run.turn.assistant_response) run.writer.handle({ k: "aside", text: run.turn.assistant_response });
    const said = await cut.until;
    if (!said || run.stopping || run.over) return { k: "failed", code: run.stopping || "interrupted" };
    now = await again(goesOn(said.text));
    if (now.code === "session_lost") now = { ...now, code: "interrupted" };
  }
  return now;
}

/** A question of the provider program. It waits behind a pause, and one that comes meanwhile holds its answer back. */
export async function questioned(run, request, withdrawn) {
  let gone = false;
  withdrawn?.then(() => { gone = true; });
  await run.paused?.until;
  if (gone || run.stopping) return { action: "over" };
  const answer = await run.holds.ask(request, withdrawn);
  if (!run.paused) return answer;
  const said = await run.paused.until;
  if (!said) return { action: "over" };
  return said.text ? { action: "steer", text: said.text } : answer;
}
