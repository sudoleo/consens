/**
 * One local receiver per setup. The link identifies the receiver's challenge.
 * The verifier for that challenge stays in the app until it talks to consens.
 */
import http from "node:http";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

import { readAddress } from "./control.mjs";

const LIFETIME = 10 * 60_000;
const POLL = 25_000;
const GOODBYE = 3000;

const same = (given, wanted) => {
  const [a, b] = [Buffer.from(String(given || "")), Buffer.from(wanted)];
  return a.length === b.length && timingSafeEqual(a, b);
};

const hash = text => createHash("sha256").update(text).digest("hex");
const HEX = /^[0-9a-f]{64}$/;
const PATH = "/consens/setup";

function notice(response, german, target, used) {
  const title = german ? "Seite aktualisieren" : "Refresh page";
  const refresh = german ? "Aktualisiere die Seite, um die Einrichtung fortzusetzen." : "Refresh the page to continue setup.";
  const expired = german ? "Dieser Link gilt nicht mehr. Starte die Verbindung in der App von consens auf diesem Computer erneut."
    : "This link is no longer valid. Start the connection again in the consens app on this computer.";
  const taken = german ? "Dieser Link wurde schon verwendet. Mach in der App von consens auf diesem Computer weiter."
    : "This link has already been used. Continue in the consens app on this computer.";
  const button = target ? `<a href="${target.replaceAll("&", "&amp;").replaceAll('"', "&quot;")}">${title}</a>` : "";
  const nonce = randomBytes(16).toString("base64");
  response.writeHead(200, {
    "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer",
    "content-security-policy": `default-src 'none'; style-src 'nonce-${nonce}'; frame-ancestors 'none'; base-uri 'none'`,
  });
  response.end(`<!doctype html><html lang="${german ? "de" : "en"}"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>consens</title>
<style nonce="${nonce}">:root{color-scheme:light dark;font:16px/1.5 system-ui}body{display:grid;place-items:center;min-height:100dvh;margin:0}main{max-width:22rem;text-align:center;padding:24px}strong{font-size:22px;letter-spacing:-.04em}a{display:inline-block;margin-top:8px;padding:12px 28px;border-radius:28px;background:CanvasText;color:Canvas;text-decoration:none;font-weight:600}</style>
<main><strong>consens</strong><p>${target ? refresh : used ? taken : expired}</p>${button}</main></html>`);
}

export class Arrival {
  constructor({ base, lifetime = LIFETIME, onExpire }) {
    Object.assign(this, { base, lifetime, onExpire, verifier: randomBytes(32).toString("base64url"), end: null, waiting: new Set() });
    this.challenge = hash(this.verifier);
    this.state = hash("consens-desktop-1:" + this.challenge);
    this.code = new Promise((resolve, reject) => { Object.assign(this, { take: resolve, refuse: reject }); });
    this.code.catch(() => {});
  }

  /** Resolves to the page to open in the browser. */
  async start() {
    this.server = http.createServer((request, response) => this.answer(request, response));
    await new Promise((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(0, "127.0.0.1", resolve);
    });
    this.opened = Date.now();
    this.timer = setTimeout(() => {
      this.settle({ over: true });
      this.onExpire?.();
    }, this.lifetime);
    this.host = `127.0.0.1:${this.server.address().port}`;
    this.url = `${this.base}/app?connect=desktop&port=${this.server.address().port}&state=${this.state}&opened=${this.opened}`;
    return this.url;
  }

  answer(request, response) {
    const url = readAddress(request.url, "http://127.0.0.1");
    const ours = url && request.headers.host === this.host;
    if (ours && request.method === "GET" && url.pathname === "/pair") {
      const match = url.searchParams.getAll("state").length === 1 && same(url.searchParams.get("state"), this.state);
      const next = this.taken ? "/over" : "/refresh";
      const location = match && this.live() ? `${next}?state=${this.state}` : "/over";
      response.writeHead(303, { location, "cache-control": "no-store", "referrer-policy": "no-referrer" }).end();
      return;
    }
    if (ours && request.method === "GET" && ["/refresh", "/over"].includes(url.pathname)) {
      const match = same(url.searchParams.get("state"), this.state) && this.live();
      const target = match && !this.taken && url.pathname === "/refresh" ? this.url : "";
      return notice(response, /^de/i.test(request.headers["accept-language"] || ""), target, match && this.taken);
    }
    const origin = new URL(this.base).origin;
    if (!ours || url.pathname !== PATH || request.headers.origin !== origin) {
      response.writeHead(400, { "content-type": "text/plain", "cache-control": "no-store" }).end("consens");
      return;
    }
    response.setHeader("Access-Control-Allow-Origin", origin);
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("Content-Type", "application/json");
    if (request.method === "OPTIONS") {
      response.writeHead(204, { "Access-Control-Allow-Methods": "GET, POST", "Access-Control-Allow-Private-Network": "true" }).end();
      return;
    }
    if (request.method === "GET" && this.taken && same(url.searchParams.get("wait"), this.ticket)) {
      this.poll(response);
      return;
    }
    if (request.method === "GET" && !url.search && this.live()) {
      response.end(JSON.stringify({ challenge: this.challenge, used: Boolean(this.taken) }));
      return;
    }
    if (request.method !== "POST" || !/^text\/plain(?:;|$)/i.test(request.headers["content-type"] || "")) {
      response.writeHead(400).end("{}");
      return;
    }
    let body = "";
    request.on("data", chunk => { if (body.length <= 256) body += chunk; });
    request.on("end", () => {
      if (this.ticket && same(body, "cancel " + this.ticket)) {
        response.end("{}");
        if (this.live()) {
          this.settle({ over: true });
          this.onExpire?.();
        }
        return;
      }
      const [state, code, check, ...rest] = body.split("\n");
      if (!this.live() || !same(state, this.state) || !/^[A-Z0-9]{5}-[A-Z0-9]{5}$/.test(code) || !HEX.test(check) || rest.length) {
        response.writeHead(400).end("{}");
      } else if (this.taken) {
        response.end('{"used":true}');
      } else {
        this.taken = true;
        this.check = check;
        this.ticket = randomBytes(16).toString("hex");
        this.take(code);
        response.end(JSON.stringify({ ticket: this.ticket }));
      }
    });
  }

  matches(code, account, number) {
    return Boolean(number && this.check && same(this.check, hash(JSON.stringify([code, account, number]))));
  }

  live() {
    const age = Date.now() - this.opened;
    return !this.end && age >= 0 && age < this.lifetime;
  }

  poll(response) {
    const reply = () => {
      clearTimeout(timer);
      this.waiting.delete(reply);
      response.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(this.end || {}));
      if (this.end) this.close();
    };
    const timer = setTimeout(reply, this.end ? 0 : POLL);
    this.waiting.add(reply);
    response.on("close", () => { clearTimeout(timer); this.waiting.delete(reply); });
    if (this.end) reply();
  }

  /** The originating tab may still be between two polls. */
  settle(end) {
    if (this.end) return;
    this.end = end;
    clearTimeout(this.timer);
    this.refuse(Object.assign(new Error("over"), { code: "over" }));
    for (const reply of [...this.waiting]) reply();
    // The page may be between two questions, or gone.
    this.last = setTimeout(() => this.close(), this.taken ? GOODBYE : 0);
  }

  close() {
    clearTimeout(this.last);
    this.server.close();
    this.server.closeIdleConnections();
    setTimeout(() => this.server.closeAllConnections(), 1000).unref();
  }
}
