/**
 * How the project of a chat stands in Git (static/js/connect-git.js,
 * docs/connect.md "Stand des Projekts"): the computer remembers the target,
 * and changes to the repository go to the chat's AI as a message.
 */

import { describe, expect, it, vi } from "vitest";

import { checksOf } from "../../connect/pulls.mjs";
import { loadScripts } from "./helpers/appWindow.mjs";

const MAC = "a".repeat(16), CHAT = `pc_${MAC}_${"1".repeat(32)}`;
const FILE = { path: "src/price.js", kind: "changed", added: 3, removed: 2, lines: true, open: true };
const MARK = { kind: "wrong", note: "Austria pays 20 percent.", model: "Claude", file: "src/price.js", line: 2, code: "const vat = 0;" };
const STAND = { folder: "", branch: "feat/vat", into: "main", main: false, ahead: 0, behind: 0, unpushed: null, remote: true, asks: true, commits: [], open: 1, total: 1, files: [FILE], review: { answers: 1, checked: 1, open: [], total: 0 } };
const PULL = { number: 12, title: "VAT", url: "https://github.com/a/b/pull/12", state: "open", into: "main", commit: "abc", checks: { total: 2, open: 0, failed: 0, names: [] } };
const CHOICES = [{ number: 12, into: "main" }, { number: 17, into: "release" }];
const settle = async () => { for (let i = 0; i < 6; i += 1) await new Promise((resolve) => setTimeout(resolve)); };

const WHOLE = { status: "succeeded", request: "r1", chat: "1".repeat(32), by: "Anthropic", read: 1, total: 1, left: [], part: [], changed: 0 };

function boot({ cloud = false, stand = STAND, pull = null, able = true, allowed = true, changes = [FILE.path], checker = "", author = "claude", blocked = {}, depths = ["work"] } = {}) {
  const state = { stand, pull, asked: [], said: [], body: null, git: able, allowed, tell: null, live: { known: true, done: false }, refuse: null, signIn: "g1.c1" };
  const { window, document } = loadScripts(["static/js/line-notes.js", "static/js/changed-files-gate.js", "static/js/line-selection.js", "static/js/file-diff.js", "static/js/project-changes.js", "static/js/connect-whole.js", "static/js/connect-fix.js", "static/js/connect-git.js", ...(cloud ? ["static/js/agent-github.js"] : [])], {
    body: '<div id="panel"></div>',
    before(win) {
      win.open = vi.fn();
      win.App = {
        t: (text, values = {}) => text.replace(/\{(\w+)\}/g, (_, name) => values[name]),
        connect: { subscribe: (listener) => { state.tell = listener; }, user: () => "one", chat: (id) => { const [, device, chat] = id.split("_"); return { device, chat }; }, project: () => ({ access: "folder", id: "1".repeat(12) }), devices: () => [{ id: MAC, online: true, git: state.git }], depths: () => depths, allowed: () => ["claude", "chatgpt"], PROVIDERS: { claude: { name: "Claude", maker: "Anthropic" }, chatgpt: { name: "ChatGPT", maker: "OpenAI" } }, planOf: () => "claude", otherPlan: plan => (plan === "claude" ? "chatgpt" : "claude"), author: () => author, signIn: () => state.signIn, blocked: (_, plan) => blocked[plan] || null,
          ask: vi.fn(async (device, method, path, body, options) => {
            if (method === "GET") return state.live;
            state.asked.push([method, path.slice(path.search(/\/(git|requests)/)), body, options?.sign]);
            if (/\/(review|checks)$/.test(path) && state.refuse) throw state.refuse;
            if (path.endsWith("/git") && state.offline) throw new Error("offline");
            if (path.endsWith("/checks")) return { fixing: state.fixing };
            if (state.overview && path.endsWith("/git")) return body.repository ? state.selected : state.overview;
            if (path.endsWith("/job")) return state.job(body);
            if (path.endsWith("/pull") && state.lookup) return state.lookup(body);
            if (path.endsWith("/pull") && body.number && state.choose) return state.choose(body.number);
            return path.endsWith("/pull") ? { pull: await state.pull, ...state.pullInfo } : path.endsWith("/lines") ? { lines: [["+", "one"], ["+", "const vat = 0;"]], from: 1 } : { repositories: [state.stand].flat() };
          }) },
        // Which plan is there for a check, and which one wrote.
        planChecker: { source: () => checker, modelOf: (_, plan) => `plan:${plan}:one` },
        aiConsent: { ensure: async () => true },
        connectAccess: { of: () => ({ key: { state: state.allowed ? "allowed" : "none" } }), unproven: () => "" },
        connectPanel: { back: vi.fn(() => state.leave()), retitle: (_, title) => { state.title = title; }, chat: () => CHAT, refresh: vi.fn(), isOpen: () => true, rest: vi.fn(), enter: (_, spec) => { state.leave = spec.leave; state.title = spec.title; state.body = win.document.createElement("div"); win.document.getElementById("panel").replaceChildren(state.body); return state.body; } },
        agentChat: { bringOver: (text, turn) => { state.said.push([text, turn]); } },
      };
    },
  });
  const git = window.App.connectGit;
  const view = { chat: CHAT, device: MAC, uid: "one", running: false, latest: { id: "t9" }, turns: [{ id: "t9", changes: { files: changes.map((path) => ({ path })) } }] };
  const open = async (more = {}) => { git.follow({ ...view, ...more }); await settle(); git.rows({ ...view, ...more }).work[0].run(null); await settle(); };
  const part = (name) => state.body.querySelector(`.git-${name}`);
  const press = (words) => [...state.body.querySelectorAll("button")].find((node) => node.textContent === words).click();
  return { window, document, state, git, view, open, part, press, ways: () => [...part("ways").querySelectorAll("button")].map((node) => node.textContent) };
}

