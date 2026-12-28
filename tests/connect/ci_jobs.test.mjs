import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import fs from "node:fs";

import { Pulls } from "../../connect/pulls.mjs";
import { granted, newChat, question, tempDir } from "./helpers.mjs";

const head = "a".repeat(40), other = head.slice(0, -1) + "b";
const from = { address: "https://github.com/team/shop.git", branch: "feature", commit: head };
const repo = "https://github.com/team/shop", run = repo + "/actions/runs/10";
const check = { __typename: "CheckRun", name: "test", conclusion: "FAILURE", status: "COMPLETED", detailsUrl: run + "/job/20" };

function setup(t, file = path.join(tempDir(t), "choices.json")) {
  const pulls = new Pulls({ file, program: "fake-gh", account: () => 1 });
  const pr = { number: 7, state: "OPEN", headRefOid: head, headRefName: "feature", baseRefName: "main", url: repo + "/pull/7",
    statusCheckRollup: [{ ...check }, { ...check, name: "other", detailsUrl: run + "/job/21" }] };
  const workflow = { id: 10, head_sha: head, head_branch: from.branch, head_repository: { full_name: "team/shop" },
    pull_requests: [{ number: 7, head: { sha: head } }], status: "completed", run_attempt: 2 };
  const info = { id: 20, run_id: 10, head_sha: head, name: "test", status: "completed", conclusion: "failure", run_attempt: 2 };
  const data = { pr, workflow, info, pulls, posted: [], file };
  t.mock.method(pulls, "gh", async (args, patience) => {
    if (args[0] === "pr") {
      if (data.offline) throw new Error("offline");
      return JSON.stringify([pr]);
    }
    if (args[0] === "run") {
      assert.deepEqual(args, ["run", "view", "-R", "github.com/team/shop", "--job", "20", "--log-failed"]);
      data.logBudget = patience;
      data.duringLog?.();
      return "test\trun\tfailed ghp_" + "Z".repeat(40);
    }
    assert.deepEqual(args.slice(0, 3), ["api", "--hostname", "github.com"]);
    if (args.includes("POST")) {
      data.posted.push(args);
      if (data.deniedPost) throw Object.assign(new Error(), { said: data.deniedPost });
      if (data.lost) throw new Error("response lost");
      return "";
    }
    switch (args[3]) {
      case "repos/team/shop/actions/jobs/20": return JSON.stringify(info);
      case "repos/team/shop/actions/runs/10": return JSON.stringify(workflow);
      case "repos/team/shop/actions/runs/10/attempts/2/jobs?per_page=100": return JSON.stringify({ jobs: data.latest || [] });
      case "repos/team/shop/actions/runs/10/artifacts?per_page=100": return JSON.stringify({ total_count: 4, artifacts: [
        { id: 5, name: "report", expired: false, workflow_run: workflow, archive_download_url: "https://elsewhere.invalid" },
        { id: 6, name: "old", expired: true, workflow_run: workflow },
        { id: 7, name: "wrong commit", expired: false, workflow_run: { id: 10, head_sha: other } },
        { id: 8, name: "wrong run", expired: false, workflow_run: { id: 11, head_sha: head } },
      ] });
      default: throw new Error("unexpected command");
    }
  });
  data.select = async () => {
    const pull = await pulls.of(from.address, from.branch, from.address, { refresh: true });
    return { number: 7, job: pull.checks.names.find(item => item.name === "test")?.job };
  };
  return data;
}

test("only native unambiguous failed jobs of the selected repository have a job action", async t => {
  const { select, pr } = setup(t);
  for (const changes of [{ __typename: "StatusContext" }, { detailsUrl: "https://elsewhere.invalid/team/shop/actions/runs/10/job/20" },
    { detailsUrl: "https://github.com/other/shop/actions/runs/10/job/20" }, { detailsUrl: run + "/job/20/no" }]) {
    pr.statusCheckRollup[0] = { ...check, ...changes };
    assert.equal((await select()).job, undefined);
  }
  pr.statusCheckRollup = [check, { ...check, detailsUrl: run + "/job/22" }];
  assert.equal((await select()).job, undefined);
});

