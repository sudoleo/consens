/**
 * "Continue with ChatGPT" for open-source apps, step by step as documented at
 * developers.openai.com/siwc/token-sharing-open-source. Tokens stay in
 * ~/.consens/chatgpt with owner-only rights and are never logged or printed.
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { createHash, createPublicKey, randomBytes, randomUUID, timingSafeEqual, verify } from "node:crypto";

import { readAddress } from "../control.mjs";
import { forgetIn, noSpace, readJson, replace, reserve, writeJson } from "../paths.mjs";

export const OPENAI = {
  issuer: "https://auth.openai.com",
  authorize: "https://auth.openai.com/api/accounts/authorize",
  token: "https://auth.openai.com/api/accounts/oauth/token",
  discovery: "https://auth.openai.com/.well-known/openid-configuration",
  resource: "https://api.openai.com/v1",
};
const FIRST_CLIENT = "dynamic_agent_client";
export const AGENT_NAME = "consens";
export const PLAN_SCOPE = "chatgpt.tokens.use.direct";
const SCOPES = `openid profile email offline_access resource.invoke ${PLAN_SCOPE}`;
const CALLBACK = "/auth/callback";
const ATTEMPT_TIMEOUT = 10 * 60 * 1000;
const REFRESH_BEFORE = 10 * 60;
const LOCK_STALE = 60_000;

const UNUSABLE = new Set([
  "invalid_grant", "invalid_refresh_token", "token_expired", "refresh_token_expired",
  "refresh_token_invalidated", "refresh_token_reused",
]);

export function unreachable(error) {
  return ["ENETUNREACH", "EHOSTUNREACH", "ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "ENETDOWN"].includes(error?.cause?.code || error?.code);
}

/** `code` is one of our own words. Provider text never travels in it. */
export class SignInError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

const now = () => Math.floor(Date.now() / 1000);
const random = () => randomBytes(32).toString("base64url");
const same = (a, b) => {
  const [left, right] = [a, b].map((value) => createHash("sha256").update(String(value ?? "")).digest());
  return timingSafeEqual(left, right);
};

/**
 * Different programs of ours (service, token helper, doctor) must not use the
 * same rotating token at once. `regardless` of a full disk is for signing out.
 */
async function locked(file, work, { regardless = false } = {}) {
  const deadline = Date.now() + 45_000;
  for (;;) {
    try {
      fs.closeSync(fs.openSync(file, "wx", 0o600));
      break;
    } catch (error) {
      if (regardless && noSpace(error)) return work();
      if (error.code !== "EEXIST") throw error;
      let age = 0;
      try {
        age = Date.now() - fs.statSync(file).mtimeMs;
      } catch { /* released in between */ }
      if (age > LOCK_STALE) fs.rmSync(file, { force: true });
      else if (Date.now() > deadline) throw new SignInError("provider_busy");
      else await new Promise((resolve) => { setTimeout(resolve, 100); });
    }
  }
  try {
    return await work();
  } finally {
    // A cleanup error cannot undo a committed registration or a token rotation.
    try { fs.rmSync(file, { force: true }); } catch { /* lock expires */ }
  }
}

const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 16);

function identity(record) {
  const { issuer, subject, user, workspace, client_id: client } = record;
  // A subject alone can span several workspaces. Keep an ambiguous grant local to its registration.
  return digest(issuer && subject && workspace ? [issuer, subject, user, workspace] : [issuer, subject, client, record.registration]);
}

export class ChatGPTAccount {
  constructor(dir, { endpoints = OPENAI, fetch: request = globalThis.fetch } = {}) {
    this.dir = dir;
    this.endpoints = endpoints;
    this.request = request;
    this.attempt = null;
    this.lockFile = path.join(dir, "refresh.lock");
    this.renewed = path.join(dir, "renewed.json");
    this.unsaved = null;
  }