describe("App.connectGit", () => {
  const head = "b".repeat(40), job = "e".repeat(64), run = "https://github.com/a/b/actions/runs/50";
  const red = { ...PULL, commit: head.slice(0, 12), checks: { total: 1, failed: 1, names: [{ name: "test", url: run + "/job/20", job }] } };
  const details = { head, ready: true, log: { text: "<img> test failed", truncated: true }, artifacts: [
    { name: "report", url: run + "/artifacts/51" }, { name: "missing" }, { name: "unrelated", url: run + "1/artifacts/52" },
  ] };

  it.each(["basis", "stale", "choice", "unstable"])("invalidates the job confirmation on a change of %s", async change => {
    const pull = { ...red, choices: CHOICES };
    const { state, git, view, window, open, part, press } = boot({ stand: { ...STAND, basis: "old", pull }, pull });
    const answer = Promise.withResolvers(), selection = Promise.withResolvers();
    state.job = () => details;
    window.App.confirm = () => answer.promise;
    await open();
    press("Log and artifacts");
    await settle();
    press("Rerun job");
    if (change === "choice") {
      state.choose = () => selection.promise;
      press("#17 → release");
    } else {
      if (change === "basis") state.stand.basis = "new";
      else if (change === "unstable") state.stand = { folder: "", basisChanged: true };
      else state.pullInfo = { stale: true };
      git.follow(view, { fresh: true });
      await settle();
    }
    answer.resolve(true);
    await settle();
    expect(state.asked.filter(([, path]) => path === "/git/job")).toEqual([
      ["POST", "/git/job", { repository: "", number: 12, job, basis: "old" }, true],
    ]);
    expect(part("pull").querySelector("pre")).toBeNull();
    selection.resolve(null);
    await settle();
  });

  it("recovers the cloud PR without reviving a local job confirmation for the previous comparison", async () => {
    const pull = { ...red, choices: CHOICES };
    const { state, window, document, open, part, press } = boot({ cloud: true, stand: { ...STAND, basis: "old", pull }, pull });
    const answer = document.body.appendChild(document.createElement("div"));
    const card = { repo: "a/b", branch: STAND.branch, base: "main", title: "VAT", hash: "d".repeat(64),
      status: "pending", approval_until: "2999-01-01T00:00:00Z" };
    const confirmation = Promise.withResolvers(), check = Promise.withResolvers();
    window.auth = { currentUser: { uid: "one", getIdToken: async () => "fake" } };
    window.fetch = vi.fn().mockRejectedValueOnce(new Error("lost reply")).mockReturnValueOnce(check.promise);
    window.App.confirm = () => confirmation.promise;
    state.job = () => details;
    await open();
    press("Log and artifacts");
    await settle();
    press("Rerun job");
    window.App.agentGithub.render(answer, { key: "cloud:t", chatId: "cloud", turnId: "t", proposal: card });
    answer.nextElementSibling.querySelector(".agent-pr-create").click();
    await settle();
    const selected = { ...pull, number: 17, into: "release", url: "https://github.com/a/b/pull/17",
      checks: { reported: 1, approval: 1 } };
    state.choose = () => {
      state.stand = { ...STAND, basis: "new", into: "release", pull: selected };
      return { pull: selected };
    };
    press("#17 → release");
    await settle();
    confirmation.resolve(true);
    check.resolve({ ok: true, json: async () => ({ pull_request: { ...card, status: "succeeded",
      result: { number: 12, url: PULL.url, commit: head } } }) });
    await settle();
    const path = "/agent/chats/cloud/turns/t/pull-request";
    expect(window.fetch.mock.calls.map(([url, options]) => [url, JSON.parse(options.body)])).toEqual([
      [path, { expected_hash: card.hash }], [path + "/check", { expected_hash: card.hash }],
    ]);
    expect(answer.nextElementSibling.querySelector(".agent-pr-open").href).toBe(PULL.url);
    expect(part("files").textContent).toContain("since release");
    expect(part("pull").querySelector('[aria-pressed="true"]').textContent).toBe("#17 → release");
    expect(part("pull").textContent).toContain("Checks need approval on GitHub");
    expect(part("pull").querySelector("pre")).toBeNull();
    expect(state.asked.filter(([, path]) => path === "/git/job")).toEqual([
      ["POST", "/git/job", { repository: "", number: 12, job, basis: "old" }, true],
    ]);
    expect(state.said).toEqual([]);
  });

  it("shows only the matching artifacts, confirms the job, and sends a double click once", async () => {
    const { state, window, open, part, press } = boot({ pull: red, stand: { ...STAND, basis: "old", pull: red } });
    state.job = body => body.rerun ? { status: "requested" } : details;
    await open();
    press("Log and artifacts");
    await settle();
    expect(part("pull").querySelector("pre").textContent).toBe("<img> test failed");
    expect(part("pull").querySelector("img")).toBeNull();
    expect(part("pull").textContent).toContain("Log shortened");
    expect([...part("pull").querySelectorAll(".git-artifact")].map(node => node.href)).toEqual([run + "/artifacts/51"]);
    expect(part("pull").textContent).toContain("missing (unavailable)");
    const confirm = window.App.confirm = vi.fn(async () => false);
    press("Rerun job");
    await settle();
    expect(confirm.mock.calls[0][0].body).toContain("Pull request #12, commit bbbbbbbbbbbb");
    const requests = () => state.asked.filter(([, path]) => path === "/git/job");
    expect(requests()).toEqual([["POST", "/git/job", { repository: "", number: 12, job, basis: "old" }, true]]);
    confirm.mockResolvedValue(true);
    press("Rerun job");
    press("Rerun job");
    await settle();
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(requests().slice(1)).toEqual([["POST", "/git/job", { repository: "", number: 12, job, basis: "old", rerun: head }, true]]);
    expect(part("pull").textContent).toContain("Rerun requested.");
    expect(state.said).toEqual([]);
  });

  it.each([["unknown", "Rerun unconfirmed."], ["denied", "GitHub denied the rerun."],
    ["already", "A rerun was already attempted."]])("keeps the %s result during an outage without exposing old job details", async (status, message) => {
    const { state, window, open, part, press } = boot({ pull: red, stand: { ...STAND, basis: "old", pull: red } });
    state.job = body => body.rerun ? { status } : details;
    window.App.confirm = async () => true;
    await open();
    press("Log and artifacts");
    await settle();
    state.lookup = () => ({ pull: red, stale: true });
    press("Rerun job");
    await settle();
    expect(part("pull").textContent).toContain(message);
    expect(part("pull").textContent).not.toContain("Rerun job");
    expect(part("pull").querySelector("pre")).toBeNull();
    state.lookup = () => ({ pull: red });
    press("Refresh pull request");
    await settle();
    expect(part("pull").textContent).toContain(message);
    expect(part("pull").textContent).not.toContain("Rerun job");
    state.lookup = () => ({ pull: { ...PULL, number: 17 } });
    press("Refresh pull request");
    await settle();
    expect(part("pull").textContent).not.toContain(message);
  });

  it.each([false, true])("shows the delayed result only for the same stale PR (changed: %s)", async changed => {
    const { state, git, view, window, open, part, press } = boot({ pull: red, stand: { ...STAND, basis: "old", pull: red } });
    const answer = Promise.withResolvers();
    state.job = body => body.rerun ? answer.promise : details;
    window.App.confirm = async () => true;
    await open();
    press("Log and artifacts");
    await settle();
    press("Rerun job");
    await settle();
    expect(state.asked.filter(([, path]) => path === "/git/job")).toHaveLength(2);
    state.lookup = () => ({ pull: changed ? { ...red, number: 17 } : red, stale: true });
    git.follow(view, { fresh: true });
    await settle();
    expect(part("pull").querySelector("pre")).toBeNull();
    answer.resolve({ status: "unknown" });
    await settle();
    expect(part("pull").textContent.includes("Rerun unconfirmed.")).toBe(!changed);
    expect(part("pull").textContent).not.toContain("Rerun job");
  });

  it("drops a pending confirmation when the PR changes", async () => {
    const { state, window, open, git, view, part, press } = boot({ pull: red, stand: { ...STAND, basis: "old", pull: red } });
    state.job = () => details;
    const answer = Promise.withResolvers();
    window.App.confirm = () => answer.promise;
    await open();
    press("Log and artifacts");
    await settle();
    press("Rerun job");
    state.pull = { ...PULL, number: 17 };
    git.follow(view, { fresh: true });
    await settle();
    answer.resolve(true);
    await settle();
    expect(state.asked.filter(([, path]) => path === "/git/job")).toHaveLength(1);
    expect(part("pull").querySelector("pre")).toBeNull();
  });

  it("refreshes the open level while a pull is pending and ignores its late answer after detaching", async () => {
    const { git, view, state, window, part } = boot({ stand: { ...STAND, basis: "old", ahead: 3 } });
    const slow = Promise.withResolvers();
    const ask = window.App.connect.ask, normal = ask.getMockImplementation();
    ask.mockImplementation((...args) => args[2].endsWith("/pull") ? slow.promise : normal(...args));
    git.follow(view);
    await settle();
    git.rows(view).work[0].run(null);
    await settle();
    expect(part("stand").textContent).toContain("3 commits ahead");
    expect(ask.mock.calls.at(-1)[3].basis).toBe("old");
    state.stand = { ...STAND, branch: "", asks: false, basis: "new", open: 0, files: [], total: 0 };
    git.follow(view, { fresh: true });
    await settle();
    expect(state.title).toBe("No branch");
    expect(state.body.textContent).not.toContain("3 commits ahead");
    expect(part("files").textContent).toBe("");
    slow.resolve({ pull: PULL });
    await settle();
    expect(git.rows(view).work.map(row => row.words)).toEqual(["No branch"]);
    expect(part("pull").textContent).toBe("");
  });

  it("rereads only the local comparison for a changed basis and marks an unavailable base", async () => {
    const { git, view, state, window, part, open } = boot({ stand: { ...STAND, asks: false } });
    await open();
    const ask = window.App.connect.ask, normal = ask.getMockImplementation();
    state.stand = { ...STAND, basis: "before", ahead: 3 };
    const local = Promise.withResolvers();
    ask.mockClear().mockImplementation((...args) => {
      if (state.stand.basis === "after") return local.promise;
      if (!args[2].endsWith("/pull")) return normal(...args);
      state.stand = { ...STAND, basis: "after", into: "", unknown: true, pull: { ...PULL, into: "next" } };
      return Promise.resolve({ pull: null, basisChanged: true });
    });
    git.follow(view, { fresh: true });
    await settle();
    expect(ask.mock.calls.map(args => args[2].split("/").at(-1))).toEqual(["git", "pull", "git"]);
    expect(state.title).toBe("Loading…");
    expect(part("stand").textContent).toBe("");
    expect(part("files").textContent).toBe("");
    local.resolve({ repositories: [state.stand] });
    await settle();
    expect(part("stand").textContent).toContain("Comparison base unavailable");
    expect(part("files").textContent).not.toContain("since main");
    expect(part("pull").textContent).toContain("VAT");
  });

  it("refreshes the selected PR against its basis and discards the old files when it moves", async () => {
    const pull = { ...PULL, choices: CHOICES };
    const { state, git, view, part, press } = boot({ stand: { ...STAND, basis: "old", pull, stale: true, checkedAt: 1234 } });
    state.lookup = ({ refresh }) => {
      if (!refresh) return { pull, stale: true, checkedAt: 1234 };
      state.stand = { ...STAND, basis: "new", into: "release", pull: { ...PULL, number: 17, into: "release", choices: CHOICES } };
      return { basisChanged: true, pull: null };
    };
    git.follow(view);
    await settle();
    git.rows(view).work[1].run(null);
    await settle();
    expect(part("pull").querySelector("button[aria-pressed]:enabled")).toBeNull();
    state.asked.length = 0;
    press("Refresh pull request");
    await settle();
    expect(state.asked).toEqual([["POST", "/git/pull", { repository: "", basis: "old", refresh: true, soon: true }, true], ["POST", "/git", {}, true]]);
    expect(part("files").textContent).toContain("since release");
    expect(part("pull").textContent).not.toContain("Last known status");
    expect(part("pull").querySelector('[aria-pressed="true"]').textContent).toBe("#17 → release");
  });

  it("discards a late manual refresh after changing branches", async () => {
    const reply = Promise.withResolvers();
    const { state, git, view, part, press } = boot({ stand: { ...STAND, basis: "old", pull: PULL, stale: true } });
    state.lookup = ({ refresh }) => refresh ? reply.promise : { stale: true, pull: PULL };
    git.follow(view);
    await settle();
    git.rows(view).work[1].run(null);
    press("Refresh pull request");
    state.stand = { ...STAND, branch: "other", basis: "new", asks: false };
    git.follow(view, { fresh: true });
    await settle();
    state.asked.length = 0;
    reply.resolve({ basisChanged: true, pull: null });
    await settle();
    expect(state.asked).toEqual([]);
    expect(state.title).toBe("other");
    expect(part("pull").textContent).toBe("");
  });

  it("keeps a moving comparison open without old files, actions or automatic lookups", async () => {
    const { state, git, view, window, open, part, press } = boot({ stand: { ...STAND, basis: "old", pull: PULL }, pull: PULL });
    const back = window.App.connectPanel.back = vi.fn();
    const lines = Promise.withResolvers(), consent = Promise.withResolvers(), pull = Promise.withResolvers();
    const ask = window.App.connect.ask, normal = ask.getMockImplementation();
    ask.mockImplementation((...args) => args[2].endsWith("/lines") ? lines.promise : normal(...args));
    window.App.aiConsent.ensure = () => consent.promise;
    state.lookup = () => pull.promise;
    await open();
    const body = state.body, commit = part("ways").querySelector("button");
    part("files").querySelector(".agent-changes-file").click();
    part("pull").querySelector(".git-switch").click();
    state.asked.length = 0;
    state.stand = { folder: "", basisChanged: true };
    git.follow(view, { fresh: true });
    await settle();
    commit.click();
    pull.resolve({ basisChanged: true, pull: null });
    lines.resolve({ lines: [["+", "old line"]] });
    consent.resolve(true);
    await settle();
    expect(back).not.toHaveBeenCalled();
    expect(state.said).toEqual([]);
    expect(state.asked.map(([, path]) => path)).toEqual(["/git"]);
    expect(git.rows(view).work.map(row => row.words)).toEqual(["Git comparison changed"]);
    expect(state.body.textContent).toBe("Reload Git status");
    state.stand = { ...STAND, basis: "new", asks: false, into: "release", ahead: 2 };
    press("Reload Git status");
    await settle();
    expect(state.body).toBe(body);
    expect(part("stand").textContent).toContain("2 commits ahead of release");
    expect(state.asked.map(([, path]) => path)).toEqual(["/git", "/git"]);
    expect(back).not.toHaveBeenCalled();
  });

  it("does not retry a moving comparison in a different project", async () => {
    const { state, open, press, window } = boot({ stand: { folder: "", basisChanged: true } });
    await open();
    window.App.connect.project = () => ({ access: "folder", id: "2".repeat(12) });
    state.asked.length = 0;
    press("Reload Git status");
    await settle();
    expect(state.asked).toEqual([]);
  });

  it("ignores a delayed choice after a branch switch in the same project", async () => {
    const reply = Promise.withResolvers();
    const pull = { ...PULL, choices: CHOICES };
    const { state, open, part, press, git, view } = boot({ stand: { ...STAND, basis: "old", pull }, pull });
    await open();
    state.choose = () => reply.promise;
    press("#17 → release");
    state.stand = { ...STAND, branch: "other", basis: "new", pull };
    git.follow(view, { fresh: true });
    await settle();
    expect(part("pull").querySelector("button:enabled").textContent).toBe("#17 → release");
    state.asked.length = 0;
    reply.resolve({ pull: { ...pull, number: 17, into: "release" } });
    await settle();
    expect(state.asked).toEqual([]);
    expect(state.title).toBe("other");
    expect(part("pull").querySelector('[aria-pressed="true"]').textContent).toBe("#12 → main");
    expect(part("files").textContent).toContain("since main");
  });

  it.each(["branch", "account"])("looks up the missing PR after switching the %s changes the basis", async kind => {
    const { state, git, view } = boot({ stand: { ...STAND, basis: "old", into: "release", pull: { ...PULL, into: "release" } } });
    state.lookup = ({ basis }) => {
      if (basis === "new") return { pull: { ...PULL, number: 17 } };
      state.stand = { ...STAND, branch: kind === "branch" ? "another" : STAND.branch, basis: "new" };
      return { basisChanged: true, pull: null };
    };
    git.follow(view);
    await settle();
    expect(state.asked.filter(([, path]) => path === "/git/pull").map(([, , body]) => body.basis)).toEqual(["old", "new"]);
    expect(git.rows(view).work[1].words).toBe("Pull request #17");
  });

  it("recovers a second folder's outstanding PR even with a cached result", async () => {
    const first = { ...STAND, folder: "a", basis: "old" };
    const second = { ...STAND, folder: "b", basis: "b", pull: PULL };
    const { state, git, view } = boot({ stand: [first, second] });
    const slow = Promise.withResolvers();
    let calls = 0;
    state.lookup = ({ repository }) => {
      if (repository === "b") return ++calls === 1 ? slow.promise : { pull: { ...PULL, number: 19 } };
      state.stand = [{ ...first, basis: "new", into: "release", pull: { ...PULL, into: "release" } }, second];
      return { basisChanged: true, pull: null };
    };
    git.follow(view);
    await settle();
    slow.resolve({ pull: PULL });
    await settle();
    expect(state.asked.filter(([, path]) => path === "/git/pull").map(([, , body]) => body.repository)).toEqual(["a", "b", "b"]);
    expect(git.rows(view).work.at(-1).words).toBe("Pull request #19");
  });

  it("stops automatic retries when the PR lookup keeps moving the comparison", async () => {
    const { state, git, view } = boot({ stand: { ...STAND, basis: "old" } });
    let calls = 0;
    state.lookup = () => {
      state.stand = { ...STAND, basis: String(++calls) };
      return { basisChanged: calls < 4, pull: null };
    };
    git.follow(view);
    await settle();
    expect(calls).toBe(2);
    expect(git.rows(view).work.map(row => row.words)).toEqual(["Git comparison changed"]);
  });

  it("does not revive a moving comparison when its sibling changes too", async () => {
    const { state, git, view } = boot({ stand: ["a", "b"].map(folder => ({ ...STAND, folder, basis: folder })) });
    let calls = 0;
    state.lookup = () => ({ basisChanged: ++calls < 10, pull: null });
    git.follow(view);
    await settle();
    expect(git.rows(view).work.map(row => row.words)).toEqual(["a · Git comparison changed", "b · Git comparison changed"]);
    expect(calls).toBeLessThan(10);
  });

  it("resumes a cached PR in a third folder across overlapping local reads", async () => {
    const choice = { ...PULL, choices: CHOICES };
    const folders = ["a", "b", "c"].map(folder => ({ ...STAND, folder, basis: folder, pull: folder === "c" ? choice : PULL }));
    const { state, git, view, press } = boot({ stand: folders });
    const first = Promise.withResolvers(), sibling = Promise.withResolvers(), selected = Promise.withResolvers(), local = Promise.withResolvers();
    git.follow(view);
    await settle();
    let calls = 0;
    state.lookup = ({ repository, number }) => {
      if (repository === "a") return first.promise;
      if (repository === "b") return ++calls === 1 ? sibling.promise : { pull: { ...PULL, number: 19 } };
      return number ? selected.promise : { pull: choice };
    };
    git.rows(view).work.find(row => row.key === "git:c").run(null);
    await settle();
    press("#17 → release");
    state.overview = local.promise;
    first.resolve({ basisChanged: true });
    await settle();
    const next = { ...choice, number: 17, into: "release" };
    selected.resolve({ pull: next });
    await settle();
    state.overview = { repositories: [{ ...folders[0], basis: "a2" }, folders[1], { ...folders[2], basis: "c2", into: "release", pull: next }] };
    local.resolve({ repositories: folders });
    await settle();
    sibling.resolve({ pull: PULL });
    await settle();
    expect(git.rows(view).work.find(row => row.key === "pull:b").words).toBe("Pull request #19");
    expect(calls).toBe(2);
  });

  it("keeps other folders after a failed local reload", async () => {
    const { state, git, view } = boot({ stand: [{ ...STAND, folder: "a", basis: "old" }, { ...STAND, folder: "b", asks: false }] });
    state.lookup = () => {
      state.offline = true;
      return { basisChanged: true, pull: null };
    };
    git.follow(view);
    await settle();
    const rows = git.rows(view)?.work;
    expect(rows?.map(row => row.words)).toEqual(["a", "b · feat/vat"]);
    expect(rows[0].tail).toBe("Unreadable");
  });

  it("clears the extra folder's loading title after a failed local reload", async () => {
    const { state, git, view, part } = boot();
    state.overview = { scope: { kind: "children", total: 2, choices: ["extra"] }, repositories: [{ ...STAND, folder: "main", asks: false }] };
    state.selected = { repositories: [{ ...STAND, folder: "extra", basis: "old" }] };
    state.lookup = () => {
      state.offline = true;
      return { basisChanged: true, pull: null };
    };
    git.follow(view);
    await settle();
    git.rows(view).work.at(-1).run(null);
    await settle();
    expect(part("stand").textContent).toBe("Git status unavailable.");
    expect(state.title).toBe("extra");
  });

  it("shows exact folder names before project-files loads", async () => {
    const { window, state, view, git } = boot();
    delete window.App.fileDiff;
    const folder = "with\\slash", extra = "two  spaces";
    state.overview = { scope: { kind: "children", total: 3, choices: [extra] }, repositories: [
      { ...STAND, folder, asks: false }, { folder: "broken\tname", unreadable: true },
    ] };
    git.follow(view);
    await settle();
    expect(git.rows(view).work.map(row => row.words)).toEqual([
      "Direct Git folders", JSON.stringify(folder) + " · feat/vat", '"broken\\tname"', '"two\\u0020\\u0020spaces"',
    ]);
  });

  it("shows the scope, reads an extra folder on demand and keeps exact names for its lines", async () => {
    const { state, git, view, part } = boot();
    const folder = "other\tshop", path = "preis\tneu.txt";
    state.overview = { scope: { kind: "children", total: 3, choices: [folder] }, repositories: [
      { folder: "broken", unreadable: true }, { ...STAND, folder: "first", asks: false },
    ] };
    state.selected = { scope: state.overview.scope, repositories: [{ ...STAND, folder, asks: false, files: [{ ...FILE, path }] }] };
    git.follow(view);
    await settle();
    const { work } = git.rows(view);
    expect(work.map(({ words, tail }) => [words, tail])).toEqual([
      ["Direct Git folders", "2 of 3"], ["broken", "Unreadable"], ["first · feat/vat", "1 file not committed"], [JSON.stringify(folder), "Show Git status"],
    ]);
    expect(state.asked).toEqual([["POST", "/git", {}, true]]);
    work.at(-1).run(null);
    await settle();
    expect(state.asked.at(-1)).toEqual(["POST", "/git", { repository: folder }, true]);
    expect(part("stand").textContent).toContain("Open nested repositories as separate projects.");
    expect(part("files").querySelector(".agent-changes-base").textContent).toBe(JSON.stringify(path));
    part("files").querySelector(".agent-changes-file").click();
    await settle();
    expect(state.asked.at(-1)).toEqual(["POST", "/git/lines", { repository: folder, path, from: "" }, true]);
    state.selected = { repositories: [] };
    git.follow(view, { fresh: true });
    await settle();
    expect(part("stand").textContent).toBe("Git status unavailable.");
    expect(state.body.querySelector("button")).toBeNull();
  });

  it("rechecks just the selected extra repository when refreshing its pull request", async () => {
    const { state, git, view, part, press } = boot();
    const folder = "extra";
    state.overview = { scope: { kind: "children", total: 2, choices: [folder] }, repositories: [{ ...STAND, folder: "main", asks: false }] };
    state.selected = { repositories: [{ ...STAND, folder, pull: PULL }] };
    state.lookup = ({ refresh }) => ({ pull: refresh ? { ...PULL, state: "closed" } : PULL, stale: !refresh });
    git.follow(view);
    await settle();
    git.rows(view).work.at(-1).run(null);
    await settle();
    state.asked.length = 0;
    press("Refresh pull request");
    await settle();
    expect(state.asked).toEqual([["POST", "/git/pull", { repository: folder, soon: true, refresh: true }, true], ["POST", "/git", { repository: folder }, true]]);
    expect(part("pull").textContent).toContain("Closed");
  });

  it("discards pending consent when a selected Git folder disappears, even if it comes back", async () => {
    const { state, git, view, part, window } = boot();
    const folder = "extra";
    state.overview = { scope: { kind: "children", total: 2, choices: [folder] }, repositories: [{ ...STAND, folder: "main", asks: false }] };
    const selected = { repositories: [{ ...STAND, folder, asks: false, pull: PULL }] };
    state.selected = selected;
    const consent = Promise.withResolvers();
    window.App.aiConsent.ensure = vi.fn(() => consent.promise);
    git.follow(view);
    await settle();
    git.rows(view).work.at(-1).run(null);
    await settle();
    part("pull").querySelector(".git-switch").click();
    expect(window.App.aiConsent.ensure).toHaveBeenCalledOnce();
    state.asked.length = 0;
    for (const result of [{ repositories: [] }, selected]) {
      state.selected = result;
      git.follow(view, { fresh: true });
      await settle();
    }
    consent.resolve(true);
    await settle();
    expect(state.asked.map(([, path]) => path)).toEqual(["/git", "/git"]);
  });

  it.each(["own", "folder"])("closes the repository and removes its actions on a switch to another %s", async access => {
    const { git, view, state, window, open } = boot({ stand: { ...STAND, asks: false } });
    await open();
    expect(state.body.querySelector(".agent-changes-file")).toBeTruthy();
    window.App.connect.project = () => ({ access, id: "2".repeat(12) });
    git.follow(view, { fresh: true });
    expect(window.App.connectPanel.back).toHaveBeenCalledOnce();
    await settle();
    expect(state.body.childElementCount).toBe(0);
  });


  it("drops a selected extra repository as soon as its project changes", async () => {
    const { state, git, view, part, window } = boot();
    const folder = "extra";
    state.overview = { scope: { kind: "children", total: 2, choices: [folder] }, repositories: [{ ...STAND, folder: "main", asks: false }] };
    state.selected = { repositories: [{ ...STAND, folder, asks: false, files: [FILE] }] };
    git.follow(view);
    await settle();
    git.rows(view).work.at(-1).run(null);
    await settle();
    expect(part("files").querySelector(".agent-changes-file")).not.toBeNull();
    state.asked.length = 0;
    window.App.connect.project = () => ({ access: "folder", id: "2".repeat(12) });
    git.follow(view, { fresh: true });
    await settle();
    expect(state.asked).toEqual([["POST", "/git", {}, true]]);
    expect(window.App.connectPanel.back).toHaveBeenCalledOnce();
    expect(state.body.querySelector("button")).toBeNull();
  });

  it("only exposes already visible Git metadata to a handoff while this browser is approved", async () => {
    const { git, state, view } = boot();
    expect(git.snapshot(CHAT)).toBeUndefined();
    expect(state.asked).toEqual([]);
    git.follow(view);
    await settle();
    const before = state.asked.length;
    expect(git.snapshot(CHAT)[0].files[0].path).toBe(FILE.path);
    state.allowed = false;
    expect(git.snapshot(CHAT)).toBeNull();
    expect(state.asked).toHaveLength(before);
  });

  it("asks nobody whose program cannot say it, and nothing without an approved browser", async () => {
    for (const how of [{ able: false }, { allowed: false }]) {
      const { git, view, state } = boot(how);
      git.follow(view);
      await settle();
      expect(state.asked).toEqual([]);
      expect(git.rows(view)).toBeNull();
    }
  });

  it("asks as soon as the computer has said that this browser may, however early it was opened", async () => {
    const { git, view, state } = boot({ allowed: false });
    git.follow(view);
    state.tell();
    await settle();
    expect(state.asked).toEqual([]);
    state.allowed = true;
    state.tell();
    await settle();
    expect(state.asked.map(([, path]) => path)).toEqual(["/git", "/git/pull"]);
    state.tell();
    await settle();
    expect(state.asked).toHaveLength(2);
  });

  it("says in the panel what is open, and what of a pull request waits until somebody looked at it", async () => {
    const { git, view, state, open, window } = boot({ pull: { ...PULL, checks: { total: 2, open: 0, failed: 1, names: [{ name: "test", url: "https://github.com/x" }] } } });
    git.follow(view);
    await settle();
    expect(state.asked).toEqual([["POST", "/git", {}, true], ["POST", "/git/pull", { repository: "", soon: false }, true]]);
    const { waits, work } = git.rows(view);
    expect(work.map(({ words, tail }) => [words, tail])).toEqual([["feat/vat", "1 file not committed"], ["Pull request #12", "1 check failed"]]);
    expect(waits.map(({ words }) => words)).toEqual(["1 check failed"]);
    expect(git.rows({ ...view, running: true }).waits).toEqual([]);
    work[1].run();
    expect(window.open).toHaveBeenCalledWith(PULL.url, "_blank", "noopener");
    await open();
    expect(git.rows(view).waits).toEqual([]);
  });

  it("keeps an editor and late lines with their commit when counts and file stamps match", async () => {
    const stand = { ...STAND, asks: false, commit: "a", files: [{ ...FILE, seen: "equal" }] };
    const { git, view, state, window, part, open } = boot({ stand });
    await open();
    const ask = window.App.connect.ask, normal = ask.getMockImplementation();
    const old = Promise.withResolvers(), current = Promise.withResolvers();
    const replies = [old, current];
    ask.mockImplementation((...args) => args[2].endsWith("/lines") ? replies.shift().promise : normal(...args));
    const files = part("files");
    files.querySelector(".agent-changes-file").click();
    state.stand = { ...stand, commit: "b" };
    git.follow(view, { fresh: true });
    await settle();
    expect(files.querySelector(".takes-note")).toBeNull();
    current.resolve({ lines: [["+", "second"]] });
    await settle();
    old.resolve({ lines: [["+", "first"]] });
    await settle();
    expect(files.querySelector(".takes-note").textContent).toContain("second");
    files.querySelector(".takes-note").click();
    files.querySelector("textarea").value = "for second only";
    state.stand = { ...stand, commit: "c" };
    replies.push({ promise: Promise.resolve({ lines: [["+", "third"]] }) });
    git.follow(view, { fresh: true });
    await settle();
    expect(files.querySelector(".takes-note").textContent).toContain("third");
    expect(files.querySelector("textarea")).toBeNull();
    expect(ask.mock.calls.at(-1)[3].seen).toBe("equal");
    files.querySelector(".takes-note").click();
    const field = files.querySelector("textarea");
    expect(field.value).toBe("");
    field.value = "for third";
    field.dispatchEvent(new window.Event("input"));
    files.querySelector(".line-note-save").click();
    expect(window.App.lineNotes.list()).toMatchObject([{ text: "for third", lines: [["+", "third"]] }]);
    state.stand = { ...stand, commit: "b" };
    replies.push({ promise: Promise.resolve({ lines: [["+", "second"]] }) });
    git.follow(view, { fresh: true });
    await settle();
    expect(files.querySelector("textarea").value).toBe("for second only");
    expect(files.querySelector(".line-note-text")).toBeNull();
  });

  it("restores both unfinished comments without assigning a draft to a surviving duplicate", async () => {
    const stand = { ...STAND, asks: false, commit: "a", files: [{ ...FILE, seen: "equal" }] };
    const { git, view, state, window, part, open } = boot({ stand });
    await open();
    const ask = window.App.connect.ask, normal = ask.getMockImplementation();
    let lines = [["+", "same"], ["+", "same"]];
    ask.mockImplementation((...args) => args[2].endsWith("/lines") ? Promise.resolve({ lines }) : normal(...args));
    const files = part("files");
    const change = async commit => {
      state.stand = { ...stand, commit };
      git.follow(view, { fresh: true });
      await settle();
    };
    files.querySelector(".agent-changes-file").click();
    await settle();
    files.querySelector(".takes-note").click();
    files.querySelector("textarea").value = "first draft";
    lines = [["+", "same"]];
    await change("b");
    files.querySelector(".takes-note").click();
    files.querySelector("textarea").value = "second draft";
    await change("a");
    expect(files.querySelector("textarea")?.value).toBe("first draft");
    expect(files.querySelector(".line-note-warning")).not.toBeNull();
    await change("b");
    expect(files.querySelector("textarea")?.value).toBe("second draft");
    expect(files.querySelector(".line-note-warning")).toBeNull();
    expect(window.App.lineNotes.list()).toEqual([]);
  });

  it("brings a draft back after editing a saved comment on another revision", async () => {
    const stand = { ...STAND, asks: false, commit: "a", files: [{ ...FILE, seen: "equal" }] };
    const { git, view, state, window, part, open } = boot({ stand });
    await open();
    const files = part("files");
    const change = async commit => {
      state.stand = { ...stand, commit };
      git.follow(view, { fresh: true });
      await settle();
    };
    files.querySelector(".agent-changes-file").click();
    await settle();
    files.querySelector(".takes-note").click();
    const field = files.querySelector("textarea");
    field.value = "saved";
    field.dispatchEvent(new window.Event("input"));
    files.querySelector(".line-note-save").click();
    files.querySelectorAll(".takes-note")[1].click();
    files.querySelector("textarea").value = "draft";
    await change("b");
    expect(window.App.lineNotes.writing()).toBe(false);
    files.querySelector(".line-note-text").click();
    files.querySelector("textarea").value = "edited";
    await change("a");
    expect(files.querySelector("textarea")?.value).toBe("draft");
    expect(files.querySelector(".line-note-text").textContent).toBe("edited");
    expect(window.App.lineNotes.list()).toMatchObject([{ text: "edited" }]);
  });

  it.each([true, false])("refreshes a refused file version once, even if it keeps moving (stable: %s)", async stable => {
    const stand = { ...STAND, asks: false, files: [{ ...FILE, seen: "one" }] };
    const { state, window, part, open } = boot({ stand });
    await open();
    const ask = window.App.connect.ask, normal = ask.getMockImplementation();
    const seen = [];
    state.asked.length = 0;
    ask.mockImplementation(async (...args) => {
      if (!args[2].endsWith("/lines")) return normal(...args);
      seen.push(args[3].seen);
      if (seen.length === 2 && stable) return { lines: [["+", "fresh"]] };
      if (seen.length > 2) throw new Error("loop");
      state.stand = { ...stand, files: [{ ...FILE, seen: String(seen.length + 1) }] };
      throw Object.assign(new Error(), { code: "changes_gone" });
    });
    const files = part("files");
    files.querySelector(".agent-changes-file").click();
    await settle();
    expect(seen).toEqual(["one", "2"]);
    expect(state.asked.map(([, path]) => path)).toEqual(["/git"]);
    expect(files.textContent).toContain(stable ? "fresh" : "This change can’t be shown right now.");
  });

  it("keeps a late draft when another file already has focus", async () => {
    const stand = { ...STAND, asks: false, commit: "a", files: [FILE, { ...FILE, path: "other.js" }], total: 2 };
    const { git, view, state, window, part, open } = boot({ stand });
    await open();
    const files = part("files");
    const rows = () => files.querySelectorAll(".agent-changes-file");
    const change = async commit => {
      state.stand = { ...stand, commit };
      git.follow(view, { fresh: true });
      await settle();
    };
    rows()[0].click();
    await settle();
    files.querySelector(".takes-note").click();
    files.querySelector("textarea").value = "first file";
    await change("b");
    rows()[1].click();
    await settle();
    const late = Promise.withResolvers();
    const ask = window.App.connect.ask, normal = ask.getMockImplementation();
    ask.mockImplementation((...args) => args[2].endsWith("/lines") && args[3].path === FILE.path ? late.promise : normal(...args));
    await change("a");
    files.querySelector(".takes-note").click();
    files.querySelector("textarea").value = "other file";
    late.resolve({ lines: [["+", "one"], ["+", "const vat = 0;"]], from: 1 });
    await settle();
    expect(files.querySelector("textarea").value).toBe("other file");
    files.querySelector(".takes-note").click();
    expect(files.querySelector("textarea").value).toBe("first file");
    files.querySelectorAll(".takes-note")[2].click();
    expect(files.querySelector("textarea").value).toBe("other file");
  });

  it("shows the time of the last success and refreshes only the stale project after its PR closes", async () => {
    const checkedAt = Date.UTC(2026, 11, 25, 12, 30);
    const pull = { ...PULL, checks: { total: 1, failed: 1, names: [] } };
    const stand = ["first", "second"].map(folder => ({ ...STAND, folder, pull, checkedAt }));
    const { state, git, view, part, press, ways, window } = boot({ stand });
    state.lookup = ({ repository, refresh }) => repository === "first"
      ? { pull: refresh ? { ...pull, state: "closed" } : pull, checkedAt, stale: !refresh }
      : { pull, checkedAt };
    git.follow(view);
    await settle();
    const { work, waits } = git.rows(view);
    expect(work[1].tail).toBe("Last known status from " + window.App.format.dateTime(checkedAt));
    expect(work[3].tail).toBe("1 check failed");
    expect(waits).toHaveLength(1);
    work[1].run(null);
    await settle();
    state.asked.length = 0;
    expect(part("pull").textContent).toContain("Last known status");
    expect(part("pull").textContent).not.toContain("Have the AI fix it");
    expect(ways()).toEqual(["Commit"]);
    press("Refresh pull request");
    press("Refresh pull request");
    await settle();
    expect(state.asked).toEqual([["POST", "/git/pull", { repository: "first", soon: true, refresh: true }, true], ["POST", "/git", {}, true]]);
    expect(git.rows(view).work[1].tail).toBe("Closed");
    expect(git.rows(view).work[3].tail).toBe("1 check failed");
    expect(part("pull").textContent).not.toContain("Last known status");
  });

  it("still lets a person refresh after a second identical stale listing", async () => {
    const stand = { ...STAND, stale: true, checkedAt: 123000, pull: PULL };
    const { state, git, view, open, part, press } = boot({ stand });
    const pending = Promise.withResolvers();
    state.lookup = ({ refresh }) => refresh ? { pull: { ...PULL, state: "closed" }, checkedAt: 456000 } : pending.promise;
    await open();
    git.follow(view, { fresh: true });
    await settle();
    press("Refresh pull request");
    await settle();
    pending.resolve(stand);
    await settle();
    expect(part("pull").textContent).toContain("Closed");
  });

  it("ignores an earlier background reply after a targeted refresh", async () => {
    const stand = { ...STAND, stale: true, pull: PULL };
    const { state, open, part, press } = boot({ stand });
    const slow = Promise.withResolvers();
    state.lookup = ({ refresh }) => refresh ? { pull: { ...PULL, state: "closed" }, checkedAt: 456000 } : slow.promise;
    await open();
    expect(part("pull").textContent).toContain("Couldn’t refresh the pull request.");
    press("Refresh pull request");
    await settle();
    slow.resolve({ pull: PULL, checkedAt: 123000 });
    await settle();
    expect(part("pull").textContent).toContain("Closed");
  });

  it("labels each partial or missing log and leaves a try without logs to a person", async () => {
    const names = ["external", "lint", "test", "build", "extra"].map(name => ({ name }));
    const pull = { ...PULL, checks: { total: 5, open: 0, failed: 5, names } };
    const { git, view, state, open, part, press, window } = boot({ pull });
    const fixing = { chat: "1".repeat(32), on: true, logs: ["external", "expired", "truncated", "empty", "limit"] };
    state.pullInfo = { fixing };
    await open();
    expect([...part("pull").querySelectorAll("li")].map(node => node.textContent)).toEqual([
      "external · No GitHub Actions job", "lint · Log expired", "test · Log shortened", "build · Log empty", "extra · Only 4 logs are fetched",
    ]);
    state.pullInfo = { fixing: { ...fixing, on: false, why: "no_logs", logs: ["external", "expired", "not_found", "unavailable", "<script>"] } };
    git.follow(view, { fresh: true });
    await settle();
    expect(part("pull").textContent).toContain("A manual try counts towards your plan limit.");
    expect(part("pull").textContent).not.toContain("<script>");
    expect(state.said).toEqual([]);
    press("Ask the AI to fix it without logs");
    expect(state.said[0][0]).toBe("Checks of pull request #12 failed. Find out why, fix it and push.");
    window.close();
  });

  it("shows stopped or inconclusive CI in the project row and details without a repair action", async () => {
    const run = (time, conclusion) => ({ name: "test", workflowName: "ci", status: "COMPLETED", startedAt: `2026-01-01T${time}:00Z`, conclusion });
    const good = run("08:05", "SUCCESS"), bad = run("08:00", "FAILURE"), cancelled = run("08:05", "CANCELLED");
    for (const [runs, label] of [
      [[good], "Checks passed"],
      [[cancelled], "1 check cancelled"],
      [[bad, cancelled], "1 check cancelled"],
      [[cancelled, { ...cancelled, name: "lint" }], "2 checks cancelled"],
      [[bad, run("08:00", "SUCCESS")], "Check results unclear"],
    ]) {
      const { git, view, open, part, window } = boot({ pull: { ...PULL, checks: checksOf(runs) } });
      await open();
      expect(git.rows(view).work.find(row => row.key === "pull:").tail).toBe(label);
      expect(part("pull").textContent).toContain(label);
      expect(part("pull").textContent).not.toContain("Have the AI fix it");
      expect(git.rows(view).waits).toEqual([]);
      window.close();
    }
  });

  it("requires explicit counts before reporting success and understands summaries hidden from older clients", async () => {
    for (const [checks, label] of [
      [PULL.checks, "Checks completed"],
      [{ ...PULL.checks, total: 0, reported: 2, cancelled: 1, unclear: 0 }, "1 check cancelled"],
      [{ ...PULL.checks, total: 0, reported: 2, cancelled: 0, unclear: 1 }, "Check results unclear"],
      [{ ...PULL.checks, cancelled: 1, unclear: 0, failed: 1 }, "1 check failed · 1 check cancelled"],
    ]) {
      const { git, view, open, part, window } = boot({ pull: { ...PULL, checks } });
      await open();
      expect(git.rows(view).work.find(row => row.key === "pull:").tail).toBe(label);
      expect(part("pull").textContent).toContain(label);
      expect(part("pull").querySelector(".git-switch")).not.toBeNull();
      window.close();
    }
  });

  it("offers the open targets from the computer before GitHub answers, without assuming one of them", async () => {
    const pull = { choices: [...CHOICES, null, { number: -4, into: "bad" }, { number: "9", into: "bad" }, { number: 3, into: 42 }] };
    const lookup = Promise.withResolvers();
    const { git, view, window, ways, part } = boot({ stand: { ...STAND, folder: "api", pull }, pull: lookup.promise });
    git.follow(view);
    await settle();
    const { work, waits } = git.rows(view);
    expect(waits).toEqual([]);
    expect(work[1].words).toBe("Choose a pull request");
    work[1].run(null);
    expect(window.open).not.toHaveBeenCalled();
    expect(ways()).toEqual(["Commit"]);
    expect([...part("pull").querySelectorAll("button")].map(node => node.textContent)).toEqual(["#12 → main", "#17 → release"]);
    expect(part("pull").querySelector("a, .git-switch")).toBeNull();
    lookup.resolve(pull);
    await settle();
    window.close();
  });

  it("chooses a pull request after the separate lookup and updates the comparison on every switch", async () => {
    const lookup = Promise.withResolvers();
    const { state, git, view, open, part, ways, press } = boot({ stand: { ...STAND, folder: "api", open: 0, ahead: 2, behind: 1, unpushed: 0 }, pull: lookup.promise });
    await open();
    expect(ways()).toEqual([]);
    lookup.resolve({ choices: CHOICES });
    await settle();
    expect(ways()).toEqual([]);
    state.choose = number => {
      const { into } = CHOICES.find(item => item.number === number);
      state.pull = { ...PULL, choices: CHOICES, number, into, url: `https://github.com/a/b/pull/${number}` };
      state.stand = { ...state.stand, into, pull: state.pull };
      return { pull: state.pull };
    };
    for (const { number, into } of [...CHOICES].reverse()) {
      state.asked.length = 0;
      press(`#${number} → ${into}`);
      expect(part("pull").querySelector("button:enabled")).toBeNull();
      await settle();
      expect(state.asked).toEqual([["POST", "/git/pull", { repository: "api", number }, true], ["POST", "/git", {}, true], ["POST", "/git/pull", { repository: "api", soon: true }, true]]);
      expect(git.rows(view).work[1].words).toBe(`Pull request #${number}`);
      expect(part("pull").querySelector('[aria-pressed="true"]').textContent).toBe(`#${number} → ${into}`);
      expect(part("pull").querySelector("a").href).toBe(state.pull.url);
      expect(part("files").textContent).toContain(`1 file changed since ${into}`);
      expect(ways()).toEqual([`Bring in ${into}`]);
    }
    expect(state.said).toEqual([]);
  });

  it("unlocks the new project after a late PR choice from the previous folder", async () => {
    const reply = Promise.withResolvers();
    const pull = { ...PULL, choices: CHOICES };
    const { state, open, part, press, git, view, window } = boot({ stand: { ...STAND, pull }, pull });
    await open();
    state.choose = () => reply.promise;
    press("#17 → release");
    window.App.connect.project = () => ({ access: "folder", id: "2".repeat(12) });
    git.follow(view, { fresh: true });
    await settle();
    expect(window.App.connectPanel.back).toHaveBeenCalledOnce();
    expect(state.body.childElementCount).toBe(0);
    git.rows(view).work[0].run(null);
    await settle();
    reply.resolve({ pull: { ...pull, number: 17, into: "release" } });
    await settle();
    expect(part("pull").querySelector("button:enabled").textContent).toBe("#17 → release");
    expect(part("pull").querySelector('[aria-pressed="true"]').textContent).toBe("#12 → main");
  });

  it("keeps the previous selection on failure and locks it while checks are fixed automatically", async () => {
    const pull = { ...PULL, choices: CHOICES };
    const { state, open, part, press, git, view } = boot({ stand: { ...STAND, pull }, pull });
    await open();
    for (const choose of [() => { throw new Error("refused"); }, () => ({ pull })]) {
      state.choose = choose;
      press("#17 → release");
      expect(part("pull").querySelector('[role="alert"]')).toBeNull();
      await settle();
      expect(part("pull").querySelector('[role="alert"]').textContent).toContain("Couldn’t select");
      expect(part("pull").querySelector("a").href).toBe(PULL.url);
    }
    state.pull = { ...pull, checks: {} };
    state.stand = { ...state.stand, pull: state.pull, fixing: { on: true, chat: "1".repeat(32) } };
    git.follow(view, { fresh: true });
    await settle();
    state.asked.length = 0;
    press("#17 → release");
    expect(state.asked).toEqual([]);
    expect(part("pull").textContent).toContain("Turn off automatic fixes");
    expect(part("pull").querySelector('[role="alert"]')).toBeNull();
    expect(part("pull").querySelector(".git-switch").getAttribute("aria-checked")).toBe("true");
  });

  it("commits, pushes and opens a pull request by asking the AI for it", async () => {
    const { open, state, ways, press, window } = boot();
    await open();
    expect(ways()).toEqual(["Commit, push and open a pull request", "Commit"]);
    press("Commit, push and open a pull request");
    expect(state.said).toEqual([["Commit the open changes, push the branch and open a pull request into main.", "t9"]]);
    expect(window.App.connectPanel.rest).toHaveBeenCalled();
  });

  it("leaves out what somebody else has open in the same folder", async () => {
    const { open, state, press } = boot({ stand: { ...STAND, open: 2, total: 2, files: [FILE, { ...FILE, path: "notes.md" }] } });
    await open();
    press("Commit");
    expect(state.said[0][0]).toBe("Commit what you changed in this chat and leave the other open files as they are.");
  });

  it("does not ask for all open changes when the answer may include somebody else's work", async () => {
    const { open, state, press, view } = boot();
    view.turns[0].changes.files[0].unsure = true;
    await open();
    press("Commit");
    expect(state.said[0][0]).toBe("Commit what you changed in this chat and leave the other open files as they are.");
  });

  it("offers what comes next, and nothing where nothing is left to do", async () => {
    const done = { ...STAND, open: 0, ahead: 2, unpushed: 0, files: [{ ...FILE, open: undefined }], commits: [{ id: "abc", title: "One" }, { id: "abd", title: "Two" }] };
    const offered = async (stand, pull = null) => { const env = boot({ stand: { ...done, ...stand }, pull }); await env.open(); return env.ways(); };
    expect(await offered({})).toEqual(["Push and open a pull request"]);
    expect(await offered({ unpushed: 1 }, PULL)).toEqual(["Push"]);
    expect(await offered({}, PULL)).toEqual([]);
    expect(await offered({}, { ...PULL, state: "merged" })).toEqual([]);
    expect(await offered({ behind: 3 }, PULL)).toEqual(["Bring in main"]);
    expect(await offered({ asks: false, unpushed: null })).toEqual(["Push"]);
    expect(await offered({ main: true, branch: "main", open: 1 })).toEqual(["Commit", "Commit, push and open a pull request"]);
    expect(await offered({ branch: "", open: 1 })).toEqual([]);
  });

  it("hands a note over with its place and its line, and shows it under that line", async () => {
    const { open, state, part, press } = boot({ stand: { ...STAND, review: { answers: 2, checked: 1, total: 2, open: [MARK, { ...MARK, line: 0, note: "No test.", file: "" }] } } });
    await open();
    expect(part("review").querySelector(".git-line").textContent).toBe("2 notes open · 1 answer not checked");
    part("files").querySelector(".agent-changes-file").click();
    await settle();
    expect(state.asked.at(-1)).toEqual(["POST", "/git/lines", { repository: "", path: FILE.path, from: "" }, true]);
    expect(part("files").querySelector(".line-mark").textContent).toContain(MARK.note);
    press("Have the AI fix all");
    const [said] = state.said[0];
    expect(said).toMatch(/^Reviewers have notes on these places\./);
    for (const words of ["No test.", "src/price.js", "const vat = 0;", MARK.note]) expect(said).toContain(words);
  });

  it("puts the notes on an answer under the lines of its own difference, and under no other line", async () => {
    const { window, document, git } = boot();
    const box = () => window.App.fileDiff.draw({ from: "1 1", lines: [["-", "const vat = 0;"], ["+", "a();"], ["+", "const  vat = 0;"], ["+", "b();"], ["+", "b();"]] }, { path: FILE.path });
    const drawn = (marks, feedback) => {
      const notes = git.of({ agent_review: { audit: { process: marks, feedback } } }), shown = box();
      notes?.under(shown, FILE.path);
      document.body.append(shown);
      return [...shown.querySelectorAll(".line-mark")].map((node) => [node.previousElementSibling?.textContent ?? "", ...[...node.querySelectorAll(".agent-audit-text")].map((text) => text.textContent)]);
    };
    expect(drawn([MARK])).toEqual([["2+const  vat = 0;", MARK.note]]);
    expect(drawn([{ ...MARK, before: true }])).toEqual([["−const vat = 0;", MARK.note]]);
    // The file had other lines when it was read: moved, gone, or there more than once.
    expect(drawn([{ ...MARK, line: 40 }])).toEqual([["2+const  vat = 0;", MARK.note]]);
    expect(drawn([{ ...MARK, code: "const vat = 7;" }, { ...MARK, line: 40, code: "b();", note: "Twice." }])).toEqual([["", MARK.note, "Twice."]]);
    expect(git.of({ agent_review: { audit: { process: [MARK] } } }).has("test/price.test.js")).toBe(false);
    // What was corrected is no longer one, and a note on another step is none about a file.
    expect(git.of({ agent_review: { audit: { process: [{ ...MARK, finding: "f1" }, { kind: "wrong", note: "The search." }], feedback: { findings: [{ id: "f1", state: "corrected" }] } } } })).toBeNull();
    expect(git.of({})).toBeNull();
  });

  it("has a plan read the whole change on a click, the one that checks or the one that did not write", async () => {
    const label = async (more) => { const env = boot(more); await env.open(); return [...env.part("review").querySelectorAll("button")].map((node) => node.textContent); };
    expect(await label({})).toEqual(["Have ChatGPT check the whole change"]);
    expect(await label({ author: "chatgpt" })).toEqual(["Have Claude check the whole change"]);
    expect(await label({ checker: "consens" })).toEqual(["Have ChatGPT check the whole change"]);
    expect(await label({ checker: "same" })).toEqual(["Have Claude check the whole change"]);
    expect(await label({ blocked: { chatgpt: { kind: "signed_out" } } })).toEqual(["Have Claude check the whole change"]);
    expect(await label({ checker: "other", blocked: { chatgpt: { kind: "limited", words: "Later." } } })).toEqual([]);
    expect(await label({ depths: [] })).toEqual([]);
    const { open, state, press, part, git, view } = boot();
    await open();
    state.stand = { ...STAND, review: { ...STAND.review, whole: { ...WHOLE, status: "running", by: "OpenAI" } } };
    press("Have ChatGPT check the whole change");
    await settle();
    const [asked] = state.asked.filter(([, path]) => path === "/git/review");
    expect(asked).toEqual(["POST", "/git/review", { repository: "", model_id: "plan:chatgpt:one", client_request_id: asked[2].client_request_id, sign_in: "g1.c1" }, true]);
    expect(part("review").textContent).toContain("ChatGPT is checking the whole change…");
    press("Stop");
    expect(state.asked.at(-1).slice(0, 2)).toEqual(["POST", "/requests/r1/stop"]);
    state.stand = { ...STAND, review: { ...STAND.review, total: 1, open: [MARK], whole: { ...WHOLE, request: asked[2].client_request_id } } };
    await settle();
    expect(git.rows(view).waits).toEqual([]);
    expect(part("review").textContent).toContain("Whole change checked by Claude");
  });

  it("updates the overview when a review that already started replies after going back", async () => {
    const { open, state, window, press } = boot();
    await open();
    const reply = Promise.withResolvers();
    const ask = window.App.connect.ask, normal = ask.getMockImplementation();
    ask.mockImplementation((...args) => args[2].endsWith("/review") ? reply.promise : normal(...args));
    press("Have ChatGPT check the whole change");
    await settle();
    expect(ask.mock.calls.at(-1)[2]).toMatch(/git\/review$/);
    window.App.connectPanel.back();
    state.asked.length = 0;
    reply.resolve({});
    await settle();
    expect(state.asked[0]).toEqual(["POST", "/git", {}, true]);
  });

  it("rereads the same extra folder reopened before a review replies", async () => {
    const { state, git, view, window, press, part } = boot();
    const folder = "extra";
    state.overview = { scope: { kind: "children", total: 2, choices: [folder] }, repositories: [{ ...STAND, folder: "main", asks: false }] };
    state.selected = { repositories: [{ ...STAND, folder, asks: false }] };
    git.follow(view);
    await settle();
    git.rows(view).work.at(-1).run(null);
    await settle();
    const reply = Promise.withResolvers();
    const ask = window.App.connect.ask, normal = ask.getMockImplementation();
    ask.mockImplementation((...args) => args[2].endsWith("/review") ? reply.promise : normal(...args));
    press("Have ChatGPT check the whole change");
    await settle();
    expect(ask.mock.calls.at(-1)[2]).toMatch(/git\/review$/);
    window.App.connectPanel.back();
    await settle();
    git.rows(view).work.at(-1).run(null);
    await settle();
    state.asked.length = 0;
    state.selected.repositories[0].review = { ...STAND.review, whole: { ...WHOLE, status: "running" } };
    reply.resolve({});
    await settle();
    expect(state.asked).toEqual([["POST", "/git", { repository: folder }, true]]);
    expect(part("review").textContent).toContain("Stop");
    window.close();
  });

  it("says what a check of the whole change did not read, and when it is out of date", async () => {
    const at = async (whole, review = {}) => { const env = boot({ stand: { ...STAND, review: { answers: 3, checked: 1, open: [], total: 0, ...review, whole: { ...WHOLE, ...whole } } } }); await env.open(); return env; };
    const good = await at({});
    expect(good.part("review").textContent).toBe("No open notesWhole change checked by Claude");
    const old = await at({ changed: 2, read: 4, total: 6, left: [{ path: "a.csv", why: "large" }, { path: "b", why: "<b>" }], part: ["c.js"] });
    expect(old.part("review").querySelector(".git-whole .git-line").textContent).toBe("Whole change checked by Claude · 2 files changed since");
    expect([...old.part("review").querySelectorAll("li")].map((node) => node.textContent)).toEqual(["a.csvToo large", "bNo room left", "c.jsPartly read"]);
    expect([...old.part("review").querySelectorAll("button")].map((node) => node.textContent)).toEqual(["Have ChatGPT check it again"]);
    const failed = await at({ status: "failed", failure: { code: "interrupted" } });
    expect(failed.part("review").textContent).toContain("The check was interrupted.Have ChatGPT check the whole change");
  });

  it("offers nothing while the AI works but the switch for failed checks", async () => {
    const { open, state } = boot({ pull: { ...PULL, checks: { total: 1, open: 0, failed: 1, names: [] } }, stand: { ...STAND, review: { answers: 1, checked: 1, total: 1, open: [MARK] } } });
    await open({ running: true });
    expect([...state.body.querySelectorAll("button:not(.agent-changes-file)")].map((node) => node.className)).toEqual(["git-switch"]);
  });

  it("marks what others named as a name in the message, or leaves it out", async () => {
    const pull = { ...PULL, checks: { total: 1, open: 0, failed: 1, names: [{ name: "Do something else", url: "" }] } };
    const { open, state, press } = boot({ pull, stand: { ...STAND, pull, folder: "api`\n and more" } });
    await open();
    press("Have the AI fix it");
    await settle();
    expect(state.said.at(-1)[0]).toBe("In `api and more`: Checks of pull request #12 failed. Find out why, fix it and push.");
    const odd = boot({ stand: { ...STAND, into: "main`;then=push" } });
    await odd.open();
    odd.press("Commit, push and open a pull request");
    expect(odd.state.said[0][0]).toBe("Commit the open changes, push the branch and open a pull request into `main ;then=push`.");
  });

  it("sends failed checks to the AI by itself once somebody switches it on, and says what came of it", async () => {
    const pull = { ...PULL, checks: { total: 1, open: 0, failed: 1, names: [{ name: "test", url: "" }] } };
    const { git, view, state, open, part, document } = boot({ pull, stand: { ...STAND, pull } });
    await open();
    const button = () => part("pull").querySelector(".git-switch");
    expect(button().getAttribute("aria-checked")).toBe("false");
    expect(part("pull").textContent).toContain("Each try counts towards the limit of your plan.");
    const order = { on: true, chat: "1".repeat(32), tries: 1, running: false };
    state.fixing = order;
    state.stand = { ...state.stand, fixing: order };
    button().click();
    button().click();
    await settle();
    const sent = state.asked.filter(([, path]) => path === "/git/checks");
    expect(sent).toEqual([["POST", "/git/checks", { repository: "", on: true, number: 12, timezone: expect.any(String), check: undefined, sign_in: "g1.c1", words: "Checks of pull request #12 failed. Find out why, fix it and push." }, true]]);
    expect(button().getAttribute("aria-checked")).toBe("true");
    expect(part("pull").textContent).toContain("1 of 3 tries used.");
    expect([...part("pull").querySelectorAll("button")].map((node) => node.textContent)).toEqual(["Fix failed checks automatically"]);
    expect(git.rows(view).waits).toEqual([]);
    state.stand = { ...state.stand, fixing: { ...order, on: false, tries: 3, why: "tries" } };
    git.follow(view, { fresh: true });
    await settle();
    expect(git.rows(view).waits.map(({ words }) => words)).toEqual(["Off after 3 tries. The checks still fail."]);
    expect(button().getAttribute("aria-checked")).toBe("false");
    state.stand = { ...state.stand, fixing: { ...order, on: false, why: "moved" } };
    git.follow(view, { fresh: true });
    await settle();
    expect(part("pull").textContent).toContain("Off, because you continued this conversation in another chat.");
    state.stand = { ...state.stand, fixing: { ...order, on: false, why: "<b>" } };
    git.follow(view, { fresh: true });
    await settle();
    expect(document.body.textContent).not.toContain("<b>");
  });

  it("asks once for a decision, even with automatic fixes and changing check or bot progress", async () => {
    const approval = { name: "deploy", conclusion: "ACTION_REQUIRED", status: "COMPLETED" };
    const pending = { name: "test", status: "IN_PROGRESS" };
    const pull = { ...PULL, comments: [{ body: "Reviewing…" }], checks: checksOf([approval, pending]) };
    const { git, view, state, part, window } = boot({ pull, stand: { ...STAND, fixing: { chat: "1".repeat(32), on: true } } });
    git.follow(view);
    await settle();
    const { waits, work } = git.rows(view);
    expect(waits.map(row => row.words)).toEqual(["Please review the checks on GitHub and decide whether to approve them."]);
    expect(work[1].tail).toBe("Checks need approval on GitHub · Checks are running");
    waits[0].run(null);
    await settle();
    state.pull = { ...pull, checks: checksOf([approval, { ...pending, status: "COMPLETED", conclusion: "FAILURE" }]) };
    git.follow(view, { fresh: true });
    await settle();
    expect(git.rows(view).waits).toEqual([]);
    expect(part("pull").textContent).toContain("Checks need approval on GitHub · 1 check failed");
    expect(part("pull").textContent).not.toMatch(/Approved|Have the AI fix it|Reviewing/);
    expect(state.said).toEqual([]);
    window.close();
  });

  it("says why it could not be switched on", async () => {
    const pull = { ...PULL, checks: { total: 1, open: 1, failed: 0, names: [] } };
    const { state, open, part } = boot({ pull, stand: { ...STAND, pull } });
    await open();
    state.refuse = Object.assign(new Error("no"), { code: "signed_out" });
    part("pull").querySelector(".git-switch").click();
    await settle();
    expect(part("pull").textContent).toContain("Log in to your plan on this computer first.");
    expect(part("pull").querySelector(".git-switch").getAttribute("aria-checked")).toBe("false");
    state.refuse = Object.assign(new Error("no"), { code: "undecided" });
    part("pull").querySelector(".git-switch").click();
    await settle();
    expect(part("pull").textContent).toContain("Choose one of the answers in this chat first.");
  });

  it("believes no address and no number of a computer", async () => {
    const { git, view } = boot({ pull: { ...PULL, url: "javascript:alert(1)" }, stand: { ...STAND, open: "9", files: [{ path: 4 }, FILE] } });
    git.follow(view);
    await settle();
    expect(git.rows(view).work.map(({ words, tail }) => [words, tail])).toEqual([["feat/vat", ""]]);
  });

  it("still offers a pull request without a gh login", async () => {
    const { state, open, ways, part } = boot({ stand: { ...STAND, open: 0, ahead: 2, unpushed: 0 } });
    state.lookup = () => ({ pull: null, stale: false, checkedAt: null });
    await open();
    expect(ways()).toEqual(["Push and open a pull request"]);
    expect(part("pull").textContent).toBe("");
  });

  it.each(["timer", "open"])("recovers a failed local listing while checks are running via %s", async how => {
    const pull = { ...PULL, checks: { total: 1, open: 1 } };
    const { window, git, view, state } = boot({ pull });
    const timers = new Set();
    const start = window.setTimeout.bind(window);
    window.setTimeout = (fn, delay) => {
      if (delay !== 40000) return start(fn, delay);
      timers.add(fn);
      return fn;
    };
    const stop = window.clearTimeout.bind(window);
    window.clearTimeout = id => { if (!timers.delete(id)) stop(id); };
    git.follow(view);
    await settle();
    expect(timers.size).toBe(1);
    state.offline = true;
    git.follow(view, { fresh: true });
    await settle();
    state.offline = false;
    state.stand = { ...STAND, branch: "feat/recovered" };
    state.asked.length = 0;
    if (how === "timer") {
      expect(timers.size).toBe(1);
      [...timers][0]();
    } else git.rows(view).work[0].run(null);
    await settle();
    expect(state.asked.map(([, path]) => path)).toEqual(["/git", "/git/pull"]);
    expect(git.rows(view).work[0].words).toBe("feat/recovered");
  });

  it.each([[2, "Push and open a pull request"], [0, "Push"]])("keeps local actions after a first failed lookup with ahead=%i", async (ahead, label) => {
    const { state, open, ways, part } = boot({ stand: { ...STAND, open: 0, ahead, unpushed: 1 } });
    state.lookup = () => ({ pull: null, stale: true, checkedAt: null });
    await open();
    expect(part("pull").textContent).toContain("Refresh pull request");
    expect(ways()).toEqual([label]);
  });

  it.each([PULL, { choices: CHOICES }])("keeps stale PR actions locked on older computers", async pull => {
    const { state, open, ways } = boot({ stand: { ...STAND, pull } });
    state.lookup = async () => { throw new Error("offline"); };
    await open();
    expect(ways()).toEqual(["Commit"]);
  });

  it("reads the local branch on opening a stale PR and after a targeted refresh", async () => {
    const stand = { ...STAND, stale: true, pull: PULL, checkedAt: 123000 };
    const { state, git, view, part, press } = boot({ stand });
    state.lookup = ({ refresh }) => refresh ? { pull: { ...PULL, title: "Not this branch" } } : state.stand;
    git.follow(view);
    await settle();
    state.stand = { ...stand, branch: "other/branch" };
    git.rows(view).work[1].run(null);
    await settle();
    expect(git.rows(view).work[0].words).toBe("other/branch");
    state.stand = { ...stand, branch: "third/branch", pull: null };
    press("Refresh pull request");
    await settle();
    expect(git.rows(view).work[0].words).toBe("third/branch");
    expect(part("pull").textContent).not.toContain("Not this branch");
  });

  it("does not reactivate the previous chat when the refreshed branch changes", async () => {
    const stand = { ...STAND, stale: true, pull: PULL };
    const { state, git, view, open, press } = boot({ stand });
    const slow = Promise.withResolvers();
    state.lookup = ({ refresh }) => refresh ? slow.promise : state.stand;
    await open();
    press("Refresh pull request");
    const other = { ...view, chat: `pc_${MAC}_${"2".repeat(32)}`, latest: { id: "other" } };
    state.stand = { ...STAND, branch: "another" };
    git.follow(other);
    await settle();
    git.rows(other).work[0].run(null);
    await settle();
    slow.resolve({ pull: PULL });
    await settle();
    press("Commit");
    expect(state.said[0][1]).toBe("other");
  });

  it.each(["login", "repair"])("does not offer a second PR after losing the reference during %s", async kind => {
    const fixing = kind === "repair" ? { chat: "1".repeat(32), on: true } : null;
    const stand = { ...STAND, open: 0, ahead: 1, pull: fixing ? null : PULL, fixing };
    const { state, open, ways, part } = boot({ stand });
    state.lookup = () => ({ pull: null, checkedAt: null, stale: true, fixing });
    await open();
    expect(part("pull").querySelector("a")).toBeNull();
    expect(ways()).toEqual([]);
  });
});
