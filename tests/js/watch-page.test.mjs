import { describe, expect, it, vi } from "vitest";

import { expectWordSelection, pressKey } from "./helpers/composition.mjs";
import { loadScripts } from "./helpers/appWindow.mjs";
import { ENGLISH_QUESTION, GERMAN_SCRIPTS, settleGerman, useGerman } from "./helpers/german.mjs";

/**
 * The Watches on the page Scheduled (watch-dashboard.js,
 * watch-composer.js): one kind of row in four groups (new, today, upcoming,
 * paused); a panel per Watch (its looks, what they found, goal, how often,
 * channels, Open chat, Pause, End); a quiet foot (Notifications, the ended
 * ones, the archive). With no Watch the field that starts one is the page;
 * else "New Watch" opens it in a sheet (watch-sheet.js), as the pill under
 * an answer does.
 */
const SHELL = `
  <nav id="viewSwitch" class="view-switch" data-active="chat">
    <button id="viewSwitchConsensus" class="view-switch-btn is-active"><span>Chat</span></button>
    <button id="viewSwitchWatches" class="view-switch-btn"><span>Scheduled</span></button>
  </nav>
  <div class="container"><div id="bookmarksContainer"></div></div>
  <dialog id="shareModal" class="modal">
    <div class="modal-content share-modal-content">
      <button type="button" class="close close-button" id="closeShareModal" aria-label="Close dialog"></button>
      <h2 id="shareModalTitle"></h2>
      <div id="shareModalBody"></div>
    </div>
  </dialog>
  <main id="watchDashboard" class="watch-page" hidden>
    <div class="watch-page-inner">
      <header class="wd-head">
        <h1 id="watchDashTitle">Scheduled</h1>
        <button type="button" id="watchDashNew" hidden>New Watch</button>
      </header>
      <div id="watchDashBody"></div>
    </div>
  </main>`;

const LATER = new Date(Date.now() + 20 * 3600 * 1000).toISOString();
const EARLIER = new Date(Date.now() - 2 * 3600 * 1000).toISOString();
const DAY = 24 * 3600 * 1000;

function watch(extra = {}) {
  return {
    id: "w1", chat_id: "c".repeat(32), turn_id: "", bookmark_id: "agent_b1", task: "Check whether IRONMAN Hamburg 2027 registration is open.",
    goal: "Registration is open", status: "active", interval: "daily", run_time: "08:00", run_weekday: "", timezone: "",
    next_run_at: LATER, created_at: EARLIER, runs: 3, last_run: { at: EARLIER, outcome: "quiet", summary: "" },
    ended: "", unread: false, email_enabled: true, telegram_enabled: true, image: null, looks: [], looking: false, ...extra,
  };
}

function looks(pattern, summaries = {}) {
  const kinds = { q: "quiet", f: "finding", n: "needs_you", x: "failed" };
  return [...pattern].map((char, index) => ({ at: new Date(Date.now() - (pattern.length - index) * DAY).toISOString(),
    outcome: kinds[char], summary: summaries[index] || "" }));
}

function boot({ watches = [], archive = [], user = true, path = "/app/watches", telegram = null, failList = false,
  german = false, limit = 5, intervals = ["daily", "weekdays", "weekly", "monthly"], media = [], later = undefined,
  once = undefined } = {}) {
  // hold: path -> a promise its answer waits for; fail: paths that answer 503.
  const server = { watches, archive, telegram: telegram || { configured: true, connected: false }, calls: [],
    hold: {}, fail: new Set() };
  const harness = loadScripts(
    [...(german ? GERMAN_SCRIPTS : []), "static/js/user-settings.js", "static/js/app-core.js", "static/js/motion.js", "static/js/modal-dialog.js", "static/js/popover.js",
      "static/js/notices.js", "static/js/watch-state.js", "static/js/answer-copy.js", "static/js/answer-share.js", "static/js/share-dialog.js", "static/js/watch-fields.js",
      "static/js/watch-composer.js", "static/js/watch-sheet.js", "static/js/watch.js", "static/js/agent-watch.js", "static/js/watch-card.js",
      "static/js/plan-schedules.js", "static/js/watch-telegram.js", "static/js/watch-dashboard.js"],
    {
      body: SHELL,
      before(window) {
        if (german) useGerman(window);
        window.history.replaceState(null, "", path);
        window.scrollTo = () => {};
        window.Element.prototype.scrollIntoView = function () {};
        window.App = { later, watch: {}, showPopup: vi.fn(), trackAppEvent: vi.fn(), openAuthModal: vi.fn() };
        window.matchMedia = query => ({ matches: media.some(part => query.includes(part)), addEventListener() {}, removeEventListener() {} });
        window.auth = user ? { currentUser: { uid: "watch-user", email: "max@example.com", getIdToken: async () => "token" } }
          : { currentUser: null };
        window.__consensioAuthState = { known: true, uid: user ? "watch-user" : null };
        window.openBookmark = vi.fn(async () => true);
        window.fetch = vi.fn(async (input, options = {}) => {
          const url = String(input);
          const method = options.method || "GET";
          const body = options.body ? JSON.parse(options.body) : null;
          server.calls.push([method, url, body]);
          if (server.hold[url]) await server.hold[url];
          let data = {};
          let status = 200;
          const action = url.match(/^\/agent\/watches\/(\w+)\/(\w+)$/);
          const one = url.match(/^\/agent\/watches\/(\w+)$/);
          if (url.startsWith("/agent/watches?") || (url === "/agent/watches" && method === "GET")) {
            if (failList) { status = 503; data = { detail: "Watches are unavailable right now. Try again." }; }
            else data = { watches: server.watches, intervals, active_limit: limit, ...(once ? { once } : {}),
              active_count: server.watches.filter(item => item.status === "active" && item.interval !== "once").length };
          } else if (url === "/agent/watches" && method === "POST") {
            const created = watch({ id: "new1", task: body.task, goal: body.goal, interval: body.interval,
              run_time: body.run_time, run_weekday: body.run_weekday, run_date: body.run_date, chat_id: body.chat_id || "n".repeat(32),
              next_run_at: new Date().toISOString(), runs: 0, last_run: null });
            server.watches.unshift(created);
            status = 201;
            data = { watch: created };
          } else if (action) {
            const target = server.watches.find(item => item.id === action[1]);
            if (action[2] === "pause") Object.assign(target, { status: "paused", next_run_at: null });
            if (action[2] === "resume") Object.assign(target, { status: "active", next_run_at: LATER });
            if (action[2] === "run") Object.assign(target, { next_run_at: new Date().toISOString() });
            if (action[2] === "stop") Object.assign(target, { status: "done", ended: "user", next_run_at: null });
            if (action[2] === "seen") Object.assign(target, { unread: false });
            data = { watch: { ...target } };
          } else if (one && method === "PATCH") {
            const target = server.watches.find(item => item.id === one[1]);
            Object.assign(target, body);
            data = { watch: { ...target } };
          } else if (url === "/api/my/watches") {
            data = { watches: server.archive, limits: { plan: "free", active_count: 0, active_limit: 1 }, archived: true };
          } else if (url === "/api/my/telegram") {
            data = { telegram: server.telegram };
          } else if (url === "/api/my/shares") {
            data = { shares: [], site_url: "https://www.consens.io" };
          } else if (method === "POST" && url === "/api/my/telegram/link") {
            data = { url: "https://t.me/consens_bot?start=pair" };
          }
          if (server.fail.has(url)) { status = 503; data = { detail: "Not available right now." }; }
          return { ok: status < 400, status, json: async () => data, headers: { get: () => null } };
        });
      }
    }
  );
  harness.window.App.confirm = vi.fn(async () => true);
  return { ...harness, server };
}

const settle = () => new Promise(resolve => setTimeout(resolve, 0));
const rows = document => [...document.querySelectorAll(".aw-section .aw-row:not(.is-new)")].map(row => row.dataset.watchId);
const fresh = document => [...document.querySelectorAll(".aw-row.is-new")].map(row => row.dataset.watchId);
const rowOf = (document, id) => document.querySelector(`.aw-row[data-watch-id="${id}"]`);
const titles = document => [...document.querySelectorAll(".aw-section-title")].map(node => node.textContent);
const detail = document => document.querySelector("dialog.wd-detail");
const field = document => document.querySelector("#watchDashBody .wc");
const posted = server => server.calls.find(([method, url]) => method === "POST" && url === "/agent/watches")?.[2];

function type(window, input, text) {
  input.value = text;
  input.dispatchEvent(new window.Event("input", { bubbles: true }));
}

describe("Watch times (watch-fields.js)", () => {
  it("writes one schedule, names a foreign time zone as a place and the own one never", () => {
    const { window } = boot({ user: false, path: "/app" });
    const F = window.App.watchFields;
    const own = { own: "Europe/Berlin" };
    expect(F.scheduleLabel({ interval: "weekly", run_weekday: "tuesday", run_time: "09:00", timezone: "Europe/Berlin" }, own))
      .toBe("Weekly on Tuesday at 09:00");
    expect(F.scheduleLabel({ interval: "monthly", run_time: "07:00", timezone: "America/New_York" }, own))
      .toBe("Monthly at 07:00 (New York time)");
  });

  it.each([["Europe/Berlin", "Europe/Vienna", false], ["Asia/Calcutta", "Asia/Kolkata", false], ["Etc/UTC", "UTC", false], ["Etc/GMT-1", "Europe/Berlin", true], ["America/Phoenix", "America/Denver", true]])(
    "goes by the clocks and not by the names: %s seen from %s", (timezone, own, named) => {
      const { window } = boot({ user: false, path: "/app" });
      expect(window.App.watchFields.scheduleLabel({ interval: "daily", run_time: "08:00", timezone }, { own }).includes("(")).toBe(named);
    });
});

