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
  de: {
    wait: "Weiter in der App von consens", confirm: "Prüfe dort dein Konto und wähle den Zugriff.",
    old: "Dieser Link gilt nicht mehr", used: "Dieser Link wurde schon verwendet",
    resume: "Mach in der App von consens auf diesem Computer weiter.",
    over: "Verbindung nicht abgeschlossen", again: "Starte die Verbindung in der App von consens auf diesem Computer erneut.",
  },
  en: {
    wait: "Continue in the consens app", confirm: "Check your account there and choose what your chats can access.",
    old: "This link is no longer valid", used: "This link has already been used",
    resume: "Continue in the consens app on this computer.",
    over: "Connection not completed", again: "Start the connection again in the consens app on this computer.",
  },
};

const page = (lang, nonce, waiting, used) => {
  const text = WORDS[lang];
  return `<!doctype html><html lang="${lang}"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>consens</title>
<style nonce="${nonce}">
:root{color-scheme:light dark;font:16px/1.45 system-ui;color:light-dark(#1d1d1f,#f5f5f7);background:light-dark(#f6f6f8,#111113)}
body{margin:0;min-height:100dvh;display:grid;place-items:center}
main{width:min(25rem,calc(100% - 24px));text-align:center;box-sizing:border-box;padding:2.25rem 1.5rem;border-radius:24px;background:light-dark(white,#202022);box-shadow:0 6px 30px #0001}
strong{font-size:1.05rem;letter-spacing:-.04em}h1{font-size:1.375rem;line-height:1.25;letter-spacing:-.02em;margin:1.25rem 0 .6rem;text-wrap:balance}
p{margin:0;color:light-dark(#55555d,#c5c5ce);text-wrap:balance}
</style><main><strong>consens</strong><div role="status" aria-atomic="true">
<h1>${waiting ? text.wait : used ? text.used : text.old}</h1>
<p>${waiting ? text.confirm : used ? text.resume : text.again}</p></div></main>${waiting ? `<script nonce="${nonce}">
const over = () => {
  document.querySelector("h1").textContent = ${JSON.stringify(text.over)};
  document.querySelector("p").textContent = ${JSON.stringify(text.again)};
};
const wait = () => fetch("/settled").then((answer) => answer.json()).then((end) => { if (end.to) location.replace(end.to); else if (end.over) over(); else wait(); }).catch(over);
wait();
</script>` : ""}</html>`;
};

export class Arrival {
  constructor({ base, lifetime = LIFETIME, onExpire }) {
    Object.assign(this, { base, lifetime, onExpire, verifier: randomBytes(32).toString("base64url"), end: null, waiting: new Set() });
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
    this.opened = Date.now();
    this.timer = setTimeout(() => {
      this.settle({ over: true });
      this.onExpire?.();
    }, this.lifetime);
    this.host = `127.0.0.1:${this.server.address().port}`;
    return `${this.base}/app?connect=desktop&port=${this.server.address().port}&state=${this.state}&opened=${this.opened}`;
  }

  answer(request, response) {
    const url = readAddress(request.url, "http://127.0.0.1");
    // Another host name in front of our address is a web page that rebound its own name to this computer.
    const ours = url && request.method === "GET" && request.headers.host === this.host;
    if (ours && url.pathname === "/pair") {
      const codes = url.searchParams.getAll("code"), states = url.searchParams.getAll("state");
      const matches = states.length === 1 && same(states[0], this.state);
      const wanted = matches && this.live() && !this.taken && codes.length === 1 && /^[A-Z0-9]{5}-[A-Z0-9]{5}$/.test(codes[0]);
      if (wanted) {
        this.taken = true;
        this.take(codes[0]);
      }
      // Away from the address that holds the code, also when it was refused: no page may stand there, and a reload must not send it again.
      response.writeHead(303, { location: wanted ? "/wait" : "/over", "cache-control": "no-store", "referrer-policy": "no-referrer" }).end();
      return;
    }
    if (ours && this.taken && url.pathname === "/settled") {
      this.poll(response);
      return;
    }
    const lang = /^de/i.test(request.headers["accept-language"] || "") ? "de" : "en";
    const waiting = Boolean(ours && this.taken && url.pathname === "/wait");
    const nonce = randomBytes(16).toString("base64");
    response.writeHead(waiting ? 200 : 400, {
      "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer", "x-content-type-options": "nosniff",
      "content-security-policy": `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'`,
    });
    response.end(page(lang, nonce, waiting, ours && this.taken && !this.end && url.pathname === "/over"));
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