test("one signed click reruns only the selected job, once across simultaneous requests and restarts", async t => {
  const data = setup(t);
  const { server, app, browser, folder } = await granted(t);
  app.api.pulls = data.pulls;
  let basis = "base";
  t.mock.method(app.api.repository, "view", async () => ({ origin: from, basis }));
  const chat = await newChat(server);
  await browser.send(server, "POST /agent", question(chat, "hi", { project: { id: folder, access: "folder" } }));
  const send = async (step, body) => browser.send(server, `POST /agent/chats/${chat}/git/${step}`, body);
  const { pull } = (await send("pull", {})).json;
  const target = { basis, number: 7, job: pull.checks.names.find(item => item.name === "test").job };
  const { json: details } = await send("job", target);
  assert.deepEqual(details, { head, ready: true, incomplete: true, log: { name: "test", text: "failed [removed]", truncated: false },
    artifacts: [{ name: "report", url: run + "/artifacts/5" }, { name: "old" }] });
  assert.equal(data.posted.length, 0);
  const restart = () => send("job", { ...target, rerun: details.head });
  assert.equal((await send("job", { ...target, basis: "", rerun: details.head })).status, 422);
  basis = "changed";
  assert.equal((await restart()).status, 409);
  basis = target.basis;
  app.api.repository.view.mock.mockImplementationOnce(async () => ({ origin: from, basis: target.basis }));
  app.api.repository.view.mock.mockImplementationOnce(async () => ({ origin: from, basis: "moved during lookup" }));
  assert.equal((await restart()).status, 409);
  data.offline = true;
  const stale = await send("pull", { basis, refresh: true });
  assert.equal(stale.json.stale, true);
  assert.equal(stale.json.pull.number, 7);
  data.offline = false;
  assert.equal((await restart()).status, 409);
  assert.equal(data.posted.length, 0);
  assert.equal((await send("pull", { basis, refresh: true })).json.stale, false);
  assert.deepEqual((await Promise.all([restart(), restart()])).map(r => r.json.status).sort(), ["already", "requested"]);
  assert.deepEqual(data.posted, [["api", "--hostname", "github.com", "repos/team/shop/actions/jobs/20/rerun", "--method", "POST"]]);
  const again = setup(t, data.file);
  app.api.pulls = again.pulls;
  await send("pull", {});
  assert.equal((await restart()).json.status, "already");
  assert.equal(again.posted.length, 0);
  app.access.removeFolder(folder);
  assert.notEqual((await restart()).status, 200);
  assert.equal(again.posted.length, 0);
});

test("a late manual refresh returns the current choice even when the comparison basis is identical", async t => {
  const { pulls, pr, posted } = setup(t);
  const { server, app, browser, folder } = await granted(t);
  app.api.pulls = pulls;
  t.mock.method(app.api.repository, "view", async () => ({ origin: from, basis: "base" }));
  const chat = await newChat(server);
  await browser.send(server, "POST /agent", question(chat, "hi", { project: { id: folder, access: "folder" } }));
  const send = body => browser.send(server, `POST /agent/chats/${chat}/git/pull`, { basis: "base", ...body });
  const first = (await send({})).json.pull;
  const waiting = Promise.withResolvers(), answer = Promise.withResolvers();
  pulls.gh.mock.mockImplementationOnce(() => { waiting.resolve(); return answer.promise; });
  const delayed = send({ refresh: true });
  await waiting.promise;
  const next = { ...pr, number: 8, url: repo + "/pull/8" };
  pulls.gh.mock.mockImplementationOnce(async () => JSON.stringify([pr, next]));
  const chosen = (await send({ number: 8 })).json;
  assert.equal(chosen.pull.number, 8);
  assert.notEqual(chosen.pull.checks.names[0].job, first.checks.names[0].job);
  answer.resolve(JSON.stringify([pr]));
  assert.deepEqual((await delayed).json, chosen);
  assert.equal(posted.length, 0);
});

test("a missing run attempt needs positive confirmation from the latest attempt", async t => {
  const data = setup(t);
  delete data.info.run_attempt;
  const target = { ...await data.select(), rerun: head };
  assert.equal(await data.pulls.job(from, target, () => true), null);
  assert.equal(data.posted.length, 0);
  data.latest = [data.info];
  assert.equal((await data.pulls.job(from, target, () => true)).status, "requested");
  assert.equal(data.posted.length, 1);
});

