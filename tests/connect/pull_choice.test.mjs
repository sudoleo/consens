import assert from "node:assert/strict";
import test from "node:test";

import { Pulls } from "../../connect/pulls.mjs";

const address = "git@github.com:team/shop.git", branch = "feat/price";
const fork = "https://github.com/me/shop.git";
const pull = (number, baseRefName, owner = "team") => ({
  number, baseRefName, state: "OPEN", title: `Price #${number}`, url: `https://github.com/team/shop/pull/${number}`,
  headRefOid: "a".repeat(40), isCrossRepository: owner !== "team", headRepositoryOwner: { login: owner },
});

function setup(t, found) {
  let now = 0;
  const pulls = new Pulls({ program: "fake-gh", account: () => 1, now: () => now });
  t.mock.method(pulls, "gh", async () => JSON.stringify(found));
  return { pulls, advance: () => { now += 2_000; } };
}

const choices = (answer) => answer.choices.map(({ number, into }) => [number, into]).sort(([a], [b]) => a - b);

test("only open pulls from this source are choices and none sets the target by its position", async (t) => {
  const found = [pull(40, "stable", "other"), pull(41, "main"), pull(42, "next"),
    { ...pull(43, "old"), state: "MERGED" }, { ...pull(44, "later"), state: "CLOSED" }];
  const { pulls, advance } = setup(t, found);
  for (const number of [undefined, 40, 43, 44, 99, undefined]) {
    const answer = await pulls.of(address, branch, address, { soon: true, number });
    assert.equal(answer?.number, undefined);
    assert.equal(pulls.into(address, branch, address), "");
    if (number === undefined) assert.deepEqual(choices(answer), [[41, "main"], [42, "next"]]);
    found.reverse();
    advance();
  }
});

test("a choice takes effect immediately, follows the number on refresh and can be changed", async (t) => {
  const found = [pull(41, "main"), pull(42, "next")];
  const { pulls, advance } = setup(t, found);
  await pulls.of(address, branch, address, { soon: true });
  const chosen = await pulls.of(address, branch, address, { number: 42 });
  assert.deepEqual([chosen.number, chosen.state, chosen.into, chosen.url], [42, "open", "next", found[1].url]);
  assert.deepEqual(choices(chosen), [[41, "main"], [42, "next"]]);
  assert.equal(pulls.into(address, branch, address), "next");

  advance();
  assert.equal((await pulls.of(address, branch, address, { soon: true })).number, 42);
  found.reverse();
  found[0].baseRefName = "release";
  advance();
  const updated = await pulls.of(address, branch, address, { soon: true });
  assert.equal(updated.number, 42);
  assert.equal(pulls.into(address, branch, address), "release");
  assert.equal((await pulls.of(address, branch, address, { number: 41 })).number, 41);
  assert.equal(pulls.into(address, branch, address), "main");

  found[1] = pull(45, "main");
  advance();
  const again = await pulls.of(address, branch, address, { soon: true });
  assert.equal(again.number, undefined, "another pull into the same target needs its own choice");
  assert.deepEqual(choices(again), [[42, "release"], [45, "main"]]);
  assert.equal(pulls.into(address, branch, address), "");
});

test("branches with the same name in different forks have independent choices", async (t) => {
  const { pulls } = setup(t, [pull(41, "main"), pull(42, "next"), pull(51, "main", "Me"), pull(52, "stable", "Me"), pull(53, "next", "other")]);
  await pulls.of(address, branch, address, { number: 42 });
  const answer = await pulls.of(address, branch, fork);
  assert.equal(answer.number, undefined);
  assert.deepEqual(choices(answer), [[51, "main"], [52, "stable"]]);
  assert.equal((await pulls.of(address, branch, fork, { number: 52 })).number, 52);
  assert.equal(await pulls.sure(address, branch, fork, 42), null);
  assert.equal(await pulls.sure(address, branch, fork, 53), null);
  assert.equal(pulls.into(address, branch, fork), "stable");
  assert.equal(pulls.into(address, branch, address), "next");
});

