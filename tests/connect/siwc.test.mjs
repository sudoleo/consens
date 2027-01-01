/** "Continue with ChatGPT" against a pretend OpenAI: no real account is involved anywhere here. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { createHash, generateKeyPairSync, sign } from "node:crypto";

import { ChatGPTAccount, PLAN_SCOPE } from "../../connect/providers/siwc.mjs";
import { sleep, tempDir } from "./helpers.mjs";

const ISSUER = "https://auth.fake";
const endpoints = { issuer: ISSUER, authorize: `${ISSUER}/authorize`, token: `${ISSUER}/token`, discovery: `${ISSUER}/d`, resource: "https://api.fake/v1" };
const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const others = generateKeyPairSync("rsa", { modulusLength: 2048 });

class OpenAI {
  constructor() {
    Object.assign(this, { claims: {}, key: keys.privateKey, posts: [], refreshes: 0, revoked: [], expires: 3600, scope: `openid ${PLAN_SCOPE}`, refreshError: null, slow: 0, revokeStatus: 200 });
  }

  idToken(more) {
    const part = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const now = Math.floor(Date.now() / 1000);
    const body = `${part({ alg: "RS256", kid: "k" })}.${part({ iss: ISSUER, aud: "issued-client", sub: "user", email: "max.muster@example.org", exp: now + 600, nonce: this.nonce, ...more })}`;
    return `${body}.${sign("sha256", Buffer.from(body), this.key).toString("base64url")}`;
  }

  fetch = async (url, options = {}) => {
    const reply = (value, status = 200) => new Response(JSON.stringify(value), { status });
    if (url === endpoints.discovery) return reply({ jwks_uri: `${ISSUER}/jwks`, revocation_endpoint: `${ISSUER}/revoke` });
    if (url === `${ISSUER}/jwks`) return reply({ keys: [{ ...keys.publicKey.export({ format: "jwk" }), kid: "k" }] });
    const fields = Object.fromEntries(options.body);
    this.posts.push({ url, ...fields });
    if (url === `${ISSUER}/revoke`) {
      this.revoked.push(fields.token);
      return reply({}, this.revokeStatus);
    }
    if (fields.grant_type === "refresh_token") {
      this.refreshes += 1;
      if (this.slow) await sleep(this.slow);
      if (this.refreshError) return reply({ error: this.refreshError }, 400);
      return reply({ access_token: `access-${this.refreshes}`, refresh_token: `refresh-${this.refreshes}`, expires_in: 3600, scope: this.scope });
    }
    return reply({ access_token: "access-0", refresh_token: "refresh-0", expires_in: this.expires, scope: this.scope, id_token: this.idToken(this.claims) });
  };

  /** What the browser would do: follow the address and come back with a code. */
  browser = (change = {}) => async (address) => {
    this.asked = Object.fromEntries(new URL(address).searchParams);
    this.nonce = this.asked.nonce;
    const back = new URL(this.asked.redirect_uri);
    for (const [name, value] of Object.entries({ code: "code", state: this.asked.state, client_id: "issued-client", ...change })) if (value !== null) back.searchParams.set(name, value);
    this.answer = await fetch(back);
  };
}

const setup = (t) => {
  const openai = new OpenAI();
  const dir = path.join(tempDir(t), "chatgpt");
  return { openai, dir, account: new ChatGPTAccount(dir, { endpoints, fetch: openai.fetch }) };
};

test("sign in, with everything the way back has to prove", async (t) => {
  const { openai, dir, account } = setup(t);
  assert.equal((await account.signIn(openai.browser())).state, "ready");
  const { asked } = openai;
  assert.deepEqual([asked.client_id, asked.agent_name_hint, asked.code_challenge_method], ["dynamic_agent_client", "consens", "S256"]);
  assert.match(asked.redirect_uri, /^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/);
  const [exchange] = openai.posts;
  assert.equal(createHash("sha256").update(exchange.code_verifier).digest("base64url"), asked.code_challenge);
  assert.deepEqual([exchange.client_id, exchange.redirect_uri], ["issued-client", asked.redirect_uri]);
  assert.equal(await account.accessToken(), "access-0");
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
    for (const name of fs.readdirSync(dir)) assert.equal(fs.statSync(path.join(dir, name)).mode & 0o777, 0o600, name);
  }
  // Signing in again reuses the client OpenAI issued and this computer's id.
  const host = asked.ext_agent_host_id;
  await account.signIn(openai.browser());
  assert.deepEqual([openai.asked.client_id, openai.asked.agent_name_hint, openai.asked.ext_agent_host_id], ["issued-client", undefined, host]);
});

