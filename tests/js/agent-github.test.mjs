import { describe, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

// GitHub for the agent's VM (agent-github.js): the pull request card under an
// answer, which alone sends a prepared change to GitHub, and the connection
// in Settings.
function setup() {
  const app = loadScripts(["static/js/agent-github.js"], {
    body: '<div id="agentGithubSettings"></div><div><div id="answer"></div></div>' });
  const { window } = app;
  window.auth = { currentUser: { uid: "u1", getIdToken: async () => "token" } };
  window.App.showPopup = vi.fn();
  return { app, window, document: app.document, github: window.App.agentGithub };
}

function reply(data, status = 200) {
  return { ok: status < 400, status, json: async () => data };
}

function proposal(fields = {}) {
  return { id: "p1", status: "pending", repo: "maxl/app", base: "main", branch: "consens/fix-1a2b",
    title: "Fix the greeting", body: "Says hello.", hash: "a".repeat(64), diff: "-hi\n+hello\n", diff_truncated: false,
    approval_until: "2999-01-01T00:00:00+00:00",
    files: [{ path: "src/main.py", change: "modified", additions: 3, deletions: 1 },
      { path: "old.txt", change: "deleted", additions: 0, deletions: 5 }], ...fields };
}

describe("the pull request card", () => {
  it("shows where the change goes and what it changes, nothing sent yet", () => {
    const { document, github } = setup();
    const answer = document.getElementById("answer");
    github.render(answer, { key: "c:t", proposal: proposal(), chatId: "c", turnId: "t" });
    const card = answer.nextElementSibling;
    expect(card.className).toBe("agent-pr-card");
    // The Watch card's family: the glyph, the state, the title as headline,
    // where it goes below it; its buttons styled by the card alone.
    expect([...card.children].slice(0, 4).map(child => child.className))
      .toEqual(["agent-pr-glyph", "agent-pr-title", "agent-pr-name", "agent-pr-target"]);
    expect(card.querySelector(".agent-pr-create").className).toBe("agent-pr-create");
    expect(card.querySelector(".agent-pr-title").textContent).toBe("Pull request ready for review");
    expect(card.querySelector(".agent-pr-target").textContent).toBe("maxl/app · consens/fix-1a2b → main");
    expect([...card.querySelectorAll(".agent-pr-files li")].map(li => li.textContent))
      .toEqual(["~ src/main.py +3 −1", "− old.txt +0 −5"]);
    // Repository, branch, title, files and diff are data.
    for (const selector of [".agent-pr-target", ".agent-pr-name", ".agent-pr-files", ".agent-pr-diff-text"]) {
      expect(card.querySelector(selector).hasAttribute("data-i18n-skip")).toBe(true);
    }
    expect(card.querySelector(".agent-pr-status").textContent).toContain("Nothing goes to GitHub");
    expect(card.querySelector(".agent-pr-create").hidden).toBe(false);
    expect(card.querySelector(".agent-pr-open").hidden).toBe(true);
  });

  it("lists every file when the diff is cut, otherwise the first 20", () => {
    // Nothing goes up unseen.
    const { document, github } = setup();
    const answer = document.getElementById("answer");
    const files = Array.from({ length: 25 }, (_, n) => ({ path: `docs/${n}.md`, change: "added" }));
    github.render(answer, { key: "c:t", proposal: proposal({ files }), chatId: "c", turnId: "t" });
    const card = answer.nextElementSibling;
    expect(card.querySelectorAll(".agent-pr-files li").length).toBe(20);
    expect(card.querySelector(".agent-pr-more").textContent).toBe("and 5 more files");
    github.render(answer, { key: "c:t", proposal: proposal({ files, diff_truncated: true }), chatId: "c", turnId: "t" });
    expect(card.querySelectorAll(".agent-pr-files li").length).toBe(25);
    expect(card.querySelector(".agent-pr-more").hidden).toBe(true);
  });

  it("creates the pull request with the exact preview and then links to it", async () => {
    const { window, document, github } = setup();
    window.fetch = vi.fn(async () => reply({ pull_request: { status: "succeeded",
      result: { number: 12, url: "https://github.com/maxl/app/pull/12" } } }));
    const answer = document.getElementById("answer");
    github.render(answer, { key: "c:t", proposal: proposal(), chatId: "c", turnId: "t" });
    answer.nextElementSibling.querySelector(".agent-pr-create").click();
    await vi.waitFor(() => expect(answer.nextElementSibling.dataset.state).toBe("succeeded"));
    const [url, options] = window.fetch.mock.calls[0];
    expect(url).toBe("/agent/chats/c/turns/t/pull-request");
    expect(JSON.parse(options.body)).toEqual({ expected_hash: "a".repeat(64) });
    const card = answer.nextElementSibling;
    expect(card.querySelector(".agent-pr-title").textContent).toBe("Pull request created");
    const link = card.querySelector(".agent-pr-open");
    expect(link.hidden).toBe(false);
    expect(link.href).toBe("https://github.com/maxl/app/pull/12");
    expect(link.textContent).toBe("Open pull request #12 on GitHub");
    expect(card.querySelector(".agent-pr-create").hidden).toBe(true);
    // The saved turn still says pending until it reloads: the decision stands.
    github.render(answer, { key: "c:t", proposal: proposal(), chatId: "c", turnId: "t" });
    expect(card.dataset.state).toBe("succeeded");
  });

  it("only checks a lost branch on reopen and needs a click for the missing pull request", async () => {
    const { window, document, github } = setup();
    document.getElementById("agentGithubSettings").remove();
    const answer = document.getElementById("answer");
    const render = () => github.render(answer, { key: "c:t", proposal: proposal({ status: "branch_pending" }),
      chatId: "c", turnId: "t" });
    const branch = "https://github.com/maxl/app/tree/consens/fix-1a2b";
    const path = "/agent/chats/c/turns/t/pull-request";
    window.fetch = vi.fn()
      .mockResolvedValueOnce(reply({ pull_request: { status: "branch_ready", result: { url: branch } } }))
      .mockResolvedValueOnce(reply({ pull_request: { status: "pull_pending" } }))
      .mockResolvedValueOnce(reply({ pull_request: { status: "succeeded",
        result: { number: 12, url: "https://github.com/maxl/app/pull/12" } } }));
    render();
    const card = answer.nextElementSibling;
    await vi.waitFor(() => expect(card.dataset.state).toBe("branch_ready"));
    render();
    expect(window.fetch.mock.calls.map(([url]) => url)).toEqual([path + "/check"]);
    expect(card.querySelector(".agent-pr-open").href).toBe(branch);
    expect(card.querySelector(".agent-pr-link").hidden).toBe(true);
    card.querySelector(".agent-pr-create").click();
    await vi.waitFor(() => expect(card.dataset.state).toBe("succeeded"));
    render();
    expect(window.fetch.mock.calls.map(([url]) => url)).toEqual([path + "/check", path + "/continue", path + "/check"]);
    expect(card.querySelector(".agent-pr-open").href).toBe("https://github.com/maxl/app/pull/12");
    expect(card.querySelector(".agent-pr-create").hidden).toBe(true);
  });

  it("rechecks a branch after leaving the card and never offers to publish an expired preview", async () => {
    const { window, document, github } = setup();
    document.getElementById("agentGithubSettings").remove();
    const answer = document.getElementById("answer");
    const render = () => github.render(answer, { key: "c:t", chatId: "c", turnId: "t",
      proposal: proposal({ status: "branch_pending", approval_until: "2000-01-01T00:00:00+00:00" }) });
    window.fetch = vi.fn()
      .mockResolvedValueOnce(reply({ pull_request: { status: "branch_ready" } }))
      .mockResolvedValueOnce(reply({ pull_request: { status: "succeeded",
        result: { number: 12, url: "https://github.com/maxl/app/pull/12" } } }));
    render();
    await vi.waitFor(() => expect(answer.nextElementSibling.dataset.state).toBe("branch_ready"));
    expect(answer.nextElementSibling.querySelector(".agent-pr-create").hidden).toBe(true);
    github.render(answer, { proposal: null });
    render();
    await vi.waitFor(() => expect(answer.nextElementSibling.dataset.state).toBe("succeeded"));
    expect(window.fetch.mock.calls.map(([url]) => url.split("/").pop())).toEqual(["check", "check"]);
  });

  it("only offers another check after losing the server reply and finding a branch without a PR", async () => {
    const { window, document, github } = setup();
    document.getElementById("agentGithubSettings").remove();
    const answer = document.getElementById("answer");
    window.fetch = vi.fn().mockRejectedValueOnce(new Error("lost reply"))
      .mockResolvedValueOnce(reply({ pull_request: { status: "pull_pending",
        result: { url: "https://github.com/maxl/app/tree/consens/fix-1a2b" } } }))
      .mockResolvedValueOnce(reply({ pull_request: { status: "pull_pending" } }));
    github.render(answer, { key: "c:t", proposal: proposal(), chatId: "c", turnId: "t" });
    const card = answer.nextElementSibling;
    card.querySelector(".agent-pr-create").click();
    await vi.waitFor(() => expect(card.dataset.state).toBe("pull_pending"));
    expect(card.querySelector(".agent-pr-create").hidden).toBe(true);
    expect(card.querySelector(".agent-pr-open").hidden).toBe(false);
    card.querySelector(".agent-pr-check").click();
    await vi.waitFor(() => expect(card.querySelector(".agent-pr-open").hidden).toBe(true));
    expect(window.fetch.mock.calls.map(([url]) => url.split("/").pop())).toEqual(["pull-request", "check", "check"]);
  });

  it("keeps a recovered PR when an older branch check arrives after the saved turn", async () => {
    const { window, document, github } = setup();
    document.getElementById("agentGithubSettings").remove();
    const answer = document.getElementById("answer");
    const render = fields => github.render(answer, { key: "c:t", chatId: "c", turnId: "t", proposal: proposal(fields) });
    const slow = Promise.withResolvers();
    window.fetch = vi.fn(() => slow.promise);
    render({ status: "branch_pending" });
    await vi.waitFor(() => expect(window.fetch).toHaveBeenCalledOnce());
    const url = "https://github.com/maxl/app/pull/12";
    render({ status: "succeeded", result: { number: 12, url } });
    slow.resolve(reply({ pull_request: proposal({ status: "branch_ready" }) }));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(answer.nextElementSibling.dataset.state).toBe("succeeded");
    expect(answer.nextElementSibling.querySelector(".agent-pr-open").href).toBe(url);
    expect(answer.nextElementSibling.querySelector(".agent-pr-create").hidden).toBe(true);
    expect(window.fetch).toHaveBeenCalledOnce();
  });

  it.each(["account", "turn", "preview"])("drops an old confirmation during token lookup after a change of %s", async change => {
    const { window, document, github } = setup();
    document.getElementById("agentGithubSettings").remove();
    const answer = document.getElementById("answer");
    const token = Promise.withResolvers();
    window.auth.currentUser.getIdToken = () => token.promise;
    window.fetch = vi.fn(async () => reply({ pull_request: proposal({ status: "pull_pending" }) }));
    const first = { key: "c:t", chatId: "c", turnId: "t", proposal: proposal() };
    github.render(answer, first);
    const old = answer.nextElementSibling.querySelector(".agent-pr-create");
    old.click();
    if (change === "account") {
      window.auth.currentUser = { uid: "u2", getIdToken: async () => "token2" };
      window.dispatchEvent(new window.CustomEvent("consensio:auth-state"));
    }
    github.render(answer, { ...first, turnId: change === "turn" ? "other" : "t",
      proposal: proposal(change === "preview" ? { hash: "b".repeat(64) } : {}) });
    token.resolve("token");
    await new Promise(resolve => setTimeout(resolve, 0));
    old.click();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(window.fetch).not.toHaveBeenCalled();
    expect(answer.nextElementSibling.dataset.state).toBe("pending");
    expect(answer.nextElementSibling.querySelector(".agent-pr-create").disabled).toBe(false);
  });

  it("says an expired preview cannot be sent and never links elsewhere than GitHub", () => {
    const { document, github } = setup();
    const answer = document.getElementById("answer");
    github.render(answer, { key: "c:t", proposal: proposal({ approval_until: "2000-01-01T00:00:00+00:00" }),
      chatId: "c", turnId: "t" });
    const card = answer.nextElementSibling;
    expect(card.querySelector(".agent-pr-create").hidden).toBe(true);
    expect(card.querySelector(".agent-pr-status").textContent).toContain("expired");
    github.render(answer, { key: "c:t", proposal: proposal({ status: "succeeded",
      result: { number: 3, url: "https://evil.example/pr" } }), chatId: "c", turnId: "t" });
    expect(card.querySelector(".agent-pr-open").hidden).toBe(true);
    github.render(answer, { key: "c:t", proposal: null });
    expect(answer.nextElementSibling).toBeNull();
  });
});

describe("GitHub in Settings", () => {
  it("shows the connection and its repositories, with disconnect and manage", async () => {
    const { window, document, github } = setup();
    window.fetch = vi.fn(async () => reply({ configured: true, connected: true,
      login: "maxl", repositories: ["maxl/app", "org/readonly"], manage_url: "https://github.com/settings/installations" }));
    await github.loadConnection();
    const host = document.getElementById("agentGithubSettings");
    expect(host.querySelector(".agent-github-status").textContent).toBe("Connected as maxl.");
    expect(host.querySelector(".agent-github-repos").textContent).toBe("maxl/app, org/readonly");
    const [connect, disconnect, manage] = host.querySelectorAll(".agent-github-link");
    expect(connect.textContent).toBe("Connect again");
    expect(disconnect.hidden).toBe(false);
    expect(manage.href).toBe("https://github.com/settings/installations");
  });

  // One sheet per sign-in: the install page comes only where nothing is installed.
  it.each([[true, ["authorize"]], [false, ["authorize", "install"]]])(
    "connects through the iPhone app's sheet (installed already: %s)", async (installed, pages) => {
      const { window, document, github } = setup();
      const seen = [], sent = [];
      let states = 0;
      window.open = vi.fn(() => null);
      window.App.native = { can: name => name === "web-sign-in" };
      window.App.mcpSignIn = { needsApp: () => true, inApp: async url => {
        const page = new URL(url);
        seen.push(page.pathname.slice(1));
        return { state: page.searchParams.get("state"), code: "good" };
      } };
      window.App.showPopup = vi.fn();
      window.fetch = vi.fn(async (url, options) => {
        if (options?.method === "POST") sent.push([url, JSON.parse(options.body)]);
        if (url.endsWith("/connect")) {
          states += 1;
          return reply({ state: `app.${states}`, authorize_url: `https://github.com/authorize?state=app.${states}`, install_url: `https://github.com/install?state=app.${states}` });
        }
        const connected = url.endsWith("/finish") && (installed || states === 2);
        return reply({ configured: true, connected, login: "maxl", repositories: connected ? ["maxl/app"] : [] });
      });
      await github.loadConnection();
      document.querySelector("#agentGithubSettings .agent-github-link").click();
      await vi.waitFor(() => expect(window.App.showPopup).toHaveBeenCalledWith("GitHub connected with 1 repository."));
      expect(seen).toEqual(pages);
      expect(sent.at(-1)).toEqual(["/agent/github/finish", { state: `app.${pages.length}`, code: "good" }]);
      expect(sent[0]).toEqual(["/agent/github/connect", { app: true }]);
      expect(window.open).not.toHaveBeenCalled();
      expect(document.querySelector(".agent-github-status").textContent).toBe("Connected as maxl.");
    });

  it("says when the installation has no GitHub app yet", async () => {
    const { window, document, github } = setup();
    window.fetch = vi.fn(async () => reply({ configured: false, connected: false, repositories: [] }));
    await github.loadConnection();
    const host = document.getElementById("agentGithubSettings");
    expect(host.querySelector(".agent-github-status").textContent).toBe("GitHub is not set up on this installation yet.");
    expect(host.querySelector(".agent-github-link").hidden).toBe(true);
  });

  it("forgets the previous account's connection when another one signs in", async () => {
    // Settings went on showing the login and up to 12
    // repositories of the account before, until a reload.
    const { window, document, github } = setup();
    // Settings may read it more than once while the page loads.
    const answers = [];
    window.fetch = vi.fn(() => new Promise(resolve => answers.push(resolve)));
    const late = github.loadConnection();
    await vi.waitFor(() => expect(window.fetch).toHaveBeenCalled());
    window.auth.currentUser = { uid: "u2", getIdToken: async () => "token2" };
    window.dispatchEvent(new window.CustomEvent("consensio:auth-state", { detail: {} }));
    for (const answer of answers) answer(reply({ configured: true, connected: true, login: "maxl", repositories: ["maxl/app"] }));
    await late;
    await new Promise(resolve => setTimeout(resolve, 0));
    const host = document.getElementById("agentGithubSettings");
    expect(host.querySelector(".agent-github-status").textContent).toBe("");
    expect(host.querySelector(".agent-github-repos").textContent).toBe("");

    window.fetch = vi.fn(async () => reply({ configured: true, connected: true, login: "other",
      repositories: ["other/site"] }));
    await github.loadConnection();
    expect(host.querySelector(".agent-github-status").textContent).toBe("Connected as other.");
    window.dispatchEvent(new window.CustomEvent("consensio:auth-state", { detail: {} }));
    expect(host.querySelector(".agent-github-status").textContent).toBe("");
    expect(host.querySelector(".agent-github-repos").hidden).toBe(true);
    expect([...host.querySelectorAll(".agent-github-link")].slice(1).every(link => link.hidden)).toBe(true);
  });
});

it("drops a delayed GitHub disconnect after another account has loaded", async () => {
  const { window, document, github } = setup();
  let finish;
  window.fetch = vi.fn(async (_, options) => {
    if (options.method === "DELETE") return new Promise(resolve => { finish = resolve; });
    return reply({ configured: true, connected: true, login: window.auth.currentUser.uid });
  });
  await github.loadConnection();
  document.querySelectorAll(".agent-github-link")[1].click();
  await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  window.auth.currentUser = { uid: "u2", getIdToken: async () => "token2" };
  window.dispatchEvent(new window.Event("consensio:auth-state"));
  await github.loadConnection();
  finish(reply({ connected: false }));
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(document.querySelector(".agent-github-status").textContent).toBe("Connected as u2.");
  expect(window.App.showPopup).not.toHaveBeenCalled();
});

it("never displays the previous account's repositories from a late GitHub authorization", async () => {
  const { window, document, github } = setup();
  const popup = { location: {}, close: vi.fn() };
  window.open = () => popup;
  let finish;
  window.fetch = vi.fn(async url => {
    if (url.endsWith("/connect")) return reply({ state: "started", install_url: "install" });
    if (url.endsWith("/finish")) return new Promise(resolve => { finish = resolve; });
    return reply({ configured: true, connected: false });
  });
  await github.loadConnection();
  document.querySelector(".agent-github-link").click();
  await vi.waitFor(() => expect(popup.location.href).toBe("install"));
  window.dispatchEvent(new window.MessageEvent("message", { origin: window.location.origin, source: popup,
    data: { type: "consens-github-oauth", state: "started", code: "ok" } }));
  await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  window.auth.currentUser = { uid: "u2", getIdToken: async () => "token2" };
  window.dispatchEvent(new window.Event("consensio:auth-state"));
  finish(reply({ connected: true, login: "old", repositories: ["old/project"] }));
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(document.querySelector(".agent-github-repos").textContent).toBe("");
  expect(window.App.showPopup).not.toHaveBeenCalled();
});
