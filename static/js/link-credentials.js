// App.linkCredentials: a text without the sign-in details its addresses carry,
// before the host, in the query or behind the "#". The server does the same to
// everything that becomes public (app/services/link_credentials.py, which says
// what stays); SIGNS and tests/fixtures/link_credentials.json hold both together.
//   strip(text, mark = "…")   the text, `mark` where something was
//   address(url)              an address on its own, without a mark
//   fragment(url)             the same for what stands behind the "#" only
(function () {
  "use strict";
  const App = window.App = window.App || {};

  const SIGNS = {
    strong: String.raw`token(?![si])|secret|passw|passphrase|api_?key|access_?key|private_?key|credential|signature|(?:^|[^a-z])(?:pass|pwd|pw|otp|jwt|sig|auth|bearer)(?:$|[^a-z])`,
    weak: String.raw`(?:^|[^a-z])(?:key|code|session|sessionid|sid|ticket|state|nonce|hash|invite|magic)(?:$|[^a-z])`,
    door: String.raw`(?:^|[^a-z])(?:token|auth|login|signin|reset|password|invite|invitation|verify|confirm|magic|activate|session)(?:$|[^a-z])`,
    behind: String.raw`^(?=[^0-9]*[0-9])(?:[A-Za-z0-9]{16,}|[0-9A-Fa-f]{8}(?:-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12})$`,
    shape: String.raw`eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}|(?:^|[^A-Za-z0-9])(?:gh[pousr]_[A-Za-z0-9]{20}|github_pat_[A-Za-z0-9]{10}|glpat-[A-Za-z0-9_-]{10}|xox[abprs]-[A-Za-z0-9]{8}|AKIA[A-Z0-9]{16}|AIza[A-Za-z0-9_-]{30}|ya29\.[A-Za-z0-9_-]{10}|[sr]k[-_](?:live|test|proj|ant|or)[-_][A-Za-z0-9_-]{10})`,
    opaque: String.raw`(?:^|[^A-Za-z0-9])(?=[A-Za-z0-9]*[A-Z])(?=[A-Za-z0-9]*[a-z])(?=[A-Za-z0-9]*[0-9][A-Za-z]+[0-9])[A-Za-z0-9]{16}`,
    sample: String.raw`^(?:[<{\[$%*…].*|\.{3}.*|x{3,}.*|(?:your|my|dein|mein)[-_a-z].*|[A-Z]+(?:_[A-Z]+)+|TOKEN|SECRET|PASSWORD|KEY|user|username|pass|password|passwort|secret|token|key|example|changeme|true|false|yes|no|none|null|[0-9]{1,5})$`,
    inner: String.raw`//([^/\s@:]*):([^/\s@]+)@`,
  };
  const [STRONG, WEAK, DOOR, BEHIND, SHAPE, OPAQUE, SAMPLE, INNER] = Object.values(SIGNS).map(sign => new RegExp(sign));

  const PARTS = /[&;?#!,|\s]+/;
  const HOST = /^(https?:[\\/]*|[A-Za-z][A-Za-z0-9+.-]*:[\\/]{2}|[\\/]{2})([^\\/?#]*)/i;
  const AT = /@|%(?:25)?40/g;
  const TAIL = /[?#]|%(?:25)?(?:23|3[Ff])/;
  const HASH = /#|%(?:25)?23/;

  const TARGET = /\]\([ \t]*(<[^>\n]{0,2000}>|(?:[^\s()\\]|\\.|\([^\s()]*\)){1,2000})(?:[ \t]+(?:"[^"\n]{0,1000}"|'[^'\n]{0,1000}'))?[ \t]*\)/g;
  const DEFINED = /^( {0,3}\[[^\]\n]{1,1000}\]:[ \t]*<?)([^\s<>]+)/gm;
  const ADDRESS = /[A-Za-z][A-Za-z0-9+.-]{0,30}:\/\/[^\s<>"'`|]+/g;
  const LOOSE = /(?:[?#]|%(?:25)?(?:23|3[Ff]))[^\s<>"'`|]+/g;

  function decoded(part) {
    for (let time = 0; time < 2; time += 1) part = part.replace(/%([0-7][0-9A-Fa-f])/g, (_, code) => String.fromCharCode(parseInt(code, 16)));
    return part.replace(/\\(?=[!-/:-@[-`{-~])/g, "");
  }

  function secret(name, value) {
    if (!value || SAMPLE.test(value)) return false;
    const words = name.replace(/([a-z0-9])(?=[A-Z])/g, "$1_").toLowerCase();
    return STRONG.test(words) || (WEAK.test(words) && value.length >= 16 && /[0-9]/.test(value) && /[A-Za-z]/.test(value));
  }

  function carries(part, fragment) {
    const plain = decoded(part), inner = INNER.exec(plain);
    if (SHAPE.test(plain) || (inner && !SAMPLE.test(inner[2]))) return true;
    return plain.split(PARTS).some(piece => {
      const sign = piece.indexOf("=");
      if (sign >= 0) return secret(piece.slice(0, sign).split("/").at(-1), piece.slice(sign + 1));
      return fragment && piece.split("/").some((step, index, steps) =>
        OPAQUE.test(step) || (index > 0 && DOOR.test(steps[index - 1].toLowerCase()) && BEHIND.test(step)));
    });
  }

  // The words of a text to jump to (":~:text=") are words of a public page.
  function signsIn(fragment) {
    const at = fragment.indexOf(":~:");
    if (at < 0) return carries(fragment, true);
    return carries(fragment.slice(0, at), true) || fragment.slice(at + 3).split("&")
      .some(piece => (piece.startsWith("text=") ? SHAPE.test(decoded(piece)) : carries(piece, true)));
  }

  function cut(address, mark) {
    let host = HOST.exec(address);
    if (host) {
      const at = [...host[2].matchAll(AT)].at(-1);
      if (at) {
        const who = decoded(host[2].slice(0, at.index)), sign = who.indexOf(":");
        if (!SAMPLE.test(sign >= 0 ? who.slice(sign + 1) : who) && (sign >= 0 || /^http/i.test(address))) {
          address = host[1] + (mark ? `${mark}@` : "") + address.slice(host[1].length + at.index + at[0].length);
          host = HOST.exec(address);
        }
      }
    }
    const start = host ? host[0].length : 0, tail = address.slice(start).search(TAIL);
    if (tail < 0) return address;
    const rest = address.slice(start + tail), at = rest.search(HASH), middle = at < 0 ? rest.length : at;
    let query = rest.slice(0, middle), fragment = rest.slice(middle);
    if (query && carries(query, false)) query = mark ? `?${mark}` : "";
    if (fragment && signsIn(fragment)) fragment = mark ? `#${mark}` : "";
    return address.slice(0, start + tail) + query + fragment;
  }

  const within = (text, pattern, mark) => text.replace(pattern, found => {
    // What closes the sentence around it is no part of it.
    let end = found.length;
    while (end && ".,;:!*_)]".includes(found[end - 1])) end -= 1;
    return cut(found.slice(0, end), mark) + found.slice(end);
  });

  // The "[" that belongs to the "]" at `close`, on its line, or -1.
  function opening(text, close, floor) {
    for (let index = close, depth = 0; index >= Math.max(floor, close - 1000); index -= 1) {
      if (text[index] === "\n") return -1;
      depth += (text[index] === "]") - (text[index] === "[");
      if (!depth) return index;
    }
    return -1;
  }

  function links(text, mark) {
    let written = "", done = 0;
    for (const found of text.matchAll(TARGET)) {
      const target = found[1].startsWith("<") ? found[1].slice(1, -1) : found[1];
      if (cut(target, "") === target) continue;
      let start = opening(text, found.index, done);
      if (start < 0) continue;
      const words = text.slice(start + 1, found.index);
      if (start > done && text[start - 1] === "!") start -= 1;
      written += text.slice(done, start) + (words.trim() ? `${words} ${mark}` : mark);
      done = found.index + found[0].length;
    }
    return written + text.slice(done);
  }

  function strip(text, mark = "…") {
    const kept = links(text, mark).replace(DEFINED, (_, id, target) => id + cut(target, ""));
    return within(within(kept, ADDRESS, mark), LOOSE, mark);
  }

  function fragment(url) {
    const at = url.search(HASH);
    return at >= 0 && signsIn(url.slice(at)) ? url.slice(0, at) : url;
  }

  App.linkCredentials = Object.freeze({ strip, address: url => cut(url, ""), fragment });
})();