test("a wrong state is turned away and the real answer still counts", async (t) => {
  const { openai, account } = setup(t);
  const done = account.signIn(async (address) => {
    await openai.browser({ state: "guess" })(address);
    assert.equal(openai.answer.status, 400);
    await openai.browser()(address);
  });
  assert.equal((await done).state, "ready");
});

test("forged or foreign identities are refused", async (t) => {
  const now = Math.floor(Date.now() / 1000);
  for (const claims of [{ nonce: "other" }, { aud: "someone" }, { iss: "https://evil" }, { exp: now - 600 }, { sub: "" }]) {
    const { openai, account } = setup(t);
    openai.claims = claims;
    await assert.rejects(account.signIn(openai.browser()), { code: "provider_error" }, JSON.stringify(claims));
    assert.equal(account.status().state, "signed_out");
  }
  const { openai, account } = setup(t);
  openai.key = others.privateKey;
  await assert.rejects(account.signIn(openai.browser()), { code: "provider_error" });
});

test("no issued client, a refusal and a cancel end the attempt", async (t) => {
  const { openai, account } = setup(t);
  await assert.rejects(account.signIn(openai.browser({ client_id: null })), { code: "provider_error" });
  await assert.rejects(account.signIn(openai.browser({ error: "access_denied" })), { code: "cancelled" });
  await assert.rejects(account.signIn(async () => account.cancel()), { code: "cancelled" });
});

test("a sign-in without plan use is not eligible", async (t) => {
  const { openai, account } = setup(t);
  openai.scope = "openid";
  assert.deepEqual((({ state, detail }) => [state, detail])(await account.signIn(openai.browser())), ["error", "not_eligible"]);
  await assert.rejects(account.accessToken(), { code: "not_eligible" });
});

test("the rotating token is renewed once, however many ask", async (t) => {
  const { openai, dir, account } = setup(t);
  openai.expires = 60;
  await account.signIn(openai.browser());
  openai.slow = 50;
  const second = new ChatGPTAccount(dir, { endpoints, fetch: openai.fetch });
  const tokens = await Promise.all([account.accessToken(), second.accessToken(), account.accessToken()]);
  assert.deepEqual([tokens, openai.refreshes], [["access-1", "access-1", "access-1"], 1]);
  assert.equal(openai.posts.at(-1).refresh_token, "refresh-0");
  assert.equal(account.record().refresh_token, "refresh-1");
});

test("a refused renewal signs out, a hiccup does not", async (t) => {
  const { openai, account } = setup(t);
  openai.expires = 10;
  await account.signIn(openai.browser());
  openai.refreshError = "temporarily_unavailable";
  await assert.rejects(account.accessToken());
  assert.equal(account.status().state, "ready");
  openai.refreshError = "refresh_token_reused";
  await assert.rejects(account.accessToken(), { code: "signed_out" });
  assert.equal(account.status().state, "signed_out");
});

test("signing out revokes at OpenAI and forgets here either way", async (t) => {
  const { openai, dir, account } = setup(t);
  await account.signIn(openai.browser());
  assert.equal(await account.signOut(), true);
  assert.deepEqual(openai.revoked, ["refresh-0"]);
  await account.signIn(openai.browser());
  openai.revokeStatus = 503;
  assert.equal(await account.signOut({ attempts: 2, pause: 1 }), false);
  const left = fs.readdirSync(dir).map((name) => fs.readFileSync(path.join(dir, name), "utf8")).join("");
  assert.ok(!/access-0|refresh-0|id_token/.test(left));
});

test("after signing out, and where the account is no good, OpenAI is not told of the last one", async (t) => {
  const { openai, account } = setup(t);
  const fresh = () => [openai.asked.client_id, openai.asked.login_hint, openai.asked.id_token_hint];
  const first = ["dynamic_agent_client", undefined, undefined];
  await account.signIn(openai.browser());
  await account.signOut();
  openai.claims = { ...openai.claims, sub: "another" };
  assert.equal((await account.signIn(openai.browser())).state, "ready");
  assert.deepEqual(fresh(), first);
  // The tokens ran out, and somebody else signs in with the client of the last one.
  account.forgetTokens();
  openai.claims = { ...openai.claims, sub: "a third" };
  await assert.rejects(account.signIn(openai.browser()), { code: "provider_error" });
  assert.equal(openai.asked.client_id, "issued-client");
  openai.scope = "openid";
  await account.signIn(openai.browser());
  assert.deepEqual(fresh(), first);
  await account.signIn(openai.browser());
  assert.deepEqual(fresh(), first, "not eligible");
});