  get file() {
    const active = readJson(path.join(this.dir, "active.json"), null, { damaged: null });
    return /^[a-f0-9]{16}$/.test(active?.account || "") ? path.join(this.dir, `${active.account}.json`) : null;
  }

  get registration() {
    const file = this.file;
    return file && path.basename(file, ".json");
  }

  // A renewal interrupted before its rename belongs only to the same registration.
  pending(record) {
    if (!record?.client_id) return null;
    const renewed = readJson(this.renewed, null, { damaged: null });
    return renewed?.client_id === record.client_id && renewed.registration === record.registration ? renewed : null;
  }

  /** Each token works once, so the newest place counts: memory, then what a full disk kept from moving, then the file. */
  record(file = this.file) {
    if (this.unsaved && this.unsavedFile === file) return this.unsaved;
    const record = file ? readJson(file, null, { damaged: null }) : null;
    return this.pending(record) || record;
  }

  /** Brings the newest tokens into their file. What a crash left half done is no JSON and goes. */
  settle() {
    if (this.unsaved && this.unsavedFile !== this.file) this.unsaved = null;
    if (this.unsaved) {
      writeJson(this.file, this.unsaved);
      fs.rmSync(this.renewed, { force: true });
      this.unsaved = null;
    } else if (this.file && this.pending(readJson(this.file, null, { damaged: null }))) replace(this.renewed, this.file);
    else fs.rmSync(this.renewed, { force: true });
  }

  save(record) {
    this.settle();
    const previous = this.file;
    // The pointer and the file format are also read by older versions during rollback.
    const account = randomBytes(8).toString("hex");
    const next = path.join(this.dir, `${account}.json`);
    writeJson(next, { ...record, registration: account });
    try {
      writeJson(path.join(this.dir, "active.json"), { account });
    } catch (error) {
      try { fs.rmSync(next, { force: true }); } catch { /* never activated */ }
      throw error;
    }
    if (previous) {
      try { fs.rmSync(previous, { force: true }); } catch { /* inactive, never consulted */ }
    }
    return account;
  }

  hostId() {
    const file = path.join(this.dir, "host.json");
    const known = readJson(file, null, { damaged: null })?.ext_agent_host_id;
    if (known) return known;
    const id = `urn:uuid:${randomUUID()}`;
    writeJson(file, { ext_agent_host_id: id });
    return id;
  }

  status(record = this.record()) {
    if (!record?.refresh_token) return { state: "signed_out", detail: record?.expired ? "login_expired" : "signed_out", email: "" };
    if (!record.scopes?.includes(PLAN_SCOPE)) return { state: "error", detail: "not_eligible", email: record.email };
    // Existing approvals stay valid for the untouched legacy registration only.
    const owner = record.registration ? identity(record) : !record.email && record.subject && digest([record.issuer, record.subject]);
    return { state: "ready", detail: "", email: record.email, ...(owner ? { owner } : {}) };
  }