test("a repair reads its own pull afresh without switching to its replacement or changing the visible choice", async (t) => {
  const found = [pull(42, "next"), pull(41, "main")];
  const { pulls } = setup(t, found);
  await pulls.of(address, branch, address, { number: 42 });
  found[1].headRefOid = "b".repeat(40);
  const bound = await pulls.sure(address, branch, address, 41);
  assert.deepEqual([bound.number, bound.into, bound.commit], [41, "main", "b".repeat(12)]);
  assert.equal(pulls.into(address, branch, address), "next");

  found.pop();
  assert.equal(await pulls.sure(address, branch, address, 41), null, "even when only one pull remains");
  found.push(pull(43, "main"));
  assert.equal(await pulls.sure(address, branch, address, 41), null);
  assert.equal((await pulls.of(address, branch, address)).number, 42);
  assert.equal(pulls.into(address, branch, address), "next");
});

test("a background check alone does not choose a comparison target", async (t) => {
  const { pulls } = setup(t, [pull(41, "main"), pull(42, "next")]);
  assert.equal((await pulls.sure(address, branch, address, 41)).number, 41);
  assert.equal(pulls.into(address, branch, address), "");
  assert.equal((await pulls.of(address, branch, address)).number, undefined);
});

test("a late repair lookup cannot undo a choice made while it was waiting", async (t) => {
  const found = [pull(41, "main"), pull(42, "next")];
  const { pulls } = setup(t, found);
  await pulls.of(address, branch, address, { number: 41 });
  const reply = Promise.withResolvers();
  pulls.gh.mock.mockImplementationOnce(() => reply.promise);
  const checking = pulls.sure(address, branch, address, 41);
  await pulls.of(address, branch, address, { number: 42 });
  reply.resolve(JSON.stringify(found));
  assert.equal((await checking).number, 41);
  assert.equal(pulls.into(address, branch, address), "next");
  assert.equal((await pulls.of(address, branch, address)).number, 42);
});

test("the sole open comparison survives a restart and an additional pull, separately for each login", async t => {
  const { default: fs } = await import("node:fs");
  const { default: os } = await import("node:os");
  const dir = fs.mkdtempSync(os.tmpdir() + "/choices-");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = dir + "/choices.json";
  const found = [pull(42, "next")];
  const start = account => {
    const pulls = new Pulls({ file, program: "fake-gh", account: () => account });
    t.mock.method(pulls, "gh", async () => JSON.stringify(found));
    return pulls;
  };
  assert.equal((await start(1).of(address, branch)).number, 42);
  assert.ok(!fs.readFileSync(file, "utf8").includes(branch));
  found.unshift(pull(41, "main"));
  assert.equal((await start(1).of(address, branch)).number, 42);
  assert.equal((await start(2).of(address, branch)).number, undefined);
});

test("an active repair can reuse a recent result and an outage preserves its switch", async t => {
  const { pulls, advance } = setup(t, [pull(42, "next"), pull(41, "main")]);
  await pulls.of(address, branch, address, { number: 42 });
  const read = () => pulls.of(address, branch, address, { active: 42, soon: true });
  assert.equal((await read()).number, 42);
  assert.equal(pulls.gh.mock.callCount(), 1);
  advance();
  pulls.gh.mock.mockImplementationOnce(async () => { throw new Error("offline"); });
  assert.equal((await read()).number, 42);
  assert.equal(pulls.gh.mock.callCount(), 2);
});

test("older pulls are found beyond the recent page, with branch and source verified", async t => {
  const recent = Array.from({ length: 10 }, (_, n) => ({ ...pull(60 + n, "other"), state: "CLOSED" }));
  const { pulls } = setup(t, recent);
  const target = { ...pull(42, "next"), headRefName: branch };
  pulls.gh.mock.mockImplementation(async args => JSON.stringify(args[1] === "view" ? target : args.includes("open") ? [] : recent));
  assert.equal((await pulls.sure(address, branch, address, 42)).number, 42);
  target.headRefName = "another";
  assert.equal(await pulls.sure(address, branch, address, 42), null);
  const wrong = { ...pull(51, "main", "me"), headRepository: { name: "other" } };
  assert.equal(await setup(t, [wrong]).pulls.of(address, branch, fork), null);
});

test("failed selection does not hide the previous pull from a concurrent refresh", async t => {
  const { pulls } = setup(t, [pull(42, "next"), pull(41, "main")]);
  await pulls.of(address, branch, address, { number: 41 });
  const reply = Promise.withResolvers();
  pulls.gh.mock.mockImplementationOnce(() => reply.promise);
  const choice = pulls.of(address, branch, address, { number: 42 });
  const refresh = pulls.of(address, branch);
  reply.reject(new Error("offline"));
  assert.equal(await choice, null);
  assert.equal((await refresh).number, 41);
});