test("a closed page opens again, and its answer counts", async (t) => {
  const { openai, account } = setup(t);
  const opened = [];
  await account.reopen(async () => assert.fail("nothing to open"));
  const done = account.signIn(async (address) => { opened.push(address); });
  while (!opened.length) await new Promise((resolve) => { setTimeout(resolve, 5); });
  await account.reopen(async (address) => { opened.push(address); await openai.browser()(address); });
  assert.equal((await done).state, "ready");
  assert.equal(opened[0], opened[1]);
});

test("without an email, the verified subject distinguishes accounts without revealing it", async (t) => {
  async function owner(sub, workspace = "workspace") {
    const { openai, account } = setup(t);
    openai.claims = { email: "", sub, chatgpt_account_id: workspace };
    await account.signIn(openai.browser());
    const status = account.status();
    assert.equal(status.email, "");
    assert.match(status.owner, /^[0-9a-f]{16}$/);
    return status.owner;
  }
  const first = await owner("User");
  assert.equal(await owner("User"), first);
  assert.notEqual(await owner("user"), first);
  assert.notEqual(await owner("User", "second"), first);
  assert.notEqual(await owner("User", ""), await owner("User", ""));
});

test("signing out during an exchange keeps its late reply from replacing the next account", async (t) => {
  const { openai, account } = setup(t);
  const exchange = account.exchange.bind(account);
  const ready = Promise.withResolvers(), held = Promise.withResolvers();
  account.exchange = async (...args) => {
    const record = await exchange(...args);
    ready.resolve();
    await held.promise;
    return record;
  };
  const old = account.signIn(openai.browser());
  await ready.promise;
  await account.signOut();
  account.exchange = exchange;
  openai.claims = { sub: "second", email: "second@example.org" };
  await account.signIn(openai.browser());
  held.resolve();
  await assert.rejects(old, { code: "cancelled" });
  assert.equal(account.status().email, "second@example.org");
});

test("switching registrations discards the previous tokens only after the new sign-in succeeds", async t => {
  const { openai, account } = setup(t);
  account.save({ client_id: "previous", id_token: "hint", email: "old@example.org", access_token: "old",
    refresh_token: "old-refresh", expires_at: Date.now() / 1000 + 3000, scopes: [PLAN_SCOPE] });
  const old = account.file;
  await assert.rejects(account.signIn(openai.browser({ error: "access_denied" }), { another: true }), { code: "cancelled" });
  assert.equal(await account.accessToken(), "old");
  await account.signIn(openai.browser(), { another: true });
  assert.equal(openai.asked.client_id, "dynamic_agent_client");
  assert.equal(await account.accessToken(), "access-0");
  assert.ok(!fs.existsSync(old));
  assert.ok(!fs.existsSync(account.renewed));
});

test("only an explicit expiration is reported as an expired login", async t => {
  const { openai, account } = setup(t);
  openai.expires = 10;
  await account.signIn(openai.browser());
  openai.refreshError = "refresh_token_expired";
  await assert.rejects(account.accessToken());
  assert.equal(account.status().detail, "login_expired");
});

test("two sign-ins sharing a folder cannot replace a registration chosen while the browser was open", async t => {
  const { openai, dir, account } = setup(t);
  await account.signIn(openai.browser());
  const second = new ChatGPTAccount(dir, { endpoints, fetch: openai.fetch });
  const ready = Promise.withResolvers(), resume = Promise.withResolvers();
  const first = account.signIn(openai.browser(), { another: true, validate: async () => {
    ready.resolve();
    await resume.promise;
  } });
  await ready.promise;
  openai.claims = { sub: "second", email: "second@example.org" };
  const chosen = await second.signIn(openai.browser(), { another: true });
  resume.resolve();
  await assert.rejects(first, { code: "cancelled" });
  assert.equal(account.registration, chosen.registration);
  assert.equal(account.status().email, "second@example.org");
});
