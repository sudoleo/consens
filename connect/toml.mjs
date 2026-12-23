/**
 * Reads TOML, for the config.toml people have for Codex (extras.mjs). Dates come
 * back as the text they are. Throws on anything it cannot read: half a file is
 * worth nothing where a server is started by it.
 */
const BARE = /[A-Za-z0-9_-]+/y;
const NUMBER = /[+-]?(?:inf|nan|0x[0-9a-f_]+|0o[0-7_]+|0b[01_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:e[+-]?\d[\d_]*)?)(?![\w.:-])/iy;
const DATE = /\d{4}-\d\d-\d\d(?:[Tt ]\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:[Zz]|[+-]\d\d:\d\d)?)?|\d\d:\d\d(?::\d\d(?:\.\d+)?)?/y;
const ESCAPES = { b: "\b", t: "\t", n: "\n", f: "\f", r: "\r", e: "\x1b", '"': '"', "\\": "\\" };

class Reader {
  constructor(text) {
    this.text = text.replace(/^\ufeff/, "").replaceAll("\r\n", "\n");
    this.at = 0;
  }

  wrong() { throw new Error(`toml ${this.text.slice(0, this.at).split("\n").length}`); }

  is(words) { return this.text.startsWith(words, this.at); }

  take(words) {
    if (!this.is(words)) return false;
    this.at += words.length;
    return true;
  }

  match(pattern) {
    pattern.lastIndex = this.at;
    const [found] = pattern.exec(this.text) || [];
    if (found === undefined) return undefined;
    this.at += found.length;
    return found;
  }

  /** `lines`: over line ends and comments as well. */
  space(lines = false) {
    this.match(lines ? /(?:[ \t\n]+|#[^\n]*)*/y : /[ \t]*/y);
  }

  end() {
    this.space();
    this.match(/#[^\n]*/y);
    if (this.at < this.text.length && !this.take("\n")) this.wrong();
  }

  key() {
    const names = [];
    do {
      this.space();
      const name = this.is('"') || this.is("'") ? this.string(false) : this.match(BARE);
      if (name === undefined) this.wrong();
      names.push(name);
      this.space();
    } while (this.take("."));
    return names;
  }

  string(long = true) {
    const quote = this.text[this.at];
    const three = quote.repeat(3);
    if (long && this.take(three)) return this.long(quote, three);
    this.at += 1;
    let text = "";
    for (;;) {
      const next = this.text[this.at];
      if (next === undefined || next === "\n") this.wrong();
      this.at += 1;
      if (next === quote) return text;
      text += next === "\\" && quote === '"' ? this.escape() : next;
    }
  }

  long(quote, three) {
    this.take("\n");
    let text = "";
    for (;;) {
      if (this.at >= this.text.length) this.wrong();
      if (this.is(three)) {
        // Up to two more of them right before the end belong to the text.
        const [all] = this.text.slice(this.at).match(quote === '"' ? /^"{3,5}/ : /^'{3,5}/);
        this.at += all.length;
        return text + all.slice(3);
      }
      const next = this.text[this.at];
      this.at += 1;
      if (next === "\\" && quote === '"') text += this.match(/[ \t]*\n[ \t\n]*/y) === undefined ? this.escape() : "";
      else text += next;
    }
  }

  escape() {
    const letter = this.text[this.at];
    this.at += 1;
    if (Object.hasOwn(ESCAPES, letter || " ")) return ESCAPES[letter];
    const size = { x: 2, u: 4, U: 8 }[letter];
    const digits = this.text.slice(this.at, this.at + size);
    const code = parseInt(digits, 16);
    if (!size || !/^[0-9a-f]+$/i.test(digits) || digits.length !== size || code > 0x10ffff) this.wrong();
    this.at += size;
    return String.fromCodePoint(code);
  }

  value() {
    this.space();
    const next = this.text[this.at];
    if (next === '"' || next === "'") return this.string();
    if (this.take("[")) return this.list();
    if (this.take("{")) return this.table();
    for (const [word, value] of [["true", true], ["false", false]]) if (this.take(word)) return value;
    const date = this.match(DATE);
    if (date) return date;
    const number = this.match(NUMBER)?.replaceAll("_", "").toLowerCase();
    if (number === undefined) this.wrong();
    if (/inf|nan/.test(number)) return number.endsWith("nan") ? NaN : number[0] === "-" ? -Infinity : Infinity;
    return Number(number);
  }

  list() {
    const values = [];
    for (;;) {
      this.space(true);
      if (this.take("]")) return values;
      values.push(this.value());
      this.space(true);
      if (!this.take(",") && !this.is("]")) this.wrong();
    }
  }

  table() {
    const table = {};
    for (;;) {
      this.space(true);
      if (this.take("}")) return table;
      this.pair(table);
      this.space(true);
      if (!this.take(",") && !this.is("}")) this.wrong();
    }
  }

  pair(table) {
    const names = this.key();
    if (!this.take("=")) this.wrong();
    const last = names.pop();
    const place = names.reduce((from, name) => this.inside(from, name), table);
    if (Object.hasOwn(place, last)) this.wrong();
    put(place, last, this.value());
  }

  inside(table, name) {
    if (!Object.hasOwn(table, name)) put(table, name, {});
    const found = Array.isArray(table[name]) ? table[name].at(-1) : table[name];
    if (!found || typeof found !== "object") this.wrong();
    return found;
  }
}

/** Not `table[name] = value`: a table can be called "__proto__". */
const put = (table, name, value) => Object.defineProperty(table, name, { value, enumerable: true, configurable: true, writable: true });

export function readToml(text) {
  const reader = new Reader(text);
  const root = {};
  const named = new Set();
  let table = root;
  for (;;) {
    reader.space(true);
    if (reader.at >= reader.text.length) return root;
    if (!reader.take("[")) reader.pair(table);
    else {
      const many = reader.take("[");
      const names = reader.key();
      if (!reader.take(many ? "]]" : "]")) reader.wrong();
      const last = names.pop();
      const place = names.reduce((from, name) => reader.inside(from, name), root);
      if (many) {
        if (!Object.hasOwn(place, last)) put(place, last, []);
        if (!Array.isArray(place[last])) reader.wrong();
        table = {};
        place[last].push(table);
      } else {
        table = reader.inside(place, last);
        if (named.has(table)) reader.wrong();
        named.add(table);
      }
    }
    reader.end();
  }
}