test("failed refreshes preserve the last successful time, and only the selected branch bypasses the cache", async t => {
  const found = [pull(42, "next")];
  const { pulls, advance } = setup(t, found);
  const a = { address, branch }, b = { address, branch: "other" };
  advance();
  await pulls.of(address, branch);
  await pulls.of(address, b.branch);
  found[0].state = "CLOSED";
  for (let i = 0; i < 2; i++) {
    advance();
    pulls.gh.mock.mockImplementationOnce(async () => { throw new Error("offline"); });
    assert.equal((await pulls.of(address, branch, address, { soon: true })).state, "open");
    assert.deepEqual(pulls.freshness(a), { checkedAt: 2000, stale: true });
    assert.deepEqual(pulls.freshness(b), { checkedAt: 2000, stale: false });
    assert.equal((await pulls.of(address, branch)).state, "open");
  }
  assert.equal((await pulls.of(address, branch, address, { refresh: true })).state, "closed");
  assert.deepEqual(pulls.freshness(a), { checkedAt: 6000, stale: false });
  assert.equal((await pulls.of(address, b.branch)).state, "open");
  assert.equal(pulls.gh.mock.callCount(), 5);
});

test("a manual refresh follows a pending choice instead of reinstating the cached PR", async t => {
  const found = [pull(41, "main"), pull(42, "release")];
  const { pulls } = setup(t, found);
  await pulls.of(address, branch, address, { number: 41 });
  const reply = Promise.withResolvers();
  pulls.gh.mock.mockImplementationOnce(() => reply.promise);
  const choice = pulls.of(address, branch, address, { number: 42 });
  const refresh = pulls.of(address, branch, address, { refresh: true });
  reply.resolve(JSON.stringify(found));
  assert.equal((await choice).number, 42);
  assert.equal((await refresh).number, 42);
  assert.equal(pulls.into(address, branch, address), "release");
  assert.equal(pulls.gh.mock.callCount(), 2);
});

test("a missing gh login is not a stale PR, but never hides an existing snapshot", async t => {
  const { pulls, advance } = setup(t, [pull(42, "next")]);
  const login = async () => { throw Object.assign(new Error("git"), { exit: 4 }); };
  for (const host of [address, "https://git.example.test/team/shop"]) {
    pulls.gh.mock.mockImplementationOnce(login);
    assert.equal(await pulls.of(host, branch), null);
    assert.deepEqual(pulls.freshness({ address: host, branch }), { checkedAt: null, stale: false });
  }
  advance();
  await pulls.of(address, branch, address, { refresh: true });
  pulls.gh.mock.mockImplementationOnce(login);
  assert.equal((await pulls.of(address, branch, address, { refresh: true })).number, 42);
  assert.deepEqual(pulls.freshness({ address, branch }), { checkedAt: 2000, stale: true });
});

test("a refresh shares the pending lookup for the same branch and choice", async t => {
  const { pulls, advance } = setup(t, [pull(42, "next")]);
  const pending = Promise.withResolvers();
  pulls.gh.mock.mockImplementationOnce(() => pending.promise);
  const automatic = pulls.of(address, branch);
  const manual = pulls.of(address, branch, address, { refresh: true });
  advance();
  pending.resolve(JSON.stringify([{ ...pull(42, "next"), state: "MERGED" }]));
  assert.equal((await automatic).state, "merged");
  assert.equal((await manual).state, "merged");
  assert.equal(pulls.gh.mock.callCount(), 1);
  assert.deepEqual(pulls.freshness({ address, branch }), { checkedAt: 2000, stale: false });
});

test("an unreachable host reports a failed first lookup without inventing a PR or a timestamp", async t => {
  const { pulls } = setup(t, []);
  const host = "git@github-work:team/shop.git";
  pulls.gh.mock.mockImplementation(async () => { throw Object.assign(new Error("git"), { exit: 1, said: "error connecting to github-work" }); });
  for (const refresh of [false, true, true]) {
    assert.equal(await pulls.of(host, branch, host, { refresh }), null);
    assert.deepEqual(pulls.freshness({ address: host, branch }), { checkedAt: null, stale: true });
  }
});
