// App.connectFix: failed checks of one pull request go to the AI of a chat by
// themselves (docs/connect.md, "Fehlgeschlagene Checks von selbst beheben").
// The program on the computer looks and asks, also with this page closed. Here
// are only the switch at the pull request and what came of it.
//
//   read(raw)               what the computer says of it
//   part(view, one, tools)  its lines under the pull request (connect-git.js)
//   news(view, one)         words about one that gave up, or ""
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const t = (text, vars) => App.t(text, vars);
  const MOST = 3;
  // The person's own doing needs no sentence that says it went wrong.
  const WHY = {
    tries: "Off after 3 tries. The checks still fail.",
    same: "Off, because the same checks failed again without a new commit.",
    limit: "Off, because the limit of your plan is reached.",
    retargeted: "Off, because the target branch changed.",
    no_logs: "Automatic fixes stopped because no log was available. A manual try counts towards your plan limit.",
    stopped: "Off, because you stopped the answer.",
    wrote: "Off, because you wrote in the chat yourself.",
    moved: "Off, because you continued this conversation in another chat.",
    away: "Off, because your computer was away for more than 2 hours.",
    interrupted: "Off, because a try was interrupted.",
    account: "Off, because another account is logged in now.",
    access: "Off, because the access of the chat has changed.",
    failed: "Off, because a try didn’t work.",
  };
  const GAVE_UP = new Set(["tries", "same", "no_logs"]);
  const LOGS = {
    truncated: "Log shortened",
    external: "No GitHub Actions job",
    no_link: "No job link",
    expired: "Log expired",
    not_found: "Log not found",
    unavailable: "Couldn’t load log",
    large: "Log too large to load",
    empty: "Log empty",
    limit: "Only 4 logs are fetched",
  };
  const REFUSED = { signed_out: "Log in to your plan on this computer first.", undecided: "Choose one of the answers in this chat first.", too_many: "This is on for too many pull requests already.", not_possible: "This isn’t possible for this chat." };
  const logLabel = code => typeof code === "string" && Object.hasOwn(LOGS, code) ? t(LOGS[code]) : "";
  const refused = new Map();
  const asking = new Set();
  const keyOf = (view, one) => `${view.chat} ${one.folder}#${one.pull?.number}`;

  function read(raw) {
    if (!raw || typeof raw !== "object" || !/^[0-9a-f]{32}$/.test(raw.chat)) return null;
    const logs = Array.isArray(raw.logs) ? raw.logs.slice(0, 10).map(logLabel) : [];
    return { on: raw.on === true, chat: raw.chat, tries: Number.isSafeInteger(raw.tries) ? Math.min(Math.max(raw.tries, 0), MOST) : 0, running: raw.running === true, logs, why: raw.on !== true && Object.hasOwn(WHY, raw.why) ? raw.why : "" };
  }

  const key = (view, one) => [refused.get(keyOf(view, one)), asking.has(keyOf(view, one)), one.fixing];

  function part(view, one, { ask, line, element, given, again, draw, chat }) {
    const { fixing, pull } = one, on = fixing?.on === true, id = keyOf(view, one);
    const button = given(element("button", "git-switch", [element("span", "", [t("Fix failed checks automatically")]), element("span", "place-switch")]));
    button.type = "button";
    button.setAttribute("role", "switch");
    button.setAttribute("aria-checked", String(on));
    if (asking.has(id)) button.setAttribute("aria-disabled", "true");
    button.addEventListener("click", () => set(view, one, !on, { ask, again, draw, id }));
    const other = on && fixing.chat !== chat;
    const said = refused.get(id) || (other ? t("The AI does this in another chat of this project.")
      : on ? [fixing.tries ? t("{count} of 3 tries used.", { count: fixing.tries }) : "", t("This goes on with this page closed, as long as your computer is on.")].filter(Boolean).join(" ")
        : fixing?.why ? t(WHY[fixing.why]) : t("The AI then tries up to 3 times in this chat and pushes. Each try counts towards the limit of your plan."));
    const more = on && !other && App.connect.project(view.chat)?.access !== "all" ? [line(t("What needs your OK still waits for you."), "git-from")] : [];
    return pull?.state === "open" ? [button, line(said, "git-from"), ...more] : [];
  }

  // The words go out as the person's own: what others named is marked as a name in them, or, as with checks, left out.
  const name = text => "`" + text.replace(/[`\s\p{C}]+/gu, " ").trim().slice(0, 80) + "`";
  // An ordinary branch name reads as one without the marks, which the chat shows as they are.
  const branch = text => (/^[\w./-]{1,40}$/.test(text) ? text : name(text));
  const at = one => (one.folder ? t("In {folder}:", { folder: name(one.folder) }) + " " : "");

  async function set(view, one, on, { ask, again, draw, id }) {
    if (asking.has(id)) return;
    const { number } = one.pull;
    asking.add(id);
    refused.delete(id);
    draw();
    const sign_in = App.connect.signIn(view.device);
    try {
      if (on && !await App.aiConsent.ensure({ certain: true })) return;
      let timezone = "";
      try { timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch (_) { /* the computer has its own */ }
      const plan = App.connect.author(view.chat);
      const found = await ask("/checks", { repository: one.folder, on, number, ...(on ? { timezone, sign_in, check: App.planChecker?.wish?.(plan, view.device) || undefined,
        words: at(one) + t("Checks of pull request #{number} failed. Find out why, fix it and push.", { number }) } : {}) });
      one.fixing = read(found.fixing);
    } catch (error) {
      if (error?.name !== "AbortError") refused.set(id, App.connectAccess?.unproven(view.device, error?.code) || t(REFUSED[error?.code] || "Your computer couldn’t do that. Try again."));
    } finally {
      asking.delete(id);
      draw();
      again();
    }
  }

  const news = ({ fixing }) => (GAVE_UP.has(fixing?.why) ? t(WHY[fixing.why]) : "");

  App.connectFix = Object.freeze({ read, part, key, news, at, name, branch, logLabel });
})();