test("the interactive log budget leaves time for the final PR check and still returns files on timeout", async t => {
  const data = setup(t);
  data.duringLog = () => { throw new Error("timeout"); };
  const details = await data.pulls.job(from, await data.select(), () => true);
  assert.ok(data.logBudget > 0 && data.logBudget <= 12000);
  assert.equal(details.log.missing, "unavailable");
  assert.equal(details.artifacts[0].name, "report");
});

for (const code of [401, 403]) test("a GitHub denial is explicit without forwarding diagnostics or repeating the POST " + code, async t => {
  const data = setup(t);
  data.deniedPost = "gh: private diagnostic (HTTP " + code + ")\n";
  const request = { ...await data.select(), rerun: head };
  assert.deepEqual(await data.pulls.job(from, request, () => true), { status: "denied" });
  assert.deepEqual(await data.pulls.job(from, request, () => true), { status: "already" });
  assert.equal(data.posted.length, 1);
});

test("a permission hint after HTTP 403 keeps the denial explicit", async t => {
  const data = setup(t);
  data.deniedPost = "gh: not permitted (HTTP 403)\nThis API operation needs the workflow scope.\n";
  const request = { ...await data.select(), rerun: head };
  assert.deepEqual(await data.pulls.job(from, request, () => true), { status: "denied" });
  assert.equal(data.posted.length, 1);
});

test("a lost acknowledgement or a damaged reservation file cannot start the job twice", async t => {
  const data = setup(t);
  const target = { ...await data.select(), rerun: head };
  data.lost = true;
  const send = () => data.pulls.job(from, target, () => true);
  assert.equal((await send()).status, "unknown");
  assert.equal((await send()).status, "already");
  fs.writeFileSync(path.join(path.dirname(data.file), "job_reruns.json"), "{");
  await assert.rejects(send(), { code: "damaged" });
  assert.equal(data.posted.length, 1);
});

test("a new PR head while loading discards both the old log and the artifacts", async t => {
  const data = setup(t);
  data.duringLog = () => { data.pr.headRefOid = other; };
  assert.equal(await data.pulls.job(from, await data.select(), () => true), null);
  assert.equal(data.posted.length, 0);
});

for (const [label, change] of [
  ["head with the same prefix", d => { d.pr.headRefOid = other; }],
  ["base branch", d => { d.pr.baseRefName = "release"; }],
  ["PR", d => { d.pr.number = 8; }],
  ["closed PR", d => { d.pr.state = "CLOSED"; }],
  ["source branch", d => { d.pr.headRefName = "other"; }],
  ["job replaced", d => { d.pr.statusCheckRollup[0].detailsUrl = run + "/job/24"; }],
  ["green job", d => { d.info.conclusion = "success"; }],
  ["job of another run", d => { d.info.run_id = 11; }],
  ["old job", d => { d.info.head_sha = other; }],
  ["old attempt", d => { d.workflow.run_attempt++; }],
  ["wrong workflow commit", d => { d.workflow.head_sha = other; }],
  ["wrong workflow PR", d => { d.workflow.pull_requests[0].number = 123; }],
  ["missing source", d => { delete d.workflow.head_repository; }],
  ["missing branch", d => { delete d.workflow.head_branch; }],
  ["workflow from a fork", d => { d.workflow.head_repository.full_name = "another/shop"; }],
  ["workflow on another branch", d => { d.workflow.head_branch = "other"; }],
  ["approval pending", d => { d.pr.statusCheckRollup[1].conclusion = "ACTION_REQUIRED"; }],
  ["permission withdrawn", d => { d.denied = true; }],
  ["login changed", d => { d.pulls.signedIn = () => 2; }],
  ["unconfirmed commit", d => { d.head = other; }],
]) {
  test("no rerun after " + label, async t => {
    const data = setup(t);
    const target = await data.select();
    change(data);
    assert.equal(await data.pulls.job(from, { ...target, rerun: data.head || head }, () => !data.denied), null);
    assert.equal(data.posted.length, 0);
  });
}