  /**
   * Opens OpenAI's own page in the browser and waits for its answer on
   * 127.0.0.1. `open` gets the address; nothing else ever sees it.
   */
  async signIn(open, { another = false, validate, beforeCommit } = {}) {
    if (this.attempt) throw new SignInError("busy");
    // An account that may not be used here is not offered once more.
    const known = another || this.status().detail === "not_eligible" ? null : this.record();
    const attempt = { state: random(), nonce: random(), verifier: random(), known };
    this.attempt = attempt;
    let server;
    let timer;
    try {
      const callback = new Promise((resolve, reject) => {
        server = http.createServer((request, response) => this.answer(request, response, attempt, resolve));
        timer = setTimeout(() => reject(new SignInError("login_expired")), ATTEMPT_TIMEOUT);
        attempt.cancel = () => reject(new SignInError("cancelled"));
      });
      callback.catch(() => {});
      await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
      });
      if (attempt !== this.attempt) throw new SignInError("cancelled");
      attempt.redirect = `http://127.0.0.1:${server.address().port}${CALLBACK}`;
      attempt.address = this.authorizeUrl(attempt);
      try {
        await open(attempt.address);
      } catch {
        throw new SignInError("browser_failed");
      }
      const query = await callback;
      if (query.get("error")) throw new SignInError(query.get("error") === "access_denied" ? "cancelled" : "provider_error");
      const record = await this.exchange(attempt, query);
      // Signing out may overtake the exchange after the browser has already answered.
      if (!record.refresh_token) throw new SignInError("provider_error");
      // The candidate stays in memory until its grant and model access have been confirmed.
      if (validate) {
        if (!record.scopes?.includes(PLAN_SCOPE)) throw new SignInError("plan_permission");
        await validate(record.access_token);
      }
      // The token helper may still be renewing the previous registration.
      const registration = await locked(this.lockFile, () => {
        if (attempt !== this.attempt) throw new SignInError("cancelled");
        beforeCommit?.();
        return this.save(record);
      });
      return { ...this.status({ ...record, registration }), registration };
    } finally {
      clearTimeout(timer);
      server?.close();
      server?.closeAllConnections?.();
      if (this.attempt === attempt) this.attempt = null;
    }
  }

  cancel() {
    this.attempt?.cancel?.();
    this.attempt = null;
  }

  /** The page of the sign-in that is waited for once more, for whoever closed it. */
  async reopen(open) {
    if (this.attempt?.address) await open(this.attempt.address);
  }

  authorizeUrl(attempt) {
    const { known } = attempt;
    const query = new URLSearchParams({
      client_id: known?.client_id || FIRST_CLIENT,
      ...(known?.client_id ? {} : { agent_name_hint: AGENT_NAME }),
      ext_agent_host_id: this.hostId(),
      ...(known?.id_token ? { id_token_hint: known.id_token } : {}),
      ...(known?.email ? { login_hint: known.email } : {}),
      response_type: "code",
      redirect_uri: attempt.redirect,
      scope: SCOPES,
      resource: this.endpoints.resource,
      state: attempt.state,
      nonce: attempt.nonce,
      code_challenge_method: "S256",
      code_challenge: createHash("sha256").update(attempt.verifier).digest("base64url"),
    });
    return `${this.endpoints.authorize}?${query}`;
  }

  /** A wrong or repeated callback gets an error page and leaves the waiting attempt alone. */
  answer(request, response, attempt, resolve) {
    const url = readAddress(request.url, attempt.redirect);
    const expected = request.method === "GET" && url?.pathname === CALLBACK
      && request.headers.host === new URL(attempt.redirect).host && same(url.searchParams.get("state"), attempt.state);
    response.writeHead(expected ? 200 : 400, {
      "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer",
      "content-security-policy": "default-src 'none'", connection: "close",
    });
    response.end(expected
      ? "<!doctype html><title>consens</title><p>Du kannst dieses Fenster schließen und zu consens zurückgehen.</p><p>You can close this window and go back to consens.</p>"
      : "<!doctype html><title>consens</title><p>Diese Anmeldung ist nicht mehr gültig. This sign-in is no longer valid.</p>");
    if (expected) resolve(url.searchParams);
  }

  async exchange(attempt, query) {
    const { known } = attempt;
    const issued = query.get("client_id");
    if (known?.client_id && issued && issued !== known.client_id) throw new SignInError("provider_error");
    const clientId = known?.client_id || issued;
    if (!clientId || clientId === FIRST_CLIENT || !query.get("code")) throw new SignInError("provider_error");
    const tokens = await this.post(this.endpoints.token, {
      grant_type: "authorization_code", client_id: clientId, code: query.get("code"), code_verifier: attempt.verifier,
      redirect_uri: attempt.redirect, resource: this.endpoints.resource,
    });
    const claims = await this.verifyIdToken(tokens.id_token, { clientId, nonce: attempt.nonce });
    if (attempt !== this.attempt) throw new SignInError("cancelled");
    if (known?.subject && known.subject !== claims.sub) {
      // A client stays bound to its account. The next try gets one of its own.
      this.forgetAccount();
      throw new SignInError("provider_error");
    }
    const auth = claims["https://api.openai.com/auth"];
    const workspace = auth?.chatgpt_account_id ?? claims.chatgpt_account_id;
    const user = auth?.chatgpt_user_id ?? claims.chatgpt_user_id;
    return this.withTokens({
      workspace: typeof workspace === "string" ? workspace : "", user: typeof user === "string" ? user : "",
      email: typeof claims.email === "string" ? claims.email : "", issuer: claims.iss, subject: claims.sub,
      client_id: clientId, ext_agent_host_id: this.hostId(),
    }, tokens);
  }

  withTokens(record, tokens) {
    if (typeof tokens.access_token !== "string" || !tokens.access_token) throw new SignInError("provider_error");
    return {
      ...record,
      id_token: tokens.id_token || record.id_token,
      access_token: tokens.access_token,
      refresh_token: tokens.refresh_token || record.refresh_token,
      token_type: "Bearer",
      expires_in: Number(tokens.expires_in) || 3600,
      earliest_refresh_at: Number(tokens.earliest_refresh_at) || null,
      scopes: tokens.scope ? String(tokens.scope).split(" ").sort() : record.scopes || [],
      saved_at: new Date().toISOString(),
      expires_at: now() + (Number(tokens.expires_in) || 3600),
    };
  }

  async post(url, fields) {
    let response;
    try {
      response = await this.request(url, {
        method: "POST", body: new URLSearchParams(fields), redirect: "error", signal: AbortSignal.timeout(30_000),
        headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      });
    } catch (error) {
      throw new SignInError(unreachable(error) ? "network_unreachable" : "provider_busy");
    }
    const body = await response.json().catch(() => ({}));
    if (response.ok) return body;
    const code = typeof body.error === "string" ? body.error : body.error?.code;
    if (UNUSABLE.has(code)) throw new SignInError(code.endsWith("_expired") ? "login_expired" : "signed_out");
    throw new SignInError(response.status >= 500 || response.status === 429 ? "provider_busy" : "provider_error");
  }

  async getJson(url) {
    try {
      const response = await this.request(url, { redirect: "error", signal: AbortSignal.timeout(30_000) });
      if (response.ok) return await response.json();
    } catch (error) {
      if (unreachable(error)) throw new SignInError("network_unreachable");
    }
    throw new SignInError("provider_busy");
  }

  async verifyIdToken(token, { clientId, nonce }) {
    const [head, body, signature] = String(token || "").split(".");
    const decode = (part) => {
      try {
        return JSON.parse(Buffer.from(part || "", "base64url").toString("utf8"));
      } catch {
        throw new SignInError("provider_error");
      }
    };
    const header = decode(head);
    const claims = decode(body);
    const algorithm = { RS256: "sha256", ES256: "sha256" }[header.alg];
    const { jwks_uri: jwksUri } = await this.getJson(this.endpoints.discovery);
    if (new URL(jwksUri).origin !== new URL(this.endpoints.issuer).origin) throw new SignInError("provider_error");
    const { keys } = await this.getJson(jwksUri);
    const jwk = (keys || []).find((key) => key.kid === header.kid && key.kty === (header.alg === "ES256" ? "EC" : "RSA"));
    if (!algorithm || !jwk || !signature) throw new SignInError("provider_error");
    const valid = verify(
      algorithm, Buffer.from(`${head}.${body}`),
      { key: createPublicKey({ key: jwk, format: "jwk" }), dsaEncoding: "ieee-p1363" },
      Buffer.from(signature, "base64url"),
    );
    const audience = [claims.aud].flat();
    if (!valid || claims.iss !== this.endpoints.issuer || !audience.includes(clientId) || !(claims.exp > now() - 60)
      || !same(claims.nonce, nonce) || typeof claims.sub !== "string" || !claims.sub) throw new SignInError("provider_error");
    return claims;
  }

  /** A usable access token, renewed shortly before it expires. */
  async accessToken({ margin = REFRESH_BEFORE, registration = this.registration } = {}) {
    const bound = () => {
      const file = this.file;
      if (!file || registration !== path.basename(file, ".json")) throw new SignInError("signed_out");
      return this.record(file);
    };
    const usable = () => {
      const record = bound();
      if (!record?.refresh_token) throw new SignInError("signed_out");
      if (!record.scopes?.includes(PLAN_SCOPE)) throw new SignInError("not_eligible");
      const left = record.expires_at - now();
      const early = record.earliest_refresh_at && record.earliest_refresh_at > now();
      return left > margin || (left > 30 && early) ? record.access_token : null;
    };
    const current = usable();
    if (current && !this.unsaved) return current;
    try {
      return await locked(this.lockFile, async () => {
        bound();
        this.settle();
        return usable() || await this.renew();
      });
    } catch (error) {
      const record = bound();
      if (record?.refresh_token && record.expires_at - now() > 30) return record.access_token;
      throw noSpace(error) ? new SignInError("disk_full") : error;
    }
  }

  /** The room for the new tokens comes first: once OpenAI has answered, the old one is spent. */
  async renew() {
    const record = this.record();
    const room = reserve(this.file, this.renewed);
    let next;
    try {
      next = this.withTokens(record, await this.post(this.endpoints.token, {
        grant_type: "refresh_token", client_id: record.client_id, refresh_token: record.refresh_token,
        resource: this.endpoints.resource,
      }));
    } catch (error) {
      room.drop();
      if (["signed_out", "login_expired"].includes(error.code)) this.forgetTokens(error.code === "login_expired");
      throw error;
    }
    this.unsavedFile = this.file;
    this.unsaved = next;
    try {
      room.write(next);
      this.unsaved = null;
      room.settle();
    } catch { /* stays where it is until the next call */ }
    return next.access_token;
  }

  /** Signed out by the user: the next sign-in may be another account, which OpenAI does not offer to a client that names this one. */
  forgetAccount() {
    this.unsaved = null;
    const { file } = this;
    for (const name of [file, this.renewed, path.join(this.dir, "active.json")]) if (name) fs.rmSync(name, { force: true });
  }

  /** The registration stays: signing in again reuses the issued client and this host's id. */
  forgetTokens(expired = false) {
    const record = this.record();
    if (!record) return;
    const { client_id, email, issuer, subject, ext_agent_host_id } = record;
    this.unsaved = null;
    forgetIn(this.file, { client_id, email, issuer, subject, ext_agent_host_id, expired });
    fs.rmSync(this.renewed, { force: true });
  }

  /** Resolves to false when OpenAI could not be reached and only this computer forgot the tokens. */
  async signOut({ attempts = 3, pause = 1000 } = {}) {
    this.cancel();
    if (!this.record()?.refresh_token) {
      this.forgetAccount();
      return true;
    }
    return locked(this.lockFile, async () => {
      const record = this.record();
      let revoked = false;
      for (let i = 0; i < attempts && !revoked; i += 1) {
        if (i) await new Promise((resolve) => { setTimeout(resolve, pause * 2 ** (i - 1)); });
        try {
          const { revocation_endpoint: endpoint } = await this.getJson(this.endpoints.discovery);
          if (new URL(endpoint).origin !== new URL(this.endpoints.issuer).origin) break;
          const response = await this.request(endpoint, {
            method: "POST", redirect: "error", signal: AbortSignal.timeout(15_000),
            body: new URLSearchParams({ token: record.refresh_token, token_type_hint: "refresh_token", client_id: record.client_id }),
          });
          revoked = response.status === 200;
          if (response.status < 500 && !revoked) break;
        } catch { /* next attempt */ }
      }
      this.forgetAccount();
      return revoked;
    }, { regardless: true });
  }
}
