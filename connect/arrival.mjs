/**
 * The way back from the browser: consens hands the code for this computer to a
 * page on 127.0.0.1 that only this attempt knows (docs/connect.md, "Einrichten
 * ohne Terminal"). What the page shows is waiting; the question is asked in the
 * app, never here.
 *
 * The address of an attempt can be read by others: it passes the browser and
 * its history. So `state` is only the print of `verifier`, which stays here
 * until this program itself hands in the code at consens; whoever sees the
 * code cannot use it.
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

const WORDS = {
  de: { wait: "Bestätige auf deinem Computer", over: "Du kannst dieses Fenster schließen. Zum erneuten Verbinden melde dich auf consens.io mit dem richtigen Konto an und wähle in der App „Verbinden“.", old: "Dieser Link gilt nicht mehr" },
  en: { wait: "Confirm on your computer", over: "You can close this window. To try again, sign in to the right account on consens.io and choose Connect in the app.", old: "This link is no longer valid" },
};

const page = (text, nonce, waiting) => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>consens</title>
<style nonce="${nonce}">:root{color-scheme:light dark}body{margin:0;height:100vh;display:grid;place-items:center;font:600 20px/1.3 system-ui;letter-spacing:-.01em;color:light-dark(#1d1d1f,#f5f5f7);background:light-dark(#fff,#050505)}p{max-width:34em;margin:1.5em}</style>
<p id="text" role="status">${text.now}</p>${waiting ? `<script nonce="${nonce}">
const over = () => { document.getElementById("text").textContent = ${JSON.stringify(text.over)}; };
const wait = () => fetch("/settled").then((answer) => answer.json()).then((end) => { if (end.to) location.replace(end.to); else if (end.over) over(); else wait(); }).catch(over);
wait();
</script>` : ""}`;

export class Arrival {
  constructor({ base, lifetime = LIFETIME }) {
    Object.assign(this, { base, lifetime, verifier: randomBytes(32).toString("base64url"), end: null, waiting: new Set() });
    this.state = createHash("sha256").update(this.verifier).digest("hex");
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
    this.timer = setTimeout(() => this.settle({ over: true }), this.lifetime);
    this.host = `127.0.0.1:${this.server.address().port}`;
    return `${this.base}/app?connect=desktop&port=${this.server.address().port}&state=${this.state}`;
  }

  answer(request, response) {
    const url = readAddress(request.url, "http://127.0.0.1");
    // Another host name in front of our address is a web page that rebound its own name to this computer.
    const ours = url && request.method === "GET" && request.headers.host === this.host;
    if (ours && url.pathname === "/pair") {
      const wanted = !this.taken && !this.end && same(url.searchParams.get("state"), this.state);
      if (wanted) {
        this.taken = true;
        this.take(url.searchParams.get("code") || "");
      }
      // Away from the address that holds the code, also when it was refused: no page may stand there, and a reload must not send it again.
      response.writeHead(303, { location: wanted ? "/wait" : "/over", "cache-control": "no-store", "referrer-policy": "no-referrer" }).end();
      return;
    }
    if (ours && this.taken && url.pathname === "/settled") {
      this.poll(response);
      return;
    }
    const words = /^de/i.test(request.headers["accept-language"] || "") ? WORDS.de : WORDS.en;
    const waiting = Boolean(ours && this.taken && url.pathname === "/wait");
    const nonce = randomBytes(16).toString("base64");
    response.writeHead(waiting ? 200 : 400, {
      "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer", "x-content-type-options": "nosniff",
      "content-security-policy": `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'`,
    });
    response.end(page({ now: waiting ? words.wait : words.old, over: words.over }, nonce, waiting));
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

  /** `{to}` sends the browser on, `{over: true}` leaves it where it is. Afterwards nothing listens any more. */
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
