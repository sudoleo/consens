// App.connectKey: this browser's own key, one per account (docs/connect.md
// "Unterschrift"). A computer does work on real folders only for a browser the
// user has approved there, so a stolen account alone is not enough. The
// private half cannot be read, not even by this page; it stays in IndexedDB.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const DB = "consens-connect";
  const STORE = "keys";
  const CURVE = { name: "ECDSA", namedCurve: "P-256" };
  const bytes = text => new TextEncoder().encode(text);
  const hex = buffer => Array.from(new Uint8Array(buffer), byte => byte.toString(16).padStart(2, "0")).join("");
  const base64 = buffer => btoa(String.fromCharCode(...new Uint8Array(buffer)));

  // uid -> Promise of {id, spki, privateKey, lasting}
  const keys = new Map();
  // device id -> how far its clock is ahead of this one, once it has said so.
  const ahead = new Map();

  function store(mode, work, existing = false) {
    return new Promise((resolve, reject) => {
      const opening = window.indexedDB.open(DB, 1);
      opening.onupgradeneeded = () => existing ? opening.transaction.abort() : opening.result.createObjectStore(STORE);
      opening.onerror = opening.onblocked = () => reject(opening.error || new Error("No storage"));
      opening.onsuccess = () => {
        const db = opening.result;
        const deal = db.transaction(STORE, mode);
        let result;
        work(deal.objectStore(STORE), value => { result = value; });
        deal.oncomplete = () => { db.close(); resolve(result); };
        deal.onerror = deal.onabort = () => { db.close(); reject(deal.error || new Error("No storage")); };
      };
    });
  }

  async function make(uid, existing) {
    const subtle = window.crypto?.subtle;
    if (!subtle) return null;
    let pair = null, lasting = true;
    try {
      pair = await store("readonly", (all, give) => { const asked = all.get(uid); asked.onsuccess = () => give(asked.result); }, existing);
    } catch (_) { lasting = false; }
    if (!pair?.privateKey) {
      if (existing) return null;
      const fresh = await subtle.generateKey(CURVE, false, ["sign"]);
      pair = { publicKey: fresh.publicKey, privateKey: fresh.privateKey };
      // Read again in the writing transaction: two tabs end up with one key.
      if (lasting) {
        try {
          pair = await store("readwrite", (all, give) => {
            const asked = all.get(uid);
            asked.onsuccess = () => {
              if (asked.result?.privateKey) give(asked.result);
              else {
                // A browser may refuse to write a key down (iOS did, right after
                // the app was replaced). Thrown in here, no promise would hear it.
                try { all.put(pair, uid); } catch (_) { all.transaction.abort(); return; }
                give(pair);
              }
            };
          });
        } catch (_) { lasting = false; }
      }
    }
    const spki = await subtle.exportKey("spki", pair.publicKey);
    return { id: hex(await subtle.digest("SHA-256", spki)).slice(0, 32), spki: base64(spki), privateKey: pair.privateKey, lasting };
  }

  // The key of an account, made on first use. null: this browser has no
  // WebCrypto. `lasting` false: a private window, where it ends with the page.
  function of(uid, { existing = false } = {}) {
    if (!uid) return Promise.resolve(null);
    if (!keys.has(uid)) {
      if (existing) return make(uid, true).catch(() => null);
      const making = make(uid).catch(() => null);
      keys.set(uid, making);
      making.then(key => { if (!key && keys.get(uid) === making) keys.delete(uid); });
    }
    return keys.get(uid);
  }

  // Logging out: whoever signs in here next starts without the approval.
  async function forget(uid) {
    keys.delete(uid);
    try { await store("readwrite", all => all.delete(uid)); } catch (_) { /* nothing was kept */ }
  }

  // `line`: method and path as they stand behind /connect/d/{device}.
  async function proof(key, { device, line, text }) {
    const at = Date.now() + (ahead.get(device) || 0);
    const nonce = hex(window.crypto.getRandomValues(new Uint8Array(16)));
    const said = JSON.stringify(["consens-access-1", device, line, key.id, at, nonce, text]);
    const signature = await window.crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key.privateKey, bytes(said));
    return { key: key.id, at, nonce, sign: base64(signature).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "") };
  }

  // Sends `body` through `send(text)`, signed when it has to be. The computer
  // may want it signed where this page did not know, or may keep another
  // time: then once more, never twice.
  async function sent({ uid, device, line, body, sign }, send) {
    const text = JSON.stringify(body);
    const key = sign ? await of(uid) : null;
    const signed = async by => send(JSON.stringify({ ...body, proof: await proof(by, { device, line, text }) }));
    const response = await (key ? signed(key) : send(text));
    if (response.status !== 403) return response;
    const { code, now } = await response.clone().json().catch(() => ({}));
    if (code === "proof_expired" && Number.isFinite(now)) ahead.set(device, now - Date.now());
    else if (code !== "proof_required" || key) return response;
    const again = key || await of(uid);
    return again ? signed(again) : response;
  }

  // How the computer lists this browser: "iPhone, Safari".
  function name(agent = navigator.userAgent || "", touch = navigator.maxTouchPoints || 0) {
    const system = /iPhone/.test(agent) ? "iPhone" : /iPad/.test(agent) || (/Macintosh/.test(agent) && touch > 1) ? "iPad"
      : /Android/.test(agent) ? "Android" : /Macintosh/.test(agent) ? "Mac" : /Windows/.test(agent) ? "Windows" : /Linux|X11/.test(agent) ? "Linux" : "";
    const browser = App.native ? "consens" : /Edg/.test(agent) ? "Edge" : /OPR/.test(agent) ? "Opera" : /Firefox|FxiOS/.test(agent) ? "Firefox"
      : /Chrome|CriOS/.test(agent) ? "Chrome" : /Safari/.test(agent) ? "Safari" : "";
    return [system, browser].filter(Boolean).join(", ") || "Browser";
  }

  // SHA-256 of a text or of bytes, "" where this browser cannot.
  async function sum(data) {
    const subtle = window.crypto?.subtle;
    return subtle ? hex(await subtle.digest("SHA-256", typeof data === "string" ? bytes(data) : data)) : "";
  }

  // The eight digits beside a line for the terminal, which works out the same
  // ones (docs/connect.md "Die Zahl beim Verbinden"): whose browser it is
  // asked to allow there. "" where this browser cannot.
  async function number(code, key) {
    const subtle = window.crypto?.subtle;
    if (!subtle || !code || !key) return "";
    const hash = new Uint8Array(await subtle.digest("SHA-256", bytes(JSON.stringify(["consens-pair-1", code, key]))));
    const digits = String(hash.slice(0, 6).reduce((all, byte) => all * 256 + byte, 0) % 100000000).padStart(8, "0");
    return `${digits.slice(0, 4)} ${digits.slice(4)}`;
  }

  App.connectKey = Object.freeze({ of, forget, sent, name, number, sum });
})();