describe("The page: what is new first, then what runs", () => {
  it("says that a look lacked the day's allowance, and else only that it did not finish", async () => {
    for (const [reason, words] of [["allowance", "The last look did not finish: the day’s allowance was used up. It tries again on schedule."],
      ["", "The last look did not finish. It tries again on schedule."]]) {
      const { document } = boot({ watches: [watch({ last_run: { at: EARLIER, outcome: "failed", summary: "", reason } })] });
      await vi.waitFor(() => expect(document.querySelector(".aw-line")?.textContent).toBe(words));
    }
  });

  it("puts a Watch that needs you and new findings first, then the running ones by their next look and the paused ones", async () => {
    const { window, document, server } = boot({ watches: [
      watch({ id: "run", task: "Running task one.", next_run_at: new Date(Date.now() + 3 * 3600 * 1000).toISOString() }),
      watch({ id: "later", task: "Running task two." }),
      watch({ id: "found", task: "A task that found something.", unread: true,
        last_run: { at: EARLIER, outcome: "finding", summary: "The registration is open." } }),
      watch({ id: "goal", task: "A task that reached its goal.", unread: true, status: "done", ended: "goal", next_run_at: null,
        last_run: { at: EARLIER, outcome: "done", summary: "It is open now." } }),
      watch({ id: "ask", task: "A task that needs the user.", unread: true,
        last_run: { at: EARLIER, outcome: "needs_you", summary: "I need you to log in to the portal." } }),
      watch({ id: "rest", task: "A paused task.", status: "paused", next_run_at: null }),
      watch({ id: "old", task: "An ended task.", status: "done", ended: "user", next_run_at: null }),
    ] });
    await window.App.watchDashboard.render();
    expect(titles(document)[0]).toBe("What’s new");
    expect(titles(document).at(-1)).toBe("Paused");
    expect(fresh(document)).toEqual(["ask", "found", "goal"]);
    const words = id => rowOf(document, id).textContent;
    expect(words("ask")).toMatch(/^Needs you/);
    expect(words("found")).toMatch(/^Found something/);
    expect(words("goal")).toMatch(/^Goal reached/);
    expect(rowOf(document, "ask").querySelector(".aw-line").textContent).toBe("I need you to log in to the portal.");
    expect([...document.querySelectorAll(".aw-sign")].map(dot => dot.className)).toEqual(["aw-sign is-needs", "aw-sign is-found", "aw-sign is-goal"]);
    // By their next look, the paused ones last; the ended one waits in the foot.
    expect(rows(document)).toEqual(["run", "later", "rest"]);
    const running = rowOf(document, "run");
    expect(running.querySelector(".aw-line").textContent).toBe("Nothing new.");
    expect(running.querySelector(".aw-when").textContent).toContain(window.App.format.time(server.watches[0].next_run_at));
    // Its group says that it is paused; there is nothing else to say.
    expect(rowOf(document, "rest").textContent).toBe("A paused task.");
    // One way in: a button that opens the sheet, no field above the list.
    expect(document.querySelector("#watchDashboard .wc")).toBeNull();
    document.getElementById("watchDashNew").click();
    expect(document.querySelector("dialog.watch-sheet").open).toBe(true);
    window.App.watchSheet.close();
    const ended = document.querySelector('.aw-foot-link[data-key="ended"]');
    expect(ended.textContent).toBe("Ended1");
    expect(ended.getAttribute("aria-expanded")).toBe("false");
    ended.click();
    expect(document.querySelector('.aw-drawer.is-ended .aw-row[data-watch-id="old"] .aw-title').textContent).toBe("An ended task.");
    expect(document.querySelector('.aw-foot-link[data-key="ended"]').getAttribute("aria-expanded")).toBe("true");
  });

  it("ends a chat still asked for when a page is opened by hand, not when it closes", () => {
    const { window, document } = boot({ path: "/app" });
    const stay = vi.fn();
    window.App.runRegistry = { stay, getSelectedConversationIdentity: () => null };
    window.openWatchDashboard({ animate: false });
    expect(document.getElementById("watchDashboard").hidden).toBe(false);
    expect(stay).toHaveBeenCalledTimes(1);
    window.App.watch.leave();
    expect(document.getElementById("watchDashboard").hidden).toBe(true);
    expect(stay).toHaveBeenCalledTimes(1);
  });

  it("keeps an unseen finding and question new after a quiet look", async () => {
    // A quiet run moves last_run on but leaves the Watch unread
    // (agent_watches.turn_ended): its row still says what was not seen.
    const quietAt = new Date(Date.now() - 600 * 1000).toISOString();
    const told = (outcome, summary) => [
      { at: new Date(Date.now() - 2 * DAY).toISOString(), outcome: "quiet", summary: "" },
      { at: EARLIER, outcome, summary },
      { at: quietAt, outcome: "quiet", summary: "" },
    ];
    const { window, document } = boot({ watches: [
      watch({ id: "found", task: "A task that found something.", unread: true,
        last_run: { at: quietAt, outcome: "quiet", summary: "" }, looks: told("finding", "The registration is open.") }),
      watch({ id: "ask", task: "A task that needs the user.", unread: true,
        last_run: { at: quietAt, outcome: "quiet", summary: "" }, looks: told("needs_you", "I need you to log in to the portal.") }),
    ] });
    await window.App.watchDashboard.render();
    expect(fresh(document)).toEqual(["ask", "found"]);
    const found = rowOf(document, "found");
    expect(found.querySelector(".aw-line").textContent).toBe("The registration is open.");
    expect(found.querySelector(".aw-when").textContent).toBe(window.App.format.relative(EARLIER));
    const ask = rowOf(document, "ask");
    expect(ask.querySelector(".aw-sign").classList.contains("is-needs")).toBe(true);
    expect(ask.querySelector(".aw-line").textContent).toBe("I need you to log in to the portal.");
  });

  it.each([false, undefined])("keeps a finding new when opening fails or is superseded (%s)", async shown => {
    const { window, document, server } = boot({ watches: [watch({ unread: true,
      last_run: { at: EARLIER, outcome: "finding", summary: "Open." } })] });
    window.openBookmark.mockResolvedValue(shown);
    await window.App.watchDashboard.render();
    document.querySelector(".aw-row.is-new .aw-open").click();
    await settle();
    expect(window.openBookmark).toHaveBeenCalledWith("agent_b1");
    expect(server.calls).not.toContainEqual(["POST", "/agent/watches/w1/seen", {}]);
    expect(fresh(document)).toEqual(["w1"]);
  });

  it("opens a new one's chat and counts its finding as seen", async () => {
    const { window, document, server } = boot({ watches: [watch({ unread: true,
      last_run: { at: EARLIER, outcome: "finding", summary: "Open." } })] });
    await window.App.watchDashboard.render();
    document.querySelector(".aw-row.is-new .aw-open").click();
    await settle();
    expect(window.openBookmark).toHaveBeenCalledWith("agent_b1");
    expect(server.calls).toContainEqual(["POST", "/agent/watches/w1/seen", {}]);
    // Seen, it joins the running ones.
    expect(rows(document)).toEqual(["w1"]);
  });

  it("draws the looks in the panel as dots with a ring for the next and says them in words", async () => {
    const { window, document } = boot({ watches: [watch({ looks: looks("qqfxqqnqqqqqqqqfqq") }),
      watch({ id: "now", looking: true, looks: looks("qq") })] });
    await window.App.watchDashboard.render();
    expect(document.querySelector("#watchDashBody .aw-dots")).toBeNull();
    rowOf(document, "w1").querySelector(".aw-open").click();
    const box = detail(document).querySelector(".wd-activity");
    const dots = [...box.querySelectorAll(".aw-dot")].map(dot => dot.className.replace("aw-dot ", ""));
    // Oldest first, then the next one.
    expect(dots).toEqual(["is-quiet", "is-quiet", "is-found", "is-missed", "is-quiet", "is-quiet", "is-needs", ...Array(8).fill("is-quiet"),
      "is-found", "is-quiet", "is-quiet", "is-next"]);
    expect(box.querySelector(".aw-dots").getAttribute("aria-hidden")).toBe("true");
    expect(box.querySelector(".visually-hidden").textContent)
      .toBe("Found something 2 times in the last 18 looks. Once it needed you. One look did not finish.");
    window.App.modalDialog.close(detail(document));
    // What looks right now leads today.
    expect(rows(document)[0]).toBe("now");
    expect(rowOf(document, "now").querySelector(".aw-when.is-now").textContent).toBe("Looking now");
    rowOf(document, "now").querySelector(".aw-open").click();
    expect(detail(document).querySelector(".aw-dot.is-next.is-now")).not.toBeNull();
  });

  // A Watch the page started has a chat of its own, whose sidebar entry
  // (agent_watches.create: "agent_watch_…") its first run's answer writes.
  it("says a first look is under way and opens no chat that is not there yet", async () => {
    const { window, document } = boot({ watches: [watch({ bookmark_id: "agent_watch_b1", last_run: null, runs: 0,
      next_run_at: new Date().toISOString() })] });
    await window.App.watchDashboard.render();
    expect(document.querySelector(".aw-line").textContent).toBe("Its first look is under way.");
    document.querySelector(".aw-open").click();
    expect(detail(document).open).toBe(true);
    [...detail(document).querySelectorAll(".wd-detail-actions button")].find(button => button.textContent === "Open chat").click();
    expect(window.openBookmark).not.toHaveBeenCalled();
    expect(document.querySelector("#appToasts .toast.is-shown").textContent).toContain("Its chat appears in a moment");
  });

  it("knows a first look under way after its start moved the next run on", async () => {
    vi.useFakeTimers();
    try {
      // claim() sets next_run_at to tomorrow at the start; last_run comes at the end.
      const tomorrow = new Date(Date.now() + 86400000).toISOString();
      const { window, document, server } = boot({ watches: [watch({ bookmark_id: "agent_watch_b1", last_run: null, runs: 1,
        looking: true, next_run_at: tomorrow })] });
      await window.App.watchDashboard.render();
      document.getElementById("watchDashboard").hidden = false;
      expect(document.querySelector(".aw-line").textContent).toBe("Its first look is under way.");
      // The page's own start (watch.js) draws it once more at once.
      await vi.advanceTimersByTimeAsync(1000);
      const reads = () => server.calls.filter(([method, url]) => method === "GET" && url === "/agent/watches").length;
      const before = reads();
      await vi.advanceTimersByTimeAsync(15000);
      expect(reads()).toBe(before + 1);
      // Its chat is not in the sidebar before the run has ended.
      document.querySelector(".aw-open").click();
      [...detail(document).querySelectorAll(".wd-detail-actions button")].find(button => button.textContent === "Open chat").click();
      expect(window.openBookmark).not.toHaveBeenCalled();
      expect(document.querySelector("#appToasts .toast.is-shown").textContent).toContain("Its chat appears in a moment");
      server.watches[0] = { ...server.watches[0], looking: false, last_run: { at: new Date().toISOString(), outcome: "quiet", summary: "" } };
      await vi.advanceTimersByTimeAsync(60000);
      await vi.waitFor(() => expect(document.querySelector(".aw-line").textContent).toBe("Nothing new."));
      // Its first look is there: no more looks.
      const after = reads();
      await vi.advanceTimersByTimeAsync(300000);
      expect(reads()).toBe(after);
    } finally {
      vi.useRealTimers();
    }
  });

  it("opens a chat's own Watch during its first look: that chat is there already", async () => {
    const tomorrow = new Date(Date.now() + 86400000).toISOString();
    const { window, document } = boot({ watches: [watch({ turn_id: "t1", last_run: null, runs: 1, looking: true, next_run_at: tomorrow })] });
    await window.App.watchDashboard.render();
    document.querySelector(".aw-open").click();
    [...detail(document).querySelectorAll(".wd-detail-actions button")].find(button => button.textContent === "Open chat").click();
    expect(window.openBookmark).toHaveBeenCalledWith("agent_b1");
  });

  // The page read "no turn_id" as "its own chat", but
  // a Watch from the pill's sheet has no turn_id either and its chat all
  // along; a page-made one whose first run did not start (a busy chat's
  // retry, a refusal) opened a sidebar entry that was not there yet.
  it("opens the chat of a Watch from the pill's sheet during its first look", async () => {
    const tomorrow = new Date(Date.now() + 86400000).toISOString();
    const { window, document } = boot({ watches: [watch({ last_run: null, runs: 1, looking: true, next_run_at: tomorrow })] });
    await window.App.watchDashboard.render();
    document.querySelector(".aw-open").click();
    [...detail(document).querySelectorAll(".wd-detail-actions button")].find(button => button.textContent === "Open chat").click();
    expect(window.openBookmark).toHaveBeenCalledWith("agent_b1");
  });

  // A Watch from the pill in a chat an earlier page Watch opened: the chat's
  // entry keeps that Watch's "agent_watch_…" name, and it is in the sidebar.
  it("opens the chat of a Watch started in an earlier page Watch's chat", async () => {
    const tomorrow = new Date(Date.now() + 86400000).toISOString();
    const { window, document } = boot({ watches: [watch({ bookmark_id: "agent_watch_b1", own_chat: false, last_run: null,
      runs: 1, looking: true, next_run_at: tomorrow })] });
    await window.App.watchDashboard.render();
    document.querySelector(".aw-open").click();
    [...detail(document).querySelectorAll(".wd-detail-actions button")].find(button => button.textContent === "Open chat").click();
    expect(window.openBookmark).toHaveBeenCalledWith("agent_watch_b1");
  });

  it("opens no chat of a page-made Watch before a run of it answered", async () => {
    const soon = new Date(Date.now() + 600000).toISOString();
    const { window, document } = boot({ watches: [
      // The chat was busy: its first run comes again in ten minutes.
      watch({ id: "busy", bookmark_id: "agent_watch_busy", last_run: null, runs: 0, next_run_at: soon }),
      // Its first run did not start.
      watch({ id: "refused", bookmark_id: "agent_watch_refused", runs: 1, next_run_at: LATER,
        last_run: { at: EARLIER, outcome: "not_started", summary: "" }, looks: [{ at: EARLIER, outcome: "not_started", summary: "" }] }),
      // Its first run answered, even if it failed: the entry is there.
      watch({ id: "ran", bookmark_id: "agent_watch_ran", runs: 2, last_run: { at: EARLIER, outcome: "not_started", summary: "" },
        looks: [...looks("x"), { at: EARLIER, outcome: "not_started", summary: "" }] }),
    ] });
    await window.App.watchDashboard.render();
    const openChat = id => {
      document.querySelector(`.aw-row[data-watch-id="${id}"] .aw-open`).click();
      [...detail(document).querySelectorAll(".wd-detail-actions button")].find(button => button.textContent === "Open chat").click();
    };
    openChat("busy");
    expect(window.openBookmark).not.toHaveBeenCalled();
    expect(document.querySelector("#appToasts .toast.is-shown").textContent).toBe("Its chat appears once it has looked for the first time.");
    window.App.modalDialog.close(detail(document));
    openChat("refused");
    expect(window.openBookmark).not.toHaveBeenCalled();
    window.App.modalDialog.close(detail(document));
    openChat("ran");
    expect(window.openBookmark).toHaveBeenCalledWith("agent_watch_ran");
  });

  it("looks again until a new Watch's first look is there", async () => {
    vi.useFakeTimers();
    try {
      const { window, document, server } = boot({ watches: [watch({ last_run: null, runs: 0, next_run_at: new Date().toISOString() })] });
      await window.App.watchDashboard.render();
      document.getElementById("watchDashboard").hidden = false;
      const reads = () => server.calls.filter(([method, url]) => method === "GET" && url === "/agent/watches").length;
      const before = reads();
      server.watches[0].last_run = { at: new Date().toISOString(), outcome: "quiet", summary: "" };
      await vi.advanceTimersByTimeAsync(15000);
      expect(reads()).toBe(before + 1);
      await vi.waitFor(() => expect(document.querySelector(".aw-line").textContent).toBe("Nothing new."));
      // Its first look is there: no more looks.
      await vi.advanceTimersByTimeAsync(300000);
      expect(reads()).toBe(before + 1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("says why a Watch that could not run any more has ended", async () => {
    const { window, document } = boot({ watches: [watch({ id: "g", status: "done", ended: "google_data", unread: true,
      last_run: { at: EARLIER, outcome: "google_data", summary: "" } })] });
    await window.App.watchDashboard.render();
    const row = rowOf(document, "g");
    expect(row.querySelector(".aw-line").textContent)
      .toBe("Its chat now holds Google information, so it no longer runs on a schedule.");
    expect(row.textContent).toMatch(/^Ended/);
  });

  it("counts the Agent's Watches in the plan line, not the archived ones", async () => {
    const { window, document } = boot({ watches: [watch(), watch({ id: "w2" })], limit: 2 });
    document.body.insertAdjacentHTML("beforeend", '<span id="watchUsageDisplay">Watches: <strong>…</strong></span>');
    await window.App.watchDashboard.render();
    expect(document.querySelector("#watchUsageDisplay strong").textContent).toBe("2 / 2");
  });

  it("keeps the Consensus Watches from before in the foot, with their pages", async () => {
    const { window, document } = boot({ watches: [watch()], archive: [
      { id: "old1", question: "When does GPT-6 ship?", share_path: "/s/gpt-6", last_run_at: "2026-10-30T08:00:00+00:00" }] });
    await window.App.watchDashboard.render();
    const toggle = document.querySelector('.aw-foot-link[data-key="archive"]');
    expect(toggle.querySelector(".aw-count").textContent).toBe("1");
    toggle.click();
    const link = document.querySelector(".aw-drawer.is-archive .aw-archive-link");
    expect(link.textContent).toBe("When does GPT-6 ship?");
    expect(link.getAttribute("href")).toBe("/s/gpt-6");
    expect(document.querySelector(".aw-archive-when").textContent).toMatch(/^Last checked /);
    // Open stays open across a redraw, and the focus with its toggle.
    await window.App.watchDashboard.render();
    expect(document.querySelector(".aw-drawer.is-archive").hidden).toBe(false);
  });

  it("pairs Telegram from Notifications", async () => {
    const { window, document, server } = boot({ watches: [watch()] });
    await window.App.watchDashboard.render();
    document.querySelector('.aw-foot-link[data-key="notify"]').click();
    const sheet = document.querySelector("dialog.wd-notify");
    expect(sheet.open).toBe(true);
    const notes = [...sheet.querySelectorAll(".aw-channel-note")].map(node => node.textContent);
    expect(notes[0]).toBe("Watches write to max@example.com when they find something, tasks when they have run.");
    expect(notes[1]).toBe("Get what your Watches find as a chat message too.");
    window.open = vi.fn(() => ({ closed: false, location: { href: "" }, close() {} }));
    [...sheet.querySelectorAll(".aw-channel button")].find(button => button.textContent === "Connect Telegram").click();
    await vi.waitFor(() => expect(server.calls.some(([method, url]) => method === "POST" && url === "/api/my/telegram/link")).toBe(true));
  });

  it("returns from Telegram setup to the switch that replaced the setup button", async () => {
    const { window, document } = boot({ watches: [watch()] });
    await window.App.watchDashboard.render();
    rowOf(document, "w1").querySelector(".aw-open").click();
    const panel = detail(document);
    panel.querySelector(".wd-sheet-close").getClientRects = () => [{}];
    const setup = panel.querySelector('[data-focus-key="telegram"]');
    setup.focus();
    setup.click();
    window.App.watchUi.connectTelegram = connected => connected({ configured: true, connected: true });
    const notifications = document.querySelector("dialog.wd-notify");
    [...notifications.querySelectorAll("button")].find(button => button.textContent === "Connect Telegram").click();
    window.App.modalDialog.close(notifications);
    expect(document.activeElement?.dataset.focusKey).toBe("telegram");
    expect(document.activeElement.getAttribute("role")).toBe("switch");
  });

  it("switches all mail off at once and says so in each Watch's panel", async () => {
    const { window, document, server } = boot({ watches: [watch()] });
    await window.App.watchDashboard.render();
    rowOf(document, "w1").querySelector(".aw-open").click();
    const mail = () => detail(document).querySelector('.wd-setting[data-key="email"]');
    expect(mail().querySelector('[role="switch"]').getAttribute("aria-checked")).toBe("true");
    document.querySelector('.aw-foot-link[data-key="notify"]').click();
    const all = document.querySelector('dialog.wd-notify [data-focus-key="all-email"]');
    expect(all.getAttribute("aria-checked")).toBe("true");
    expect(document.getElementById(all.getAttribute("aria-labelledby")).textContent).toBe("Email");
    all.click();
    await settle();
    expect(window.App.userSettings.get("watch_emails")).toBe(false);
    expect(all.isConnected).toBe(true);
    expect(all.getAttribute("aria-checked")).toBe("false");
    expect(document.querySelector("dialog.wd-notify .aw-channel-note").textContent)
      .toBe("Off for all Watches and tasks. What they find is in their chats.");
    expect(mail().querySelector('[role="switch"]')).toBeNull();
    expect(mail().textContent).toContain("Off for all Watches and tasks");
    // The Watch keeps its own choice for when mail is on again.
    expect(server.calls.some(([method]) => method === "PATCH")).toBe(false);
    const notifications = all.closest("dialog");
    window.App.modalDialog.close(notifications);
    // A visible close button would otherwise take focus as the first remaining control.
    detail(document).querySelector(".wd-sheet-close").getClientRects = () => [{}];
    const change = mail().querySelector("button");
    change.focus();
    change.click();
    notifications.querySelector('[data-focus-key="all-email"]').click();
    await settle();
    expect(window.App.userSettings.get("watch_emails")).toBeUndefined();
    const restored = mail().querySelector('[role="switch"]');
    expect(restored.getAttribute("aria-checked")).toBe("true");
    window.App.modalDialog.close(notifications);
    expect(document.activeElement?.dataset.focusKey).toBe("email");
  });

  // The button back on "Connect Telegram" alone looked as if nothing had
  // happened.
  it("says why a Telegram pairing ended without a connection", async () => {
    const { window, document } = boot({ watches: [watch()] });
    await window.App.watchDashboard.render();
    document.querySelector('.aw-foot-link[data-key="notify"]').click();
    const sheet = document.querySelector("dialog.wd-notify");
    window.open = vi.fn(() => null);
    const fetch = window.fetch;
    window.fetch = vi.fn(async (input, options = {}) => (String(input) === "/api/my/telegram/link"
      ? { ok: false, status: 503, json: async () => ({ error: "Telegram is not available right now." }), headers: { get: () => null } }
      : fetch(input, options)));
    [...sheet.querySelectorAll(".aw-channel button")].find(button => button.textContent === "Connect Telegram").click();
    await vi.waitFor(() => expect([...sheet.querySelectorAll(".aw-channel-note")].map(node => node.textContent))
      .toContain("Telegram is not available right now."));
    expect([...sheet.querySelectorAll(".aw-channel button")].some(button => button.textContent === "Connect Telegram")).toBe(true);
  });

  it("asks Telegram again only after the wait a throttle names", async () => {
    vi.useFakeTimers();
    try {
      const { window, document, server } = boot({ watches: [watch()] });
      await window.App.watchDashboard.render();
      document.querySelector('.aw-foot-link[data-key="notify"]').click();
      const sheet = document.querySelector("dialog.wd-notify");
      window.open = vi.fn(() => ({ closed: false, location: { href: "" }, close() {} }));
      const fetch = window.fetch;
      let throttled = false;
      window.fetch = vi.fn(async (input, options = {}) => {
        if (String(input) === "/api/my/telegram" && throttled) {
          server.calls.push(["GET", "/api/my/telegram", null]);
          throttled = false;
          return { ok: false, status: 429, json: async () => ({ error: "Too many requests.", code: "rate_limited", retry_after: 30 }),
            headers: { get: () => null } };
        }
        return fetch(input, options);
      });
      const reads = () => server.calls.filter(([method, url]) => method === "GET" && url === "/api/my/telegram").length;
      [...sheet.querySelectorAll(".aw-channel button")].find(button => button.textContent === "Connect Telegram").click();
      // The page reads its channels once on its own; the pairing's first ask is throttled.
      await vi.advanceTimersByTimeAsync(1000);
      throttled = true;
      await vi.advanceTimersByTimeAsync(3000);
      expect(throttled).toBe(false);
      const first = reads();
      // Coming back to the page waits as well.
      window.dispatchEvent(new window.Event("focus"));
      await vi.advanceTimersByTimeAsync(25000);
      expect(reads()).toBe(first);
      await vi.advanceTimersByTimeAsync(6000);
      expect(reads()).toBe(first + 1);
      window.App.watchUi.cancelTelegramPairing();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the reason and offers another try when the list cannot load", async () => {
    const { window, document } = boot({ failList: true });
    await window.App.watchDashboard.render();
    expect(document.querySelector(".aw-alert p").textContent).toBe("Watches are unavailable right now. Try again.");
    expect(document.querySelector(".aw-alert button").textContent).toBe("Try again");
    expect(document.getElementById("watchDashNew").hidden).toBe(true);
  });

  it("leaves the task as written on a German page, its own words German", async () => {
    const { window, document } = boot({ german: true, watches: [watch({ task: ENGLISH_QUESTION })] });
    await window.App.watchDashboard.render();
    await settleGerman(window);
    expect(document.querySelector(".aw-title").textContent).toBe(ENGLISH_QUESTION);
    expect(document.querySelector(".aw-line").textContent).toBe("Nichts Neues.");
    expect(["Heute", "Demnächst"]).toContain(titles(document)[0]);
  });
});

describe("One Watch's panel (instead of the … menu)", () => {
  it("sends one pause across a redraw and leaves the next Watch’s editor in place", async () => {
    const { window, document, server } = boot({ watches: [watch(), watch({ id: "w2", task: "Weather tomorrow" })] });
    const pause = "/agent/watches/w1/pause";
    const release = held(server, pause);
    await window.App.watchDashboard.render();
    document.querySelector('.aw-row[data-watch-id="w1"] .aw-open').click();
    const panel = detail(document);
    const button = () => panel.querySelector('[data-focus-key="pause"]');
    button().click();
    button().click();
    await window.App.watchDashboard.render();
    expect(button().disabled).toBe(true);
    window.App.modalDialog.close(panel);
    document.querySelector('.aw-row[data-watch-id="w2"] .aw-open').click();
    expect(button().disabled).toBe(false);
    panel.querySelector('[data-focus-key="task"]').click();
    const input = panel.querySelector("#wdTaskInput");
    input.focus();
    input.setSelectionRange(1, 1);
    await release();
    expect(server.calls.filter(([, path]) => path === pause)).toHaveLength(1);
    expect(document.querySelector('.aw-row[data-watch-id="w1"].is-paused')).toBeTruthy();
    expect(document.activeElement).toBe(input);
    expect(input.selectionStart).toBe(1);
  });

  it("shows its looks and what they found, pauses, picks the channels and ends it", async () => {
    const { window, document, server } = boot({ telegram: { configured: true, connected: true, telegram_username: "maxl" },
      watches: [watch({ looks: looks("qfqx", { 1: "Two new listings, both over budget." }) })] });
    await window.App.watchDashboard.render();
    document.querySelector('.aw-row[data-watch-id="w1"] .aw-open').click();
    const panel = detail(document);
    expect(panel.open).toBe(true);
    expect(panel.querySelector(".wd-sheet-title").textContent).toBe("Check whether IRONMAN Hamburg 2027 registration is open.");
    expect(panel.querySelector(".wd-detail-status").textContent).toMatch(/^Running · next look (today|tomorrow), /);
    expect(panel.querySelector(".wd-activity-title").textContent).toBe("Last 4 looks");
    expect(panel.querySelector(".wd-activity-count").textContent).toBe("1 finding");
    expect([...panel.querySelectorAll(".wd-find-text")].map(node => node.textContent))
      .toEqual(["A look did not finish. It tried again on schedule.", "Two new listings, both over budget."]);
    expect([...panel.querySelectorAll(".wd-setting-label")].map(node => node.textContent))
      .toEqual(["Task", "Done when", "Schedule", "Email", "Telegram"]);
    expect([...panel.querySelectorAll(".wd-detail-actions button")].map(node => node.textContent)).toEqual(["Open chat", "Run now", "Pause", "End Watch"]);
    const pause = () => [...panel.querySelectorAll(".wd-detail-more button")].find(button => /^(Pause|Resume)$/.test(button.textContent));
    pause().click();
    await vi.waitFor(() => expect(server.calls).toContainEqual(["POST", "/agent/watches/w1/pause", {}]));
    await vi.waitFor(() => expect(pause().textContent).toBe("Resume"));
    expect(document.querySelector('.aw-row[data-watch-id="w1"]').classList.contains("is-paused")).toBe(true);
    const telegram = panel.querySelector('.wd-setting[data-key="telegram"] .wd-switch');
    expect(telegram.getAttribute("aria-checked")).toBe("true");
    telegram.click();
    await vi.waitFor(() => expect(server.calls).toContainEqual(["PATCH", "/agent/watches/w1", { telegram_enabled: false }]));
    await vi.waitFor(() => expect(panel.querySelector('.wd-setting[data-key="telegram"] .wd-switch').getAttribute("aria-checked")).toBe("false"));
    // The switch keeps the focus across the redraw.
    expect(window.document.activeElement).toBe(panel.querySelector('.wd-setting[data-key="telegram"] .wd-switch'));
    [...panel.querySelectorAll(".wd-detail-more button")].find(button => button.textContent === "End Watch").click();
    await vi.waitFor(() => expect(server.calls).toContainEqual(["POST", "/agent/watches/w1/stop", {}]));
    expect(window.App.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: "End this Watch?", danger: true }));
    // Ended, it keeps only Open chat and leaves the list for the foot.
    await vi.waitFor(() => expect(panel.querySelector(".wd-settings")).toBeNull());
    expect(rows(document)).toEqual([]);
  });

  it("runs at once on request and says so until it is over", async () => {
    const { window, document, server } = boot({ watches: [watch()] });
    await window.App.watchDashboard.render();
    document.querySelector(".aw-open").click();
    const panel = detail(document);
    const run = () => panel.querySelector('[data-focus-key="run"]');
    run().click();
    await vi.waitFor(() => expect(server.calls).toContainEqual(["POST", "/agent/watches/w1/run", {}]));
    await vi.waitFor(() => expect(panel.querySelector(".wd-detail-status").textContent).toBe("Running · looking now"));
    expect(run().disabled).toBe(true);
  });

  it("keeps the task open during word selection and saves on the next Enter", async () => {
    const { window, document, server } = boot({ watches: [watch()] });
    await window.App.watchDashboard.render();
    document.querySelector(".aw-open").click();
    const panel = detail(document);
    panel.querySelector('.wd-setting[data-key="task"] .wd-pill').click();
    const input = panel.querySelector("#wdTaskInput");
    type(window, input, "登録を確認");
    expectWordSelection(input);
    expect(server.calls.some(([method]) => method === "PATCH")).toBe(false);
    expect(pressKey(input, "Enter")).toBe(true);
    await vi.waitFor(() => expect(server.calls).toContainEqual(["PATCH", "/agent/watches/w1", { task: "登録を確認" }]));
  });

  it("changes its task in place", async () => {
    const { window, document, server } = boot({ watches: [watch()] });
    await window.App.watchDashboard.render();
    document.querySelector(".aw-open").click();
    const panel = detail(document);
    panel.querySelector('.wd-setting[data-key="task"] .wd-pill').click();
    const input = panel.querySelector("#wdTaskInput");
    expect(input.value).toBe("Check whether IRONMAN Hamburg 2027 registration is open.");
    type(window, input, " Check the page\n of 2028. ");
    panel.querySelector(".wd-edit").dispatchEvent(new window.Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect(server.calls).toContainEqual(["PATCH", "/agent/watches/w1", { task: "Check the page of 2028." }]));
    await vi.waitFor(() => expect(panel.querySelector(".wd-sheet-title").textContent).toBe("Check the page of 2028."));
    expect(panel.querySelector("#wdTaskInput")).toBeNull();
  });

  it("changes its goal and how often it runs in place", async () => {
    const { window, document, server } = boot({ watches: [watch({ goal: "" })], intervals: ["every_6_hours", "daily", "weekdays", "weekly", "monthly"] });
    await window.App.watchDashboard.render();
    document.querySelector(".aw-open").click();
    const panel = detail(document);
    expect(panel.querySelector('.wd-setting[data-key="goal"] .wd-setting-value').textContent).toBe("you end it");
    panel.querySelector('.wd-setting[data-key="goal"] .wd-pill').click();
    const input = panel.querySelector("#wdGoalInput");
    input.value = "  It is open ";
    panel.querySelector(".wd-edit").dispatchEvent(new window.Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect(server.calls).toContainEqual(["PATCH", "/agent/watches/w1", { goal: "It is open" }]));
    await vi.waitFor(() => expect(panel.querySelector('.wd-setting[data-key="goal"] .wd-setting-value').textContent).toBe("It is open"));
    panel.querySelector('.wd-setting[data-key="schedule"] .wd-pill').click();
    // A Watch that repeats never becomes a one-time task.
    const segments = [...panel.querySelectorAll(".wc-segment:not([hidden])")];
    expect(segments.map(segment => segment.dataset.interval)).toEqual(["every_6_hours", "daily", "weekdays", "weekly", "monthly"]);
    panel.querySelector('.wc-segment[data-interval="weekly"]').click();
    panel.querySelector('.wc-day[data-weekday="friday"]').click();
    const time = panel.querySelector(".wc-time");
    time.value = "09:30";
    time.dispatchEvent(new window.Event("change"));
    [...panel.querySelectorAll('.wd-setting[data-key="schedule"] button')].find(button => button.textContent === "Save").click();
    await vi.waitFor(() => expect(server.calls.some(([method, url, body]) => method === "PATCH" && url === "/agent/watches/w1"
      && body.interval === "weekly")).toBe(true));
    const [, , body] = server.calls.filter(([method]) => method === "PATCH").at(-1);
    expect(body).toMatchObject({ interval: "weekly", run_time: "09:30", run_weekday: "friday" });
    await vi.waitFor(() => expect(panel.querySelector('.wd-setting[data-key="schedule"] .wd-setting-value').textContent)
      .toBe("Weekly on Friday at 09:30"));
  });

  it("keeps what is typed in its editors when the page draws again, and gives focus back to its row (review 2026-11-04)", async () => {
    const { window, document } = boot({ watches: [watch({ goal: "" })] });
    await window.App.watchDashboard.render();
    document.querySelector(".aw-open").click();
    const panel = detail(document);
    panel.querySelector('.wd-setting[data-key="goal"] .wd-pill').click();
    type(window, panel.querySelector("#wdGoalInput"), "It is open");
    // Back on the tab: the page reads again and draws.
    document.dispatchEvent(new window.Event("visibilitychange"));
    await window.App.watchDashboard.render();
    expect(panel.querySelector("#wdGoalInput").value).toBe("It is open");
    // A switch draws the rows again; closing the panel still lands on the Watch's row.
    panel.querySelector('.wd-setting[data-key="email"] .wd-switch').click();
    await vi.waitFor(() => expect(panel.querySelector('.wd-setting[data-key="email"] .wd-switch').getAttribute("aria-checked")).toBe("false"));
    expect(panel.querySelector("#wdGoalInput").value).toBe("It is open");
    window.App.modalDialog.close(panel);
    expect(document.activeElement).toBe(document.querySelector('.aw-row[data-watch-id="w1"] .aw-open'));
  });

  it("sends one change per switch at a time and edits a weekly Watch on the day it runs", async () => {
    const monday = new Date();
    monday.setDate(monday.getDate() + ((8 - monday.getDay()) % 7 || 7));
    monday.setHours(9, 0, 0, 0);
    const { window, document, server } = boot({ watches: [watch({ interval: "weekly", run_weekday: "", run_time: "09:00",
      next_run_at: monday.toISOString(), timezone: Intl.DateTimeFormat().resolvedOptions().timeZone })] });
    await window.App.watchDashboard.render();
    document.querySelector(".aw-open").click();
    const panel = detail(document);
    const email = panel.querySelector('.wd-setting[data-key="email"] .wd-switch');
    email.click();
    email.click();
    await vi.waitFor(() => expect(server.calls.filter(([method]) => method === "PATCH")).toHaveLength(1));
    panel.querySelector('.wd-setting[data-key="schedule"] .wd-pill').click();
    expect(panel.querySelector('.wc-day[aria-checked="true"]').dataset.weekday).toBe("monday");
  });

  it("keeps a Watch's own time zone when its schedule is saved from elsewhere (review 2026-11-04)", async () => {
    const { window, document, server } = boot({ watches: [watch({ timezone: "Asia/Tokyo" }),
      watch({ id: "w2", timezone: "" })] });
    await window.App.watchDashboard.render();
    const save = async id => {
      document.querySelector(`.aw-row[data-watch-id="${id}"] .aw-open`).click();
      const panel = detail(document);
      panel.querySelector('.wd-setting[data-key="schedule"] .wd-pill').click();
      if (id === "w1") expect(panel.querySelector(".wc-picker-zone").textContent).toBe("Fixed time zone · Asia/Tokyo");
      [...panel.querySelectorAll('.wd-setting[data-key="schedule"] button')].find(button => button.textContent === "Save").click();
      await vi.waitFor(() => expect(server.calls.some(([method, url]) => method === "PATCH" && url === `/agent/watches/${id}`)).toBe(true));
      window.App.modalDialog.close(panel);
      return server.calls.filter(([method, url]) => method === "PATCH" && url === `/agent/watches/${id}`).at(-1)[2];
    };
    expect(await save("w1")).toMatchObject({ interval: "daily", run_time: "08:00", timezone: "Asia/Tokyo" });
    // One without a zone of its own takes the reader's.
    expect((await save("w2")).timezone).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
  });

  it("gives the focus to the Ended drawer, not the page, once an ended Watch's panel closes (review 2026-11-04)", async () => {
    const { window, document, server } = boot({ watches: [watch(), watch({ id: "w2", task: "Another running task." })] });
    await window.App.watchDashboard.render();
    document.querySelector('.aw-row[data-watch-id="w1"] .aw-open').click();
    const panel = detail(document);
    [...panel.querySelectorAll(".wd-detail-more button")].find(button => button.textContent === "End Watch").click();
    await vi.waitFor(() => expect(server.calls).toContainEqual(["POST", "/agent/watches/w1/stop", {}]));
    await vi.waitFor(() => expect(panel.querySelector(".wd-settings")).toBeNull());
    window.App.modalDialog.close(panel);
    expect(document.activeElement).toBe(document.querySelector('.aw-foot-link[data-key="ended"]'));
    // A Watch gone with its chat while its panel is open: the page's field
    // (no Watch runs any more), never the page itself.
    document.querySelector('.aw-row[data-watch-id="w2"] .aw-open').click();
    server.watches.splice(server.watches.findIndex(item => item.id === "w2"), 1);
    await window.App.watchDashboard.render();
    expect(detail(document).open).toBe(false);
    expect(document.activeElement).toBe(document.querySelector("#watchDashBody .wc-task"));
  });

  it("calls the one look of a Watch from before the looks its last, not its first (review 2026-11-04)", async () => {
    const { window, document } = boot({ watches: [
      watch({ id: "old", runs: 9, looks: [], last_run: { at: EARLIER, outcome: "quiet", summary: "" } }),
      watch({ id: "new", runs: 1, looks: looks("q") }),
      watch({ id: "dup", runs: 4, looks: [], last_run: { at: EARLIER, outcome: "already_ran", summary: "" } }),
    ] });
    await window.App.watchDashboard.render();
    const opened = id => {
      if (detail(document)?.open) window.App.modalDialog.close(detail(document));
      rowOf(document, id).querySelector(".aw-open").click();
      return detail(document);
    };
    expect(opened("old").querySelector(".wd-activity-title").textContent).toBe("Its last look");
    expect(detail(document).querySelector(".wd-activity .visually-hidden").textContent).toBe("Its last look found nothing new.");
    expect(opened("new").querySelector(".wd-activity-title").textContent).toBe("Its first look");
    expect(detail(document).querySelector(".wd-activity .visually-hidden").textContent).toBe("Its first look found nothing new.");
    // A run that had run already is no look, and never a ring that did not finish.
    expect(opened("dup").querySelector(".wd-activity .aw-dot")).toBeNull();
    expect(detail(document).querySelector(".wd-finds")).toBeNull();
    // Its state above says when it looks next; nothing repeats it.
    expect(detail(document).querySelector(".wd-activity")).toBeNull();
    expect(detail(document).querySelector(".wd-detail-status").textContent).toMatch(/^Running · next look /);
  });

  it("opens from the pill's Watching for the chat's Watch", async () => {
    const { window, document } = boot({ watches: [watch()] });
    await window.App.watchDashboard.render();
    window.App.watchDashboard.focusWatch("w1");
    expect(detail(document).open).toBe(true);
  });

  // A pill still saying "Watching" for a Watch ended
  // elsewhere found no row (it sits in the closed "Ended" drawer), and the
  // wish stayed: opening the drawer later opened its panel by itself.
  it("shows a Watch the pill names that ended elsewhere under Ended, once", async () => {
    const { window, document } = boot({ watches: [watch({ id: "run" }),
      watch({ id: "w1", task: "Watch the ferry timetable for changes.", status: "done", ended: "user", next_run_at: null })] });
    await window.App.watchDashboard.render();
    window.App.watchDashboard.focusWatch("w1");
    const toggle = () => document.querySelector('.aw-foot-link[data-key="ended"]');
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    expect(detail(document).open).toBe(true);
    expect(detail(document).querySelector(".wd-sheet-title").textContent).toBe("Watch the ferry timetable for changes.");
    window.App.modalDialog.close(detail(document));
    toggle().click();
    toggle().click();
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    expect(detail(document).open).toBe(false);
  });

  it("forgets a Watch the pill names that is no longer there", async () => {
    const { window, document } = boot({ watches: [watch({ id: "run" })] });
    await window.App.watchDashboard.render();
    window.App.watchDashboard.focusWatch("gone");
    expect(document.querySelector("dialog.wd-detail[open]")).toBeNull();
    // The same id drawn later (another tab's start) opens nothing by itself.
    window.dispatchEvent(new window.CustomEvent("consensio:agent-watches-changed", { detail: { watch: watch({ id: "gone" }) } }));
    expect(rows(document)).toContain("gone");
    expect(document.querySelector("dialog.wd-detail[open]")).toBeNull();
  });
});

describe("The field that starts a Watch (watch-composer.js)", () => {
  it("is the page while there is no Watch: one field, four starters and a separate webhook setup", async () => {
    const { window, document } = boot();
    await window.App.watchDashboard.render();
    expect(document.getElementById("watchDashboard").classList.contains("is-empty")).toBe(true);
    expect(document.querySelector(".aw-hero-title").textContent).toBe("What should the Agent keep an eye on?");
    expect(document.querySelectorAll(".wc")).toHaveLength(1);
    expect(document.querySelector(".aw-hero .wc.is-hero")).not.toBeNull();
    expect(document.querySelectorAll("#watchDashboard .wd-button")).toHaveLength(0);
    expect([...document.querySelectorAll(".aw-foot-link")].map(link => link.dataset.key)).toEqual(["webhook"]);
    expect(document.getElementById("watchDashNew").hidden).toBe(true);
    const starters = [...document.querySelectorAll(".aw-starter")];
    expect(starters.map(button => button.textContent)).toEqual(["A price drops", "Registration opens", "A new release", "News on a topic"]);
    starters[3].click();
    expect(document.querySelector(".wc-task").value).toBe("Every week, tell me what changed around ");
    expect(document.querySelector(".wc-when").textContent).toMatch(/^Weekly on \w+day at 08:00$/);
    expect(document.activeElement).toBe(document.querySelector(".wc-task"));
  });

  it("keeps the webhook filter and exact delivery id in the panel without schedule edits", async () => {
    const event_id = "9007199254740995";
    const item = watch({ interval: "event", event_type: "release.ready", next_run_at: null,
      looks: [{ at: EARLIER, summary: "Released", outcome: "finding", event_id }] });
    const { window, document } = boot({ watches: [item], german: true });
    await window.App.watchDashboard.render();
    document.querySelector(".aw-open").click();
    expect(detail(document).textContent).toContain("release.ready · " + event_id);
    expect(detail(document).querySelector('[data-focus-key="run"]')).toBeNull();
    expect(detail(document).querySelector('[data-key="schedule"]')).toBeNull();
    expect(document.querySelector('[data-key="webhook"]').textContent).toBe("Webhook einrichten");
  });

  it("shows queued deliveries before resume and never promises another run for a failed event", async () => {
    const failed = { at: EARLIER, outcome: "failed", event_id: "busy" };
    const last = { ...failed, reason: "allowance", event_id: "limit" };
    const item = watch({ interval: "event", event_type: "release.ready", next_run_at: null,
      status: "paused", pending_events: 4, last_run: last, looks: [failed, last] });
    const { window, document } = boot({ watches: [item] });
    await window.App.watchDashboard.render();
    expect(document.querySelector(".aw-row").textContent).toContain("not enough allowance");
    document.querySelector(".aw-open").click();
    const sheet = detail(document);
    expect(sheet.querySelector('[data-key="queue"] .wd-setting-value').textContent).toBe("4");
    expect(sheet.textContent).toContain("Resume when you have enough allowance");
    expect(sheet.textContent).toContain("A paused webhook rejects new events");
    expect(sheet.textContent).toContain("This event did not finish. It will not run again.");
    expect(sheet.textContent).not.toContain("on schedule");
  });

  it("shows every expired delivery ID with no claim that the Agent checked anything", async () => {
    const events = Array.from({ length: 32 }, (_, i) => ({ at: EARLIER, outcome: "expired", event_id: String(i) }));
    const item = watch({ interval: "event", event_type: "release.ready", next_run_at: null,
      last_run: events.at(-1), looks: events, runs: 0 });
    const { window, document } = boot({ watches: [item], german: true });
    await window.App.watchDashboard.render();
    expect(document.querySelector(".aw-row").textContent).toContain("nach zwei Stunden");
    document.querySelector(".aw-open").click();
    expect(detail(document).querySelectorAll(".wd-find")).toHaveLength(32);
    expect(detail(document).textContent).toContain("release.ready · 0");
    expect(detail(document).querySelector(".wd-activity")).toBeNull();
  });

  it("protects the iPhone draft and clears its end condition only on confirmed replacement", async () => {
    const { window, document, server } = boot();
    document.documentElement.classList.add("native-tabs-ready");
    await window.App.watchDashboard.render();
    const form = field(document);
    const task = form.querySelector(".wc-task");
    const goal = form.querySelector(".wc-goal-input");
    const starter = kind => document.querySelector(`.aw-starter[data-starter="${kind}"]`).click();
    starter("calendar");
    expect(goal.placeholder).toBe("Registration is open");
    starter("price");
    expect(window.App.confirm).not.toHaveBeenCalled();
    expect(goal.placeholder).toBe("The price falls below €50");
    type(window, task, "Tell me about tickets to Vienna");
    form.querySelector(".wc-goal-add").click();
    type(window, goal, "I find a direct train under €50.");
    goal.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(document.activeElement).not.toBe(goal);
    window.App.confirm.mockResolvedValueOnce(false);
    starter("release");
    await settle();
    expect(window.App.confirm).toHaveBeenCalledTimes(1);
    expect(task.value).toBe("Tell me about tickets to Vienna");
    expect(goal.value).toBe("I find a direct train under €50.");
    expect(form.querySelector(".wc-when").getAttribute("aria-label")).toBe("Daily at 08:00");
    starter("release");
    await settle();
    expect(task.value).toBe("Tell me about every new release of ");
    expect(goal.placeholder).toBe("The new version is available");
    expect(goal.value).toBe("");
    expect(form.querySelector(".wc-goal").hidden).toBe(true);
    expect(form.querySelector(".wc-send").disabled).toBe(true);
    expect(form.querySelector(".wc-when").getAttribute("aria-label")).toMatch(/^Weekly on .* at 08:00$/);
    expect(posted(server)).toBeUndefined();
  });

  it("starts nothing on a way to begin alone, only once the user wrote on from it", async () => {
    const { window, document, server } = boot();
    await window.App.watchDashboard.render();
    document.querySelectorAll(".aw-starter")[3].click();
    const form = field(document);
    const task = form.querySelector(".wc-task");
    expect(form.querySelector(".wc-send").disabled).toBe(true);
    task.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(form.querySelector(".wc-error").textContent).toBe("Say in a sentence what the Agent should do.");
    expect(posted(server)).toBeUndefined();
    type(window, task, task.value + "electric bikes in Germany");
    expect(form.querySelector(".wc-send").disabled).toBe(false);
    expect(form.querySelector(".wc-error").hidden).toBe(true);
    // Written on and taken back to the starter's words alone: still nothing to start.
    type(window, task, "Every week, tell me what changed around  ");
    expect(form.querySelector(".wc-send").disabled).toBe(true);
  });

  it("starts one in a chat of its own from a sentence, a goal and a weekday", async () => {
    const { window, document, server } = boot();
    await window.App.watchDashboard.render();
    const form = field(document);
    const task = form.querySelector(".wc-task");
    task.focus();
    type(window, task, "Tell me when the new Garmin 975 is announced.");
    form.querySelector(".wc-goal-add").click();
    type(window, form.querySelector(".wc-goal-input"), "it is announced");
    expect(form.querySelector(".wc-preview").textContent)
      .toBe("The first look starts right away, in a chat of its own. The Watch ends once its goal is reached.");
    form.querySelector(".wc-when").click();
    expect(form.querySelector(".wc-popover").hidden).toBe(false);
    form.querySelector('.wc-segment[data-interval="weekly"]').click();
    form.querySelector('.wc-day[data-weekday="tuesday"]').click();
    expect(form.querySelector(".wc-when").textContent).toBe("Weekly on Tuesday at 08:00");
    task.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await vi.waitFor(() => expect(posted(server)).toBeTruthy());
    expect(posted(server)).toMatchObject({ task: "Tell me when the new Garmin 975 is announced.", goal: "it is announced",
      interval: "weekly", run_time: "08:00", run_weekday: "tuesday" });
    expect(posted(server).chat_id).toBeUndefined();
    await vi.waitFor(() => expect(document.querySelector('.aw-row[data-watch-id="new1"]')).not.toBeNull());
    // The field is empty again; the new Watch has the focus.
    expect(task.value).toBe("");
    expect(document.activeElement).toBe(document.querySelector('.aw-row[data-watch-id="new1"] .aw-open'));
    expect(detail(document)?.open).toBeFalsy();
  });

  it("asks for the consent to the AI providers before it starts one, and keeps the sentence on Not now", async () => {
    // A Watch's runs go to the models: without the account's yes the server
    // refuses with ai_consent_required, and only the Send of a chat asked.
    const { window, document, server } = boot();
    const answers = [false, true];
    window.App.aiConsent = { ensure: vi.fn(async () => answers.shift()), refused: vi.fn() };
    await window.App.watchDashboard.render();
    const form = field(document);
    const task = form.querySelector(".wc-task");
    task.focus();
    type(window, task, "Tell me when the new Garmin 975 is announced.");
    task.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await vi.waitFor(() => expect(window.App.aiConsent.ensure).toHaveBeenCalledTimes(1));
    await settle();
    expect(posted(server)).toBeUndefined();
    expect(task.value).toBe("Tell me when the new Garmin 975 is announced.");
    task.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await vi.waitFor(() => expect(posted(server)).toBeTruthy());
    expect(window.App.aiConsent.ensure).toHaveBeenCalledTimes(2);
  });

  it("starts one from Monday to Friday, or on a day of the month", async () => {
    const { window, document, server } = boot();
    await window.App.watchDashboard.render();
    const form = field(document);
    type(window, form.querySelector(".wc-task"), "Sum up what is new in the project.");
    form.querySelector(".wc-when").click();
    form.querySelector('.wc-segment[data-interval="weekdays"]').click();
    expect(form.querySelector(".wc-when").textContent).toContain("Weekdays at 08:00");
    expect(form.querySelector(".wc-days").hidden).toBe(true);
    form.querySelector('.wc-segment[data-interval="monthly"]').click();
    const [day] = form.querySelectorAll(".wc-picker select");
    expect(day.options).toHaveLength(31);
    expect(day.value).toBe(String(new Date().getDate()));
    day.value = "15";
    day.dispatchEvent(new window.Event("change"));
    expect(form.querySelector(".wc-when").textContent).toContain("Monthly on day 15 at 08:00");
    form.dispatchEvent(new window.Event("submit", { cancelable: true, bubbles: true }));
    await vi.waitFor(() => expect(posted(server)).toMatchObject({ interval: "monthly", run_day: 15, run_time: "08:00", run_weekday: "" }));
  });

  it("says the time of a first look once, in the list and in the panel", async () => {
    const { window, document } = boot({ watches: [watch({ runs: 0, looks: [], last_run: null })] });
    await window.App.watchDashboard.render();
    const row = rowOf(document, "w1");
    expect(row.querySelector(".aw-line").textContent).toBe("No looks yet.");
    expect(row.querySelector(".aw-when").textContent).not.toBe("");
    row.querySelector(".aw-open").click();
    expect(detail(document).querySelector(".wd-detail-status").textContent).toMatch(/^Running · first look (today|tomorrow), /);
    expect(detail(document).querySelector(".wd-activity")).toBeNull();
  });

  it("says that a paused Watch has not looked yet", async () => {
    const { window, document } = boot({ watches: [watch({ status: "paused", runs: 0, looks: [], last_run: null })] });
    await window.App.watchDashboard.render();
    rowOf(document, "w1").querySelector(".aw-open").click();
    expect(detail(document).querySelector(".wd-activity").textContent).toBe("No looks yet");
  });

  it("offers the same schedule in a new Watch and in the panel, and says what other intervals need", async () => {
    const { window, document } = boot({ watches: [watch()] });
    const shown = root => ({ caption: root.querySelector(".wc-picker-caption").textContent,
      intervals: [...root.querySelectorAll(".wc-segment:not([hidden])")].map(segment => segment.dataset.interval).filter(value => value !== "once"),
      days: [...root.querySelectorAll(".wc-day")].map(day => day.textContent), time: root.querySelector(".wc-time-label:last-of-type").textContent,
      note: root.querySelector(".wc-picker-note:not([hidden])")?.textContent });
    await window.App.watchDashboard.render();
    rowOf(document, "w1").querySelector(".aw-open").click();
    detail(document).querySelector('.wd-setting[data-key="schedule"] .wd-pill').click();
    const panel = shown(detail(document));
    expect(panel).toEqual({ caption: "Schedule", intervals: ["daily", "weekdays", "weekly", "monthly"], days: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"],
      time: "Time", note: "Shorter intervals come with Plus and Pro." });
    window.App.modalDialog.close(detail(document));
    window.App.watchSheet.open({ source: "watch_page" });
    const sheet = document.querySelector("dialog.watch-sheet");
    expect([...sheet.querySelectorAll(".wc-rows .wc-row-title")].map(row => row.textContent)).toEqual(expect.arrayContaining(["Schedule", "Done when"]));
    sheet.querySelector(".wc-row-when").click();
    await vi.waitFor(() => expect(shown(sheet)).toEqual(panel));
  });

  it("offers what every plan has until the account's intervals are known, and names no plan", async () => {
    const { window } = boot();
    const picker = window.App.watchComposer.schedulePicker({ schedule: { interval: "monthly", run_day: 15 } });
    const shown = () => [...picker.element.querySelectorAll(".wc-segment:not([hidden])")].map(segment => segment.dataset.interval);
    const note = picker.element.querySelector(".wc-picker-note");
    expect(shown()).toEqual(["daily", "weekdays", "weekly", "monthly"]);
    expect(picker.value()).toMatchObject({ interval: "monthly", run_day: 15 });
    expect(note.hidden).toBe(true);
    picker.setAllowed(["every_6_hours", "daily", "weekdays", "weekly", "monthly"]);
    expect(shown()).toContain("every_6_hours");
    expect([note.hidden, note.textContent]).toEqual([false, "Every hour comes with Pro."]);
    picker.setAllowed(null);
    expect(shown()).toEqual(["daily", "weekdays", "weekly", "monthly"]);
    expect(note.hidden).toBe(true);
  });

  it("offers the plan's intervals and says what the others need", async () => {
    const { window, document } = boot();
    await window.App.watchDashboard.render();
    const form = field(document);
    form.querySelector(".wc-task").focus();
    form.querySelector(".wc-when").click();
    expect([...form.querySelectorAll(".wc-segment:not([hidden])")].map(segment => segment.dataset.interval)).toEqual(["daily", "weekdays", "weekly", "monthly"]);
    expect(form.querySelector(".wc-picker-note").textContent).toBe("Shorter intervals come with Plus and Pro.");
    // The 24-hour clock of the app, never the browser's.
    expect(form.querySelector(".wc-time").value).toBe("08:00");
    expect([...form.querySelector(".wc-time").options].map(option => option.value)).toContain("23:30");
    form.querySelector(".wc-popover").dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(form.querySelector(".wc-popover").hidden).toBe(true);
    expect(document.activeElement).toBe(form.querySelector(".wc-when"));
  });

  it("closes the schedule when the focus leaves it", async () => {
    const { window, document } = boot();
    await window.App.watchDashboard.render();
    const form = field(document);
    form.querySelector(".wc-task").focus();
    form.querySelector(".wc-when").click();
    expect(form.querySelector(".wc-popover").hidden).toBe(false);
    document.querySelector(".aw-starter").focus();
    await settle();
    expect(form.querySelector(".wc-popover").hidden).toBe(true);
  });

  // Safari and Firefox on macOS focus no button that is pressed: the press
  // clears the focus to <body> before its click lands.
  const press = (window, target) => target.dispatchEvent(new window.Event("pointerdown", { bubbles: true }));
  const release = (window, document) => document.dispatchEvent(new window.Event("pointerup", { bubbles: true }));

  it("keeps the schedule open while a press in it clears the focus, as Safari's does", async () => {
    const { window, document } = boot();
    await window.App.watchDashboard.render();
    const form = field(document);
    form.querySelector(".wc-task").focus();
    form.querySelector(".wc-when").click();
    const weekly = form.querySelector('.wc-segment[data-interval="weekly"]');
    press(window, weekly);
    document.activeElement.blur();
    await settle();
    expect(form.querySelector(".wc-popover").hidden).toBe(false);
    release(window, document);
    weekly.click();
    await settle();
    expect(form.querySelector(".wc-when").textContent).toMatch(/^Weekly on /);
    // The weekday is still to pick.
    expect(form.querySelector(".wc-popover").hidden).toBe(false);
  });

  it("opens the schedule although the press on its chip clears the focus, as Safari's does", async () => {
    const { window, document } = boot();
    await window.App.watchDashboard.render();
    const form = field(document);
    const task = form.querySelector(".wc-task");
    task.focus();
    const when = form.querySelector(".wc-when");
    press(window, when);
    task.blur();
    await settle();
    release(window, document);
    when.click();
    await settle();
    expect(form.querySelector(".wc-popover").hidden).toBe(false);
    // A press elsewhere still closes it.
    press(window, document.body);
    document.activeElement.blur();
    await settle();
    release(window, document);
    await settle();
    expect(form.querySelector(".wc-popover").hidden).toBe(true);
  });

  // A field measures its height only where it is drawn: in a closed dialog
  // or outside the page a textarea's scrollHeight is 0 (here: 120 px of text).
  function measureDrawn(window) {
    Object.defineProperty(window.HTMLTextAreaElement.prototype, "scrollHeight", { configurable: true,
      get() { return this.isConnected && !this.closest("dialog:not([open])") ? 120 : 0; } });
  }

  it("shows the whole question the sheet under an answer opens with", async () => {
    const { window, document } = boot({ watches: [watch()] });
    measureDrawn(window);
    window.App.watchSheet.open({ chatId: "c".repeat(32), task: "Tell me when the price of the new phone drops. ".repeat(5) });
    await settle();
    const task = document.querySelector(".watch-sheet .wc-task");
    expect(document.querySelector(".watch-sheet").open).toBe(true);
    expect(task.style.height).toBe("120px");
  });

  it("keeps the height of a long text on the empty page when the page is drawn again", async () => {
    const { window, document } = boot();
    measureDrawn(window);
    await window.App.watchDashboard.render();
    const task = field(document).querySelector(".wc-task");
    task.focus();
    type(window, task, "Tell me when the price of the new phone drops. ".repeat(5));
    expect(task.style.height).toBe("120px");
    await window.App.watchDashboard.render();
    expect(task.isConnected).toBe(true);
    expect(task.style.height).toBe("120px");
  });

  it("asks for a sentence before it sends anything", async () => {
    const { window, document, server } = boot();
    await window.App.watchDashboard.render();
    const form = field(document);
    type(window, form.querySelector(".wc-task"), "Short");
    form.dispatchEvent(new window.Event("submit", { cancelable: true }));
    expect(form.querySelector(".wc-error").textContent).toBe("Say in a sentence what the Agent should do.");
    expect(posted(server)).toBeUndefined();
  });

  it("starts one from New Watch above the list and shows its row", async () => {
    const { window, document, server } = boot({ watches: [watch()] });
    await window.App.watchDashboard.render();
    const start = document.getElementById("watchDashNew");
    expect(start.hidden).toBe(false);
    start.click();
    const sheet = document.querySelector("dialog.watch-sheet");
    type(window, sheet.querySelector(".wc-task"), "Tell me when the new Garmin 975 is announced.");
    sheet.querySelector(".wc-start").click();
    await vi.waitFor(() => expect(posted(server)).toMatchObject({ task: "Tell me when the new Garmin 975 is announced." }));
    expect(posted(server).chat_id).toBeUndefined();
    await vi.waitFor(() => expect(rowOf(document, "new1")).not.toBeNull());
    await vi.waitFor(() => expect(sheet.open).toBe(false));
    expect(document.activeElement).toBe(rowOf(document, "new1").querySelector(".aw-open"));
    expect(detail(document)?.open).toBeFalsy();
  });

  it("says a full plan in the sheet of New Watch at once", async () => {
    const { window, document } = boot({ watches: [watch(), watch({ id: "w2" })], limit: 2 });
    await window.App.watchDashboard.render();
    document.getElementById("watchDashNew").click();
    const sheet = document.querySelector("dialog.watch-sheet");
    await vi.waitFor(() => expect(sheet.querySelector(".wc-error").textContent).toBe("All your Watches are in use. End one first."));
    type(window, sheet.querySelector(".wc-task"), "Tell me when the new Garmin 975 is announced.");
    expect(sheet.querySelector(".wc-start").disabled).toBe(true);
  });

  it("speaks German on a German page and leaves what is typed as it is", async () => {
    const { window, document } = boot({ german: true });
    await window.App.watchDashboard.render();
    await settleGerman(window);
    const form = field(document);
    expect(form.querySelector(".wc-task").placeholder).toBe("Sag mir, sobald die Anmeldung für den IRONMAN Hamburg 2027 öffnet");
    expect(document.querySelector(".aw-hero-title").textContent).toBe("Worauf soll der Agent für dich achten?");
    expect(form.querySelector(".wc-when").textContent).toBe("Täglich um 08:00");
    document.querySelector(".aw-starter").click();
    expect(form.querySelector(".wc-task").value).toBe("Melde mir Preissenkungen für ");
  });

  it("goes into the sign-in from the empty page of a guest, and back into the field after it (J3)", async () => {
    const { window, document } = boot({ user: false });
    await vi.waitFor(() => expect(document.querySelector(".aw-hero .wc")).not.toBeNull());
    const form = field(document);
    type(window, form.querySelector(".wc-task"), "Is the new iPhone out in Germany?");
    form.dispatchEvent(new window.Event("submit", { cancelable: true }));
    expect(window.App.openAuthModal).toHaveBeenCalledWith("login", expect.anything(), "watch", expect.anything());
    expect(JSON.parse(window.localStorage.getItem("consensio.watchAfterLogin.v1")).question).toBe("Is the new iPhone out in Germany?");
    form.querySelector(".wc-task").value = "";
    window.auth.currentUser = { uid: "new-user", getIdToken: async () => "token" };
    window.dispatchEvent(new window.CustomEvent("consensio:auth-state", { detail: { uid: "new-user" } }));
    await vi.waitFor(() => expect(field(document)?.querySelector(".wc-task").value).toBe("Is the new iPhone out in Germany?"));
    expect(document.querySelector(".watch-sheet")).toBeNull();
    expect(window.localStorage.getItem("consensio.watchAfterLogin.v1")).toBeNull();
  });
});

describe("The pill's sheet (watch-sheet.js)", () => {
  it("starts one in that chat with the same field and stays open while it starts", async () => {
    const { window, document, server } = boot({ path: "/app" });
    window.App.watchSheet.open({ chatId: "a".repeat(32), task: "And what about the price of it?" });
    await settle();
    const sheet = document.querySelector(".watch-sheet");
    expect(sheet.hasAttribute("open")).toBe(true);
    expect(sheet.querySelector(".wc.is-sheet .wc-task").value).toBe("And what about the price of it?");
    expect(sheet.querySelector(".wc-preview, .wc-bar")).toBeNull();
    expect(sheet.querySelector(".wc-row-when").textContent).toContain("Daily at 08:00");
    expect(sheet.querySelector(".wc-row-goal").textContent).toContain("you end it");
    let release;
    const fetch = window.fetch;
    window.fetch = vi.fn((url, options) => (options?.method === "POST"
      ? new Promise(resolve => { release = () => resolve(fetch(url, options)); }) : fetch(url, options)));
    sheet.querySelector(".wc-start").click();
    await settle();
    const cancel = new window.Event("cancel", { cancelable: true });
    sheet.dispatchEvent(cancel);
    expect(cancel.defaultPrevented).toBe(true);
    release();
    await vi.waitFor(() => expect(sheet.hasAttribute("open")).toBe(false));
    expect(posted(server)).toMatchObject({ chat_id: "a".repeat(32), task: "And what about the price of it?" });
  });

  it("reads the account's slots again each time it opens (review 2026-11-04)", async () => {
    const { window, document, server } = boot({ path: "/app", watches: [watch()], limit: 1 });
    const chat = "a".repeat(32);
    window.App.watchSheet.open({ chatId: chat, task: "And what about the price of it?" });
    await vi.waitFor(() => expect(document.querySelector(".watch-sheet .wc-error").textContent)
      .toBe("All your Watches are in use. End one first."));
    window.App.watchSheet.close();
    server.watches[0].status = "done";
    window.App.watchSheet.open({ chatId: chat, task: "And what about the price of it?" });
    await vi.waitFor(() => expect(server.calls.filter(([method, url]) => method === "GET" && url.startsWith("/agent/watches?")).length).toBe(2));
    await settle();
    expect(document.querySelector(".watch-sheet .wc-error").hidden).toBe(true);
  });

  it("never says a full plan from its last opening before the slots are read again (review 2026-11-04)", async () => {
    const { window, document, server } = boot({ path: "/app", watches: [watch()], limit: 1 });
    const chat = "a".repeat(32);
    const outside = document.createElement("button");
    document.body.append(outside);
    window.App.watchSheet.open({ chatId: chat, task: "And what about the price of it?" });
    const error = () => document.querySelector(".watch-sheet .wc-error");
    await vi.waitFor(() => expect(error().hidden).toBe(false));
    window.App.watchSheet.close();
    // Focus leaves a closed sheet even in a browser with no soft keyboard.
    outside.focus();
    server.watches[0].status = "done";
    let release;
    const fetch = window.fetch;
    window.fetch = vi.fn((url, options) => (String(url).startsWith("/agent/watches?")
      ? new Promise(resolve => { release = () => resolve(fetch(url, options)); }) : fetch(url, options)));
    window.App.watchSheet.open({ chatId: chat, task: "And what about the price of it?" });
    await settle();
    expect(document.activeElement).toBe(document.querySelector(".watch-sheet-title"));
    expect(error().hidden).toBe(true);
    release();
    await settle();
    await settle();
    expect(error().hidden).toBe(true);
  });

  it("requires a deliberate start and clears a discarded schedule when the dialog reopens", async () => {
    const { window, document, server } = boot({ path: "/app" });
    const options = { chatId: "a".repeat(32), task: "When will the museum open?" };
    window.App.watchSheet.open(options);
    await settle();
    const sheet = document.querySelector(".watch-sheet");
    const find = selector => sheet.querySelector(selector);
    const task = find(".wc-task");
    task.focus();
    task.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(document.activeElement).toBe(find(".wc-row-when"));
    find(".wc-row-when").click();
    expect(find('[data-interval="hourly"]').hidden).toBe(true);
    find('[data-interval="weekly"]').click();
    find(".wc-done").click();
    expect(find(".wc-row-when").textContent).toContain("Weekly");
    find(".wc-row-goal").click();
    type(window, find(".wc-goal-input"), "Tickets go on sale");
    find(".wc-goal-clear").click();
    expect(find(".wc-goal-input").value).toBe("");
    find(".wc-done").click();
    window.App.watchSheet.close();
    window.App.watchSheet.open(options);
    await settle();
    expect(find(".wc-row-when").textContent).toContain("Daily at 08:00");
    expect(find(".wc-row-goal").textContent).toContain("you end it");
    expect(server.calls.filter(([method]) => method === "POST")).toHaveLength(0);
  });

  it("sends a guest into the sign-in and back to the sheet with the question (J3)", async () => {
    const { window, document } = boot({ user: false, path: "/app" });
    window.App.watchSheet.open({ task: "Is the new iPhone out in Germany?" });
    expect(window.App.openAuthModal).toHaveBeenCalledWith("login", expect.anything(), "watch", expect.anything());
    expect(JSON.parse(window.localStorage.getItem("consensio.watchAfterLogin.v1")).question)
      .toBe("Is the new iPhone out in Germany?");
    window.auth.currentUser = { uid: "new-user", getIdToken: async () => "token" };
    window.dispatchEvent(new window.CustomEvent("consensio:auth-state", { detail: { uid: "new-user" } }));
    await settle();
    expect(document.querySelector(".watch-sheet .wc-task").value).toBe("Is the new iPhone out in Germany?");
    expect(window.localStorage.getItem("consensio.watchAfterLogin.v1")).toBeNull();
  });

  it("says a question waits only when there is one", () => {
    const { window } = boot({ user: false, path: "/app" });
    window.App.watchSheet.open();
    expect(window.App.openAuthModal.mock.calls.at(-1)[3].lead).toBe("Log in to start watching.");
    window.App.watchSheet.open({ task: "Is the new iPhone out in Germany?" });
    expect(window.App.openAuthModal.mock.calls.at(-1)[3].lead).toBe("Log in to start watching. Your question waits for you.");
  });
});

describe("The page beside the chat (J1, J6)", () => {
  it("gives a guest the field and a way to log in instead of an endless skeleton", async () => {
    const { document } = boot({ user: false, path: "/app/watches" });
    await vi.waitFor(() => expect(document.querySelector(".aw-hero-title")).not.toBeNull());
    expect(document.querySelector(".aw-hero .wc")).not.toBeNull();
    expect(document.querySelector(".aw-hero-login").textContent).toBe("Log in");
  });

  it("leaves Watches at once for New chat, so the composer can take the focus", () => {
    const { document } = boot({ watches: [] });
    const button = document.createElement("button");
    button.id = "newRunButton";
    document.querySelector(".container").appendChild(button);
    expect(document.getElementById("watchDashboard").hidden).toBe(false);
    button.click();
    expect(document.getElementById("watchDashboard").hidden).toBe(true);
    expect(document.body.classList.contains("is-watch-view")).toBe(false);
  });

  it("stays on Watches for a chat row's menu and rename field, leaves for the row itself", () => {
    const { document } = boot({ watches: [] });
    document.getElementById("bookmarksContainer").innerHTML =
      '<div class="bookmark" data-id="b1"><p role="button">A chat</p><input class="bookmark-rename-input">'
      + '<button type="button" class="bookmark-menu-button"><svg><path></path></svg></button></div>';
    const page = document.getElementById("watchDashboard");
    document.querySelector(".bookmark-menu-button path").dispatchEvent(new document.defaultView.MouseEvent("click", { bubbles: true }));
    document.querySelector(".bookmark-rename-input").click();
    expect(page.hidden).toBe(false);
    document.querySelector(".bookmark > p").click();
    expect(page.hidden).toBe(true);
  });

  // Opening Watches scrolled the window to its top. openBookmark puts it
  // where another chat belongs, but leaves the one behind Watches as it is.
  it("gives the chat behind Watches its place back when its own row is tapped", () => {
    for (const [tapped, place] of [["b1", 640], ["b2", 0]]) {
      const { window, document } = boot({ watches: [], path: "/app" });
      document.documentElement.classList.add("native-tabs-ready");
      document.getElementById("bookmarksContainer").innerHTML =
        '<div class="bookmark" data-id="b1"><p>Behind</p></div><div class="bookmark" data-id="b2"><p>Another</p></div>';
      window.App.runRegistry = { getSelectedConversationIdentity: () => ({ bookmarkId: "b1" }) };
      window.scrollTo = (x, y) => { window.scrollY = y; };
      window.scrollY = 640;
      window.openWatchDashboard();
      expect(window.scrollY).toBe(0);
      document.querySelector(`.bookmark[data-id="${tapped}"] > p`).click();
      expect(document.getElementById("watchDashboard").hidden).toBe(true);
      expect(window.scrollY).toBe(place);
    }
  });

  // openBookmark calls it: Enter on a row and a new Watch open the chat
  // without a click, and it loaded unseen behind Watches.
  it("leaves Watches for a chat opened without a click", () => {
    const { window, document } = boot({ watches: [] });
    const page = document.getElementById("watchDashboard");
    expect(page.hidden).toBe(false);
    window.App.watch.leave();
    expect(page.hidden).toBe(true);
    expect(document.body.classList.contains("is-watch-view")).toBe(false);
  });

  it("asks for the list once, also when the page's own files come after the account", async () => {
    let arrive;
    const coming = new Promise(resolve => { arrive = () => { later.here = true; resolve(true); }; });
    const later = { here: false, ready: () => later.here, load: () => coming };
    const { window, server } = boot({ later });
    // The sidebar's count asks before the page is told who is signed in.
    window.App.watch.loadState();
    await settle(); await settle();
    window.dispatchEvent(new window.CustomEvent("consensio:auth-state", { detail: { uid: "watch-user" } }));
    await settle(); await settle();
    arrive();
    await settle(); await settle();
    const asked = server.calls.map(call => call.url || call[1] || call).filter(url => String(url).endsWith("/api/my/watches"));
    expect(asked).toHaveLength(1);
  });

  it("paints the Watches page with its skeleton before anything else loads", () => {
    const { document } = loadScripts(["static/js/app-bootstrap.js"], {
      body: SHELL,
      before(window) {
        window.history.replaceState(null, "", "/app/watches");
        window.App = {};
      }
    });
    expect(document.body.classList.contains("is-watch-view")).toBe(true);
    expect(document.getElementById("watchDashboard").hidden).toBe(false);
    expect(document.querySelectorAll("#watchDashBody .wd-skeleton-row").length).toBe(4);
    expect(document.getElementById("viewSwitch").dataset.active).toBe("watches");
  });
});

/** An answer that waits until the test lets it go. */
function held(server, url) {
  let release;
  server.hold[url] = new Promise(resolve => { release = resolve; });
  return async () => { release(); await settle(); await settle(); };
}

const PHONE = "max-width: 640px";
const ARCHIVED = { id: "old1", question: "When does GPT-6 ship?", share_path: "/s/gpt-6", last_run_at: "2026-10-30T08:00:00+00:00" };
const tab = (document, name) => document.getElementById(name === "watches" ? "viewSwitchWatches" : "viewSwitchConsensus").click();

describe("The list does not wait for Telegram and the archive", () => {
  it("draws the rows on a first visit while Telegram hangs and puts the foot in under them", async () => {
    const { document, server } = boot({ watches: [watch(), watch({ id: "w2" })], archive: [ARCHIVED], path: "/app",
      telegram: { configured: true, connected: true }, media: [PHONE] });
    const answer = held(server, "/api/my/telegram");
    tab(document, "watches");
    await settle();
    const drawn = [...document.querySelectorAll(".aw-row")];
    expect(drawn.map(row => row.dataset.watchId)).toEqual(["w1", "w2"]);
    expect(document.querySelector(".wd-skeleton")).toBeNull();
    expect(document.getElementById("watchDashBody").hasAttribute("aria-busy")).toBe(false);
    // Its place is kept (components-watch.css), nothing in it is said yet.
    expect(document.querySelectorAll(".aw-foot")).toHaveLength(1);
    expect(document.querySelector(".aw-foot").classList.contains("is-waiting")).toBe(true);
    drawn[0].querySelector(".aw-open").focus();
    await answer();
    const foot = document.querySelector(".aw-foot");
    expect(document.querySelectorAll(".aw-foot")).toHaveLength(1);
    expect(foot.classList.contains("is-waiting")).toBe(false);
    expect(foot.querySelector('.aw-foot-link[data-key="archive"] .aw-count').textContent).toBe("1");
    // The rows are the same nodes, above the foot, with the focus where it was.
    expect([...document.querySelectorAll(".aw-row")]).toEqual(drawn);
    expect(drawn[0].isConnected).toBe(true);
    expect(drawn[1].compareDocumentPosition(foot) & 4).toBe(4);
    expect(document.activeElement).toBe(drawn[0].querySelector(".aw-open"));
  });

  it("keeps the list when Telegram and the archive fail late", async () => {
    const { document, server } = boot({ watches: [watch()], archive: [ARCHIVED], path: "/app" });
    server.fail.add("/api/my/telegram").add("/api/my/watches");
    const answers = [held(server, "/api/my/telegram"), held(server, "/api/my/watches")];
    tab(document, "watches");
    await settle();
    expect(rows(document)).toEqual(["w1"]);
    for (const answer of answers) await answer();
    expect(rows(document)).toEqual(["w1"]);
    expect(document.querySelector(".aw-alert")).toBeNull();
    expect(document.querySelector('.aw-foot:not(.is-waiting) .aw-foot-link[data-key="notify"]')).not.toBeNull();
  });

  it("puts the foot in although a Watch was paused before the rest came", async () => {
    const { document, server } = boot({ watches: [watch()], path: "/app" });
    const answer = held(server, "/api/my/telegram");
    tab(document, "watches");
    await settle();
    document.querySelector(".aw-open").click();
    [...detail(document).querySelectorAll(".wd-detail-more button")].find(button => button.textContent === "Pause").click();
    await settle();
    expect(document.querySelector(".aw-row.is-paused")).not.toBeNull();
    expect(document.querySelector(".aw-foot.is-waiting")).not.toBeNull();
    await answer();
    expect(document.querySelector(".aw-foot.is-waiting")).toBeNull();
    expect(document.querySelector('.aw-foot-link[data-key="notify"]')).not.toBeNull();
    expect(document.querySelector(".aw-row.is-paused")).not.toBeNull();
  });

  it("opens the Watch the pill names at once and adds Telegram as its last setting", async () => {
    const { window, document, server } = boot({ watches: [watch()], path: "/app", telegram: { configured: true, connected: true } });
    const answer = held(server, "/api/my/telegram");
    window.openWatchDashboard({ focus: "w1" });
    await settle();
    expect(detail(document)?.open).toBe(true);
    const settings = () => [...detail(document).querySelectorAll(".wd-setting")];
    const before = settings();
    expect(before.map(row => row.dataset.key)).toEqual(["task", "goal", "schedule", "email"]);
    await answer();
    expect(settings().map(row => row.dataset.key)).toEqual(["task", "goal", "schedule", "email", "telegram"]);
    // Nothing the finger may be on was drawn again.
    expect(settings().slice(0, 4)).toEqual(before);
    expect(before.every(row => row.isConnected)).toBe(true);
    expect(detail(document).open).toBe(true);
  });

  it("shows the empty phone page at once; the wide one centres its field and waits for the foot", async () => {
    const ended = watch({ id: "old", status: "done", ended: "user", next_run_at: null });
    const onPhone = boot({ watches: [ended], path: "/app", media: [PHONE] });
    const phoneAnswer = held(onPhone.server, "/api/my/telegram");
    tab(onPhone.document, "watches");
    await settle();
    const hero = onPhone.document.querySelector(".aw-hero");
    expect(hero).not.toBeNull();
    await phoneAnswer();
    expect(onPhone.document.querySelector(".aw-hero")).toBe(hero);
    expect(hero.nextElementSibling.matches(".aw-foot:not(.is-waiting)")).toBe(true);
    const wide = boot({ watches: [ended], path: "/app" });
    const wideAnswer = held(wide.server, "/api/my/telegram");
    tab(wide.document, "watches");
    await settle();
    expect(wide.document.querySelector(".aw-hero")).toBeNull();
    await wideAnswer();
    expect(wide.document.querySelector(".aw-hero + .aw-foot:not(.is-waiting)")).not.toBeNull();
  });

  it("takes nothing of an account that logged out before the rest came", async () => {
    const { window, document, server } = boot({ watches: [watch()], archive: [ARCHIVED], path: "/app",
      telegram: { configured: true, connected: true, telegram_username: "max" } });
    const answer = held(server, "/api/my/telegram");
    tab(document, "watches");
    await settle();
    expect(rows(document)).toEqual(["w1"]);
    window.auth.currentUser = null;
    window.App.watch.resetAfterLogout();
    await answer();
    expect(window.App.watchState.telegram).toBeNull();
    expect(document.querySelector(".aw-foot")).toBeNull();
    expect(document.querySelector(".aw-hero-login")).not.toBeNull();
  });
});

describe("Changing between Chat and Watches", () => {
  const phases = document => [...document.body.classList].filter(name => name.startsWith("is-view-") || name.startsWith("is-switch-"));

  /** The page with frames and timers under the test's hand; what it shows is not asked here. */
  function bootSwitch({ native = false, ...options } = {}) {
    const harness = boot({ watches: [watch()], path: "/app", ...options });
    const { window, document } = harness;
    const frames = [];
    window.requestAnimationFrame = callback => frames.push(callback);
    const scrolled = [];
    window.scrollTo = (x, y) => { scrolled.push(y); window.scrollY = y; };
    window.scrollY = 0;
    window.App.watchDashboard.render = vi.fn();
    if (native) {
      // The tab bar stands on the start screen, not in a chat.
      document.documentElement.classList.add("native-tabs-ready");
      document.body.classList.add("is-hero");
    }
    return { ...harness, scrolled, frame: () => frames.splice(0).forEach(callback => callback(0)),
      page: document.getElementById("watchDashboard") };
  }

  it("swaps at the tap under the iPhone's tab bar: Watches fades in, the chat is simply there", () => {
    vi.useFakeTimers();
    try {
      const { window, document, page, scrolled, frame } = bootSwitch({ native: true });
      window.scrollY = 640;
      tab(document, "watches");
      expect(page.hidden).toBe(false);
      expect(document.body.classList.contains("is-watch-view")).toBe(true);
      expect(phases(document)).toEqual(["is-view-in"]);
      expect(scrolled).toEqual([0]);
      frame();
      expect(phases(document)).toEqual(["is-view-settle"]);
      vi.advanceTimersByTime(240);
      expect(phases(document)).toEqual([]);
      tab(document, "chat");
      expect(page.hidden).toBe(true);
      expect(document.body.classList.contains("is-watch-view")).toBe(false);
      expect(phases(document)).toEqual([]);
      // The chat stands where it was left.
      expect(scrolled).toEqual([0, 640]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("fades out first everywhere else", () => {
    vi.useFakeTimers();
    try {
      const { document, page, frame } = bootSwitch();
      tab(document, "watches");
      expect(page.hidden).toBe(true);
      expect(phases(document)).toEqual(["is-view-out"]);
      vi.advanceTimersByTime(119);
      expect(page.hidden).toBe(true);
      vi.advanceTimersByTime(1);
      expect(page.hidden).toBe(false);
      expect(phases(document)).toEqual(["is-view-in", "is-switch-in"]);
      frame();
      expect(phases(document)).toEqual(["is-view-settle"]);
      vi.advanceTimersByTime(240);
      expect(phases(document)).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("follows every tap of a quick change and ends at the last", () => {
    vi.useFakeTimers();
    try {
      const { window, document, page, frame } = bootSwitch({ native: true });
      const scenes = [];
      window.scrollY = 320;
      for (const name of ["watches", "chat", "watches", "chat"]) {
        tab(document, name);
        scenes.push(page.hidden ? "chat" : "watches");
        vi.advanceTimersByTime(30);
      }
      expect(scenes).toEqual(["watches", "chat", "watches", "chat"]);
      // The frames and timers of the earlier taps come late and change nothing.
      frame();
      vi.advanceTimersByTime(1000);
      expect(page.hidden).toBe(true);
      expect(phases(document)).toEqual([]);
      expect(window.scrollY).toBe(320);
      expect(window.location.pathname).toBe("/app");
      expect(document.getElementById("viewSwitch").dataset.active).toBe("chat");
    } finally {
      vi.useRealTimers();
    }
  });

  it("lets a running fade finish when the browser's Back asks for the same page again", () => {
    vi.useFakeTimers();
    try {
      const { window, document, page, frame } = bootSwitch();
      tab(document, "watches");
      vi.advanceTimersByTime(120);
      frame();
      vi.advanceTimersByTime(240);
      const back = vi.spyOn(window.history, "go").mockImplementation(() => {});
      tab(document, "chat");
      expect(back.mock.calls).toEqual([[-1]]);
      window.history.replaceState(null, "", "/app");
      window.dispatchEvent(new window.PopStateEvent("popstate"));
      expect(phases(document)).toEqual(["is-view-out", "is-switch-out"]);
      vi.advanceTimersByTime(120);
      expect(page.hidden).toBe(true);
      frame();
      expect(phases(document)).toEqual(["is-view-settle"]);
      vi.advanceTimersByTime(240);
      expect(phases(document)).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps to reduced motion under the tab bar: the page is there, nothing fades", () => {
    const { document, page } = bootSwitch({ native: true, media: ["prefers-reduced-motion"] });
    tab(document, "watches");
    expect(page.hidden).toBe(false);
    expect(phases(document)).toEqual([]);
    tab(document, "chat");
    expect(page.hidden).toBe(true);
    expect(phases(document)).toEqual([]);
  });
});

// "Remind me tomorrow at 9" (agent_watches.ONCE).
describe("One-time tasks", () => {
  const SLOTS = { active_count: 0, active_limit: 5 };
  const reminder = (extra = {}) => watch({ id: "one", task: "Remind me to call the dentist.", goal: "", interval: "once",
    run_time: "09:00", run_date: "2027-02-03", own_chat: true, bookmark_id: "agent_watch_1", runs: 0, last_run: null, ...extra });
  const over = (ended, extra = {}) => reminder({ status: "done", ended, next_run_at: null, unread: true,
    last_run: { at: EARLIER, outcome: ended === "ran" ? "finding" : ended, summary: ended === "ran" ? "Call the dentist now." : "" }, ...extra });

  it("are planned in the same dialog, on a day and a minute, with nothing to end", async () => {
    const { window, document, server } = boot({ once: SLOTS, watches: [watch()] });
    await window.App.watchDashboard.render();
    document.getElementById("watchDashNew").click();
    const sheet = document.querySelector("dialog.watch-sheet");
    type(window, sheet.querySelector(".wc-task"), "Remind me to call the dentist.");
    sheet.querySelector(".wc-row-when").click();
    await vi.waitFor(() => expect(sheet.querySelector('.wc-segment[data-interval="once"]').hidden).toBe(false));
    sheet.querySelector('.wc-segment[data-interval="once"]').click();
    const [day, time] = sheet.querySelectorAll("input.wc-time");
    expect([day.type, time.type]).toEqual(["date", "time"]);
    // Tomorrow until another day is chosen, and never one that is over.
    expect(day.value > day.min).toBe(true);
    day.value = "2099-02-03";
    day.dispatchEvent(new window.Event("change"));
    time.value = "09:20";
    time.dispatchEvent(new window.Event("change"));
    sheet.querySelector(".wc-done").click();
    expect(sheet.querySelector(".wc-row-when").textContent).toContain("Tue, Feb 3, 2099 at 09:20");
    expect(sheet.querySelector(".wc-row-goal").hidden).toBe(true);
    expect(sheet.querySelector(".wc-start").textContent).toBe("Plan it");
    // It always tells its result: "only when something changes" would be wrong.
    expect([sheet.querySelector("h2").textContent, sheet.querySelector(".watch-sheet-lead").textContent]).toEqual(["New task", "It runs once and tells you the result."]);
    sheet.querySelector(".wc-start").click();
    await vi.waitFor(() => expect(posted(server)).toMatchObject({ interval: "once", run_date: "2099-02-03", run_time: "09:20", goal: "" }));
  });

  it("are not offered by a server that does not know them", async () => {
    const { window, document } = boot({ watches: [watch()] });
    await window.App.watchDashboard.render();
    document.getElementById("watchDashNew").click();
    const sheet = document.querySelector("dialog.watch-sheet");
    sheet.querySelector(".wc-row-when").click();
    await settle();
    expect(sheet.querySelector('.wc-segment[data-interval="once"]').hidden).toBe(true);
  });

  it("have slots of their own: all Watches in use still leaves one", async () => {
    const { window, document } = boot({ once: SLOTS, limit: 1, watches: [watch()] });
    await window.App.watchDashboard.render();
    document.getElementById("watchDashNew").click();
    const sheet = document.querySelector("dialog.watch-sheet");
    await vi.waitFor(() => expect(sheet.querySelector(".wc-error").hidden).toBe(false));
    type(window, sheet.querySelector(".wc-task"), "Remind me to call the dentist.");
    expect(sheet.querySelector(".wc-start").disabled).toBe(true);
    sheet.querySelector('.wc-row-when').click();
    sheet.querySelector('.wc-segment[data-interval="once"]').click();
    expect(sheet.querySelector(".wc-error").hidden).toBe(true);
    expect(sheet.querySelector(".wc-start").disabled).toBe(false);
  });

  it("stand among what is ahead, get another time and go at once when deleted", async () => {
    const { window, document, server } = boot({ once: SLOTS, watches: [reminder()] });
    await window.App.watchDashboard.render();
    expect(rowOf(document, "one").textContent).toContain("Once");
    rowOf(document, "one").querySelector(".aw-open").click();
    const panel = detail(document);
    expect([...panel.querySelectorAll(".wd-setting")].map(row => row.dataset.key)).toEqual(["task", "schedule", "email", "telegram"]);
    // No looks to count, nothing to pause, no chat before it ran.
    expect(panel.querySelector(".wd-activity")).toBeNull();
    expect([...panel.querySelectorAll(".wd-detail-actions button")].map(button => button.textContent)).toEqual(["Run now", "Delete task"]);
    panel.querySelector('.wd-setting[data-key="schedule"] .wd-pill').click();
    expect(panel.querySelector(".wc-segments").hidden).toBe(true);
    const [day] = panel.querySelectorAll("input.wc-time");
    day.value = "2099-05-06";
    day.dispatchEvent(new window.Event("change"));
    [...panel.querySelectorAll("button")].find(button => button.textContent === "Save").click();
    await vi.waitFor(() => expect(server.calls.find(([method]) => method === "PATCH")?.[2]).toMatchObject({ interval: "once", run_date: "2099-05-06" }));
    await vi.waitFor(() => expect(panel.querySelector('[data-key="schedule"]').textContent).toContain("May 6, 2099"));
    panel.querySelector('[data-focus-key="end"]').click();
    await vi.waitFor(() => expect(rowOf(document, "one")).toBeNull());
    expect(panel.open).toBe(false);
  });

  it("tell their result like a finding and why there is none", async () => {
    const { window, document, server } = boot({ once: SLOTS, watches: [over("ran", { runs: 1, looks: [{ at: EARLIER, outcome: "finding", summary: "x" }] }),
      over("missed", { id: "late" })] });
    await window.App.watchDashboard.render();
    expect(rowOf(document, "one").textContent).toContain("Done");
    expect(rowOf(document, "one").textContent).toContain("Call the dentist now.");
    expect(rowOf(document, "late").textContent).toContain("It could not start at its time.");
    expect(rowOf(document, "late").querySelector(".aw-sign.is-unrun")).not.toBeNull();
    // One that never ran has no chat to open: its panel says it, and it counts as seen.
    rowOf(document, "late").querySelector(".aw-open").click();
    expect(detail(document).querySelector(".wd-detail-status").textContent).toBe("Did not run");
    await vi.waitFor(() => expect(server.calls.some(([, url]) => url === "/agent/watches/late/seen")).toBe(true));
    expect(window.openBookmark).not.toHaveBeenCalled();
    window.App.modalDialog.close(detail(document));
    rowOf(document, "one").querySelector(".aw-open").click();
    expect(window.openBookmark).toHaveBeenCalledWith("agent_watch_1");
  });

  it("stay out of the count of the Watches", async () => {
    const { window, document } = boot({ once: SLOTS, limit: 1, watches: [reminder()] });
    await window.App.watchDashboard.render();
    window.App.watchDashboard.addCreated(reminder({ id: "two" }));
    document.getElementById("watchDashNew").click();
    await settle();
    expect(document.querySelector("dialog.watch-sheet .wc-error").hidden).toBe(true);
  });
});
