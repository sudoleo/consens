/**
 * The addresses for which a command of Claude Code had to wait for the person.
 * The question comes in the middle of the command, whose program knows nothing
 * of it: it gives up long before the person has to answer (`HOLD_SECONDS`), and
 * the model would take that for a fault of the network. So it is told with the
 * next step.
 */

/** Below that nobody was asked: a grant or Full auto answered at once. */
const ASKED_MS = 1000;

const lasted = (ms) => (ms < 90_000 ? `${Math.max(1, Math.round(ms / 1000))} seconds` : `${Math.round(ms / 60_000)} minutes`);

/** A command chooses this name, so nothing but a name gets into the words. */
const named = (host) => (/^[a-z0-9.:[\]-]{1,253}$/i.test(host) ? `\`${host}\`` : "an address");

const ENDS = {
  open: "They have not answered yet. The question stands in the chat until this answer ends, so tell them now that their yes is needed there.",
  continue: "They have allowed it since. If the command failed, run it again where repeating it does no harm.",
  no: "They did not allow it. Respect that and do not try to reach it another way.",
  none: "Nobody answered before the question was over. If the task cannot do without it, tell the person that their yes is missing.",
};

export class Awaited {
  constructor({ now = Date.now } = {}) {
    this.now = now;
    this.waits = new Set();
  }

  /** Asks through `hold` as asking.mjs does, and remembers how long an address took. */
  through(hold) {
    return async (request, withdrawn) => {
      if (request.host === undefined || request.page) return hold(request, withdrawn);
      const wait = { host: request.host, at: this.now(), end: "open", told: "" };
      this.waits.add(wait);
      let action = "over";
      try {
        const said = await hold(request, withdrawn);
        action = said.action;
        return said;
      } finally {
        wait.ms = this.now() - wait.at;
        wait.end = action === "continue" ? "continue" : ["deny", "steer"].includes(action) ? "no" : "none";
        if (wait.ms < ASKED_MS) this.waits.delete(wait);
      }
    };
  }

  /** `{words, confirm}` for the model, or null. Told while it was open, a wait is told once more with its end. `confirm(false)`: it did not get there. */
  news() {
    const fresh = [...this.waits].filter(({ end, told, at }) => told !== end && (end !== "open" || this.now() - at >= ASKED_MS));
    if (!fresh.length) return null;
    const ends = fresh.map((wait) => [wait, wait.end]);
    const lines = ends.map(([{ host, at, ms = this.now() - at }, end]) => `- ${named(host)} waited ${lasted(ms)} for the person's yes. ${ENDS[end]}`);
    return {
      words: `[consens.io, written by the app: a command wanted to reach an address that needs the person's yes, and stood still meanwhile. A timeout, a refused connection or a proxy error of that command most likely comes from this wait and not from the network or the server. Name this as the reason if you report it.\n${lines.join("\n")}]`,
      confirm: (sent) => {
        if (!sent) return;
        for (const [wait, end] of ends) {
          wait.told = end;
          if (end !== "open") this.waits.delete(wait);
        }
      },
    };
  }
}
