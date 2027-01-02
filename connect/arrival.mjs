/**
 * One local receiver per setup. The page at consens brings the code by going
 * here itself: a browser keeps a web page from asking this computer in the
 * background, or asks the person about it first. The answer is always the way
 * back to consens, and how it went the page hears from the server.
 *
 * Others can read the address of an attempt in the browser's history. So
 * `state` is only the print of `verifier`, which stays here until this program
 * itself hands in the code: whoever sees the code cannot use it.
 */
import http from "node:http";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

import { readAddress } from "./control.mjs";

const LIFETIME = 10 * 60_000;

const same = (given, wanted) => {
  const [a, b] = [Buffer.from(String(given || "")), Buffer.from(wanted)];
  return a.length === b.length && timingSafeEqual(a, b);
};

const hash = text => createHash("sha256").update(text).digest("hex");
const HEX = /^[0-9a-f]{64}$/;
const CODE = /^[A-Z0-9]{5}-[A-Z0-9]{5}$/;

/** Only for a page of consens from before an update, and for an address that is not ours. */
function notice(response, german, target) {
  const title = german ? "Seite aktualisieren" : "Refresh page";
  const refresh = german ? "Aktualisiere die Seite, um die Einrichtung fortzusetzen." : "Refresh the page to continue setup.";
  const expired = german ? "Dieser Link gilt nicht mehr. Starte die Verbindung in der App von consens auf diesem Computer erneut."
    : "This link is no longer valid. Start the connection again in the consens app on this computer.";
  const button = target ? `<a href="${target.replaceAll("&", "&amp;").replaceAll('"', "&quot;")}">${title}</a>` : "";
  const nonce = randomBytes(16).toString("base64");
  response.writeHead(response.statusCode, {
    "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer",
    "content-security-policy": `default-src 'none'; style-src 'nonce-${nonce}'; frame-ancestors 'none'; base-uri 'none'`,
  });
  response.end(`<!doctype html><html lang="${german ? "de" : "en"}"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>consens</title>
<style nonce="${nonce}">:root{color-scheme:light dark;font:16px/1.5 system-ui}body{display:grid;place-items:center;min-height:100dvh;margin:0}main{max-width:22rem;text-align:center;padding:24px}strong{font-size:22px;letter-spacing:-.04em}a{display:inline-block;margin-top:8px;padding:12px 28px;border-radius:28px;background:CanvasText;color:Canvas;text-decoration:none;font-weight:600}</style>
<main><strong>consens</strong><p>${target ? refresh : expired}</p>${button}</main></html>`);
}

export class Arrival {
  constructor({ base, lifetime = LIFETIME, onExpire }) {
    Object.assign(this, { base, lifetime, onExpire, verifier: randomBytes(32).toString("base64url"), end: false });
    this.state = hash(this.verifier);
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
      const open = !this.end;
      this.settle();
      this.close();
      if (open) this.onExpire?.();
    }, this.lifetime);
    this.host = `127.0.0.1:${this.server.address().port}`;
    this.url = `${this.base}/app?connect=desktop&port=${this.server.address().port}&state=${this.state}&opened=${this.opened}`;
    return this.url;
  }

  answer(request, response) {
    const url = readAddress(request.url, "http://127.0.0.1");
    // Another host name in front of our address is a web page that rebound its own name to this computer.
    const ours = url && request.method === "GET" && request.headers.host === this.host;
    const only = name => (url.searchParams.getAll(name).length === 1 ? url.searchParams.get(name) : "");
    const german = /^de/i.test(request.headers["accept-language"] || "");
    if (!ours || !["/pair", "/refresh"].includes(url.pathname) || !same(only("state"), this.state)) {
      response.statusCode = ours ? 200 : 400;
      return notice(response, german, "");
    }
    if (url.pathname === "/refresh") return notice(response, german, this.live() && !this.taken ? this.url : "");
    const [code, check] = [only("code"), only("check")];
    const back = reason => `${this.base}/app?connect=done&state=${this.state}${reason && `&reason=${reason}`}`;
    let location;
    if (this.taken) location = back("used");
    else if (!this.live()) location = back("over");
    else if (CODE.test(code) && HEX.test(check)) {
      this.taken = true;
      this.check = check;
      this.take(code);
      location = back("");
    } else location = `/refresh?state=${this.state}`;
    // No page may stand at the address that holds the code, and a reload must not send it again.
    response.writeHead(303, { location, "cache-control": "no-store", "referrer-policy": "no-referrer" }).end();
  }

  /** The browser that brought the code is the one the server names, signed in to that very account. */
  matches(code, account, number) {
    return Boolean(number && this.check && same(this.check, hash(JSON.stringify([code, account, number]))));
  }

  live() {
    const age = Date.now() - this.opened;
    return !this.end && age >= 0 && age < this.lifetime;
  }

  /** Nothing is taken any more. Until the link runs out, whoever still follows it is sent back to consens instead of into nowhere. */
  settle() {
    if (this.end) return;
    this.end = true;
    this.refuse(Object.assign(new Error("over"), { code: "over" }));
    this.timer.unref();
    this.server.unref();
  }

  close() {
    clearTimeout(this.timer);
    this.server.close();
    this.server.closeAllConnections();
  }
}
