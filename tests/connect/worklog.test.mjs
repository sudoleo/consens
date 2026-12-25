import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";

import { cleanUrl, holdsKeys, namesKeyFile, withoutSecrets } from "../../connect/secrets.mjs";
import { reviewMaterial } from "../../connect/review.mjs";
import { shownPath } from "../../connect/text.mjs";
import { WorkLog, shortened } from "../../connect/worklog.mjs";
import { claudeWrote, codexWrote } from "../../connect/wrote.mjs";

const log = () => new WorkLog({ folder: "/home/anna/shop", home: "/home/anna", paths: path.posix });
const ran = (work, id, command, output = "", exit = 0) => {
  work.add({ k: "tool", id, name: "command", state: "running", command });
  work.add({ k: "tool", id, name: "command", state: "succeeded", command, output, exit_code: exit });
};

test("commands, changes and words of the work in their order, with numbers", () => {
  const work = log();
  work.add({ k: "aside", text: "I look at the prices first." });
  ran(work, "1", "npm test", "2 failed", 1);
  work.add({ k: "tool", id: "2", name: "edit", state: "running", path: "src/price.js" });
  work.add({ k: "wrote", steps: [{ path: "/home/anna/shop/src/price.js", hunks: [{ start: 3, marked: [" const a = 1;", "-const vat = 0.16;", "+const vat = 0.19;"] }] }] });
  work.add({ k: "tool", id: "2", name: "edit", state: "succeeded", path: "src/price.js" });
  work.add({ k: "note", id: "n", text: "Also round it." });
  assert.deepEqual(work.summary(), [
    { entry: 1, said: "I look at the prices first." },
    { entry: 2, command: "npm test", output: "2 failed", exit_code: 1 },
    { entry: 3, changed: [{ path: "src/price.js", lines: "@@ line 3\n const a = 1;\n-const vat = 0.16;\n+const vat = 0.19;" }] },
    { entry: 4, user_added: "Also round it." },
  ]);
  assert.deepEqual(work.place(2), { entry_kind: "tool", entry_name: "vm_exec" });
  assert.deepEqual(work.place(3), { entry_kind: "tool", entry_name: "vm_edit_file", file: "src/price.js" });
  assert.equal(work.place(9), null);
});

test("a change that is told before its tool is one entry, a deleted and a whole new file are told as such", () => {
  const work = log();
  work.add({ k: "wrote", steps: [{ path: "/home/anna/shop/a.txt", was: null, text: "one\ntwo" }] });
  work.add({ k: "tool", id: "1", name: "edit", state: "succeeded", path: "a.txt" });
  work.add({ k: "wrote", steps: [{ path: "/home/anna/shop/b.txt", was: "old", text: null }] });
  work.add({ k: "wrote", steps: [{ path: "/home/anna/shop/c.txt", was: "one\ntwo\nthree\n", text: "one\n2\nthree\n" }] });
  assert.deepEqual(work.summary(), [
    { entry: 1, changed: [{ path: "a.txt", lines: "+one\n+two" }] },
    { entry: 2, changed: [{ path: "b.txt", deleted: true }] },
    { entry: 3, changed: [{ path: "c.txt", lines: " one\n-two\n+2\n three" }] },
  ]);
});

test("a file has one name, whatever system it lies on and however it is written there", () => {
  const folder = "C:\\Users\\Anna\\shop";
  for (const [file, name] of [
    ["C:\\Users\\Anna\\shop\\src\\price.js", "src/price.js"], ["c:\\users\\anna\\SHOP\\src\\price.js", "src/price.js"], ["C:/Users/Anna/shop/src/price.js", "src/price.js"], ["src\\price.js", "src/price.js"],
    ["C:\\Users\\Anna\\other\\price.js", "…/price.js"], ["D:\\shop\\src\\price.js", "…/price.js"], ["C:\\Users\\Anna\\shop\\..notes\\a.txt", "..notes/a.txt"],
  ]) assert.equal(shownPath(folder, file, path.win32), name, file);
  assert.equal(shownPath("/w", "/w/a\\b.txt", path.posix), "a\\b.txt", "a name of its own there");

  const work = new WorkLog({ folder, home: "C:\\Users\\Anna", paths: path.win32 });
  // What the tool says and what its result says is one step, in whichever order they come.
  const wrote = (file, more = {}) => work.add({ k: "wrote", steps: [{ path: file, hunks: [{ start: 1, marked: ["+x"] }], ...more }] });
  work.add({ k: "tool", id: "1", name: "edit", state: "running", path: "src/price.js" });
  wrote("c:\\users\\anna\\shop\\src\\price.js");
  work.add({ k: "tool", id: "1", name: "edit", state: "succeeded", path: "src/price.js" });
  wrote("C:\\Users\\Anna\\shop\\src\\tax.js");
  work.add({ k: "tool", id: "2", name: "edit", state: "succeeded", path: "src\\tax.js" });
  work.add({ k: "tool", id: "3", name: "edit", state: "running", path: "…/far.js" });
  wrote("D:\\else\\far.js");
  work.add({ k: "tool", id: "4", name: "read", state: "succeeded", path: "src\\old.js" });
  assert.deepEqual(work.summary().map(({ entry, changed, read }) => [entry, read || changed.map(({ path: file, lines }) => [file, lines])]), [
    [1, [["src/price.js", "@@ line 1\n+x"]]], [2, [["src/tax.js", "@@ line 1\n+x"]]], [3, [["…/far.js", "@@ line 1\n+x"]]], [4, "src/old.js"],
  ]);
});

test("where the person's things lie is taken out in every way Windows writes it", () => {
  const work = new WorkLog({ folder: "C:\\Users\\Anna\\my (shop)", home: "C:\\Users\\Anna", paths: path.win32 });
  for (const [text, clean] of [
    ["C:\\Users\\Anna\\my (shop)\\a.js", ".\\a.js"], ["c:/users/anna/my (shop)/a.js", "./a.js"], ['{"at":"C:\\\\Users\\\\Anna\\\\x"}', '{"at":"~\\\\x"}'],
    ["cat /c/Users/Anna/x", "cat ~/x"], ["/mnt/c/Users/Anna/x", "~/x"], ["file:///C:/Users/Anna/x", "file:///~/x"], ["D:\\Users\\Anna\\x", "D:\\Users\\Anna\\x"],
  ]) assert.equal(work.clean(text), clean);
});

test("a file that was moved is one step, and Windows line ends are no part of a line", () => {
  const work = log();
  work.add({ k: "tool", id: "1", name: "edit", state: "running", path: "a.txt" });
  work.add({ k: "wrote", steps: codexWrote({ status: "completed", changes: [{ path: "/home/anna/shop/a.txt", kind: { type: "update", move_path: "/home/anna/shop/b.txt" }, diff: "@@ -1,1 +1,1 @@\r\n-one\r\n+two\r\n" }] }) });
  work.add({ k: "wrote", steps: [{ path: "/home/anna/shop/c.txt", was: null, text: "one\r\ntwo" }] });
  assert.deepEqual(work.summary().map(({ changed }) => changed), [[{ path: "b.txt", moved_from: "a.txt", lines: "@@ line 1\n-one\n+two" }], [{ path: "c.txt", lines: "+one\n+two" }]]);
});

test("only the computer counts as work: a search, a page or a plain answer costs no larger check", () => {
  const work = log();
  work.add({ k: "text", text: "Hello" });
  work.add({ k: "reasoning", id: "r", text: "Hm." });
  work.add({ k: "tool", id: "1", name: "search", state: "succeeded", query: "vat" });
  work.add({ k: "tool", id: "2", name: "fetch", state: "succeeded", url: "https://a.example/" });
  work.add({ k: "tool", id: "3", name: "other", state: "succeeded" });
  assert.equal(work.worked, false);
  work.add({ k: "tool", id: "4", name: "read", state: "succeeded", path: "a.txt" });
  assert.equal(work.worked, true);
  assert.deepEqual(work.summary().at(-1), { entry: 5, read: "a.txt" }, "thoughts have no part in a check at the end");
});

test("a long work becomes shorter step by step until it fits, its beginning and its end stay", () => {
  const work = log();
  for (let i = 0; i < 40; i += 1) ran(work, `c${i}`, `step ${i}`, `begin ${"x".repeat(3900)} end`);
  const some = JSON.stringify(work.summary());
  assert.ok(some.length <= 60_000, String(some.length));
  assert.equal(work.summary().length, 40);
  for (let i = 40; i < 900; i += 1) ran(work, `c${i}`, `step ${i}`, `begin ${"x".repeat(3900)} end`);
  const all = work.summary();
  assert.ok(JSON.stringify(all).length <= 60_100);
  assert.equal(all[0].command, "step 0");
  assert.equal(all.at(-1).command, "step 899");
  assert.equal(all.filter(({ left_out: gap }) => gap).length, 1);
  assert.ok(work.chars < 1_000_000, "and it does not fill the memory");
});

test("both ends of a long text are kept", () => {
  const text = shortened(`BEGIN${"x".repeat(5000)}END`, 100);
  assert.match(text, /^BEGIN[^]*4908 characters left out[^]*END$/);
});

test("no name of the person's folder, no key and no password gets into it", () => {
  const work = log();
  ran(work, "1", "cat /home/anna/shop/x /home/anna/.zshrc", "export OPENAI_API_KEY=sk-proj-abcdefghijklmnopqrstuvwxyz");
  ran(work, "2", "cat .env", "HARMLESS=nothing here looks like a key");
  work.add({ k: "wrote", steps: [{ path: "/home/anna/shop/.env.local", was: null, text: "PIN=1234" }] });
  ran(work, "3", "curl -H 'Authorization: Bearer abcdef0123456789' https://a.example", `…f0123456789 rest\nok`);
  const told = JSON.stringify(work.summary());
  for (const word of ["anna", "sk-proj", "looks like a key", "1234", "abcdef", "f0123456789"]) assert.ok(!told.includes(word), word);
  assert.match(told, /cat \.\/x ~\/\.zshrc/);
  assert.match(told, /\.env\.local/);
});

test("what a key looks like", () => {
  for (const [text, gone] of [
    ["AWS AKIAABCDEFGHIJKLMNOP", "AKIAABCDEFGHIJKLMNOP"], ["ghp_abcdefghijklmnopqrstuvwxyz0123456789", "ghp_"],
    ["postgres://shop:hunter22@db.local/shop", "hunter22"], ['{"password": "correct horse"}', "correct horse"], ["DB_PASSWORD=Geheim99!", "Geheim99"],
    ["SMTP_SECRET=abcdefgh", "abcdefgh"], ["client_secret: 9f8a7b6c5d", "9f8a7b6c5d"], ["mysql --password=geheim shop", "geheim"], ["my password is hunter22", "hunter22"],
    ["-----BEGIN RSA PRIVATE KEY-----\nMIIabc\n-----END RSA PRIVATE KEY-----", "MIIabc"], ["-----BEGIN PRIVATE KEY-----\nMIIabc", "MIIabc"], ["MIIabc\n-----END PRIVATE KEY-----", "MIIabc"],
  ]) {
    const clean = withoutSecrets(text);
    assert.ok(!clean.includes(gone), clean);
    assert.match(clean, /\[removed\]/);
  }
});

const KEY = "sample1234567890";
/** Every kind of address with something to sign in with, and what of it must be gone. */
const SIGNED_IN = [
  ["https://example.org/a?token=sample1234567890&page=2", "sample1234567890", "https://example.org/a?token=[removed]&page=2"],
  ["https://anna:geheim@example.org/a", "geheim", "https://[removed]@example.org/a"], ["https://ghx12345@example.org/a", "ghx12345", "https://[removed]@example.org/a"],
  ["https://b.example/f.pdf?X-Amz-Date=20260101T000000Z&X-Amz-Credential=AKIA%2F2026&X-Amz-Signature=0a1b2c", "0a1b2c", "https://b.example/f.pdf?X-Amz-Date=20260101T000000Z&X-Amz-Credential=[removed]&X-Amz-Signature=[removed]"],
  ["https://b.example/f?sv=2024&sig=ab%2Bcd", "ab%2Bcd", "https://b.example/f?sv=2024&sig=[removed]"], ["https://b.example/back?code=4%2F0AX4XfWjabc", "0AX4XfWj", "https://b.example/back?code=[removed]"],
  ["https://b.example/#access_token=abc123&type=x", "abc123", "https://b.example/#access_token=[removed]&type=x"], ["https://b.example/go?to=https%3A%2F%2Fc.example%2F%3Ftoken%3Dabcdef1", "abcdef1", "https://b.example/go?to=[removed]"],
  ["https://b.example/d?share=0123456789abcdef0123456789abcdef", "0123456789abcdef", "https://b.example/d?share=[removed]"], ["https://b.example/d?%74oken=xyz9", "xyz9", "https://b.example/d?%74oken=[removed]"],
  [`https://b.example/O'Brien.pdf?sig=${KEY}`, KEY, "https://b.example/O'Brien.pdf?sig=[removed]"], [`https://b.example/a?sig=x'${KEY}&page=2`, KEY, "https://b.example/a?sig=[removed]&page=2"],
  [`https://b.example/#/auth?code=${KEY}&page=2`, KEY, "https://b.example/#/auth?code=[removed]&page=2"], [`https://b.example/?page=2#!/in/code=${KEY}`, KEY, "https://b.example/?page=2#!/in/code=[removed]"],
  [`https://b.example/#%2Fauth%3Fcode%3D${KEY}`, KEY, "https://b.example/#[removed]"], [`https://b.example/in?next=%2Fback%3Fcode%3D${KEY}`, KEY, "https://b.example/in?next=[removed]"],
  [`https://b.example/shop;jsessionid=${KEY}?page=2`, KEY, "https://b.example/shop;jsessionid=[removed]?page=2"], [`https://b.example/a?user%5Btoken%5D=${KEY}`, KEY, "https://b.example/a?user%5Btoken%5D=[removed]"],
  [`/download?sig=${KEY}`, KEY, "/download?sig=[removed]"],
];

test("an address keeps what a page is about and loses what signs somebody in", () => {
  for (const [address, , clean] of SIGNED_IN) assert.equal(withoutSecrets(address), clean);
  for (const address of [
    "https://example.org/a?q=connection+pool&page=2#results", "https://de.wikipedia.org/w/index.php?title=Primzahl&oldid=123456789", "https://example.org/?code=404&country_code=DE&sort_key=date",
    "ssh://git@github.com/a/b", "https://example.org/a#:~:text=prime%20numbers", "https://example.org/wiki/The_long_title_of_a_page_that_goes_on?id=The_long_title_of_a_page_that_goes_on",
    "https://en.example/wiki/O'Brien?a=b;c=d#The_life_of_O'Brien", "https://example.org/#/search?q=code&page=2",
  ]) assert.deepEqual([withoutSecrets(address), cleanUrl(address)], [address, address]);
});

test("what is known to be one address is cleaned as one, whatever stands in it", () => {
  for (const [url, clean] of [
    [`https://b.example/a "b" <c>?sig=${KEY}`, 'https://b.example/a "b" <c>?sig=[removed]'], [`https://b.example/a?si\ng=${KEY}`, "https://b.example/a?sig=[removed]"],
    [`https://b.example/a?q=one two&sig=x ${KEY}`, "https://b.example/a?q=one two&sig=[removed]"], [undefined, ""],
  ]) {
    assert.equal(cleanUrl(url), clean);
    assert.equal(reviewMaterial({ question: "q", assistant_response: "a", agent_activity: [{ sources: [{ url }] }] }, []).web_pages[0].url, clean);
    const work = log();
    if (url) work.add({ k: "tool", id: "1", name: "fetch", state: "succeeded", url });
    assert.equal(work.entries[0]?.page ?? "", clean);
  }
});

test("an address in quotes ends with them, and a text full of addresses takes no time", () => {
  assert.equal(withoutSecrets(`get('https://b.example/?token=${KEY}', 'second')`), "get('https://b.example/?token=[removed]', 'second')");
  assert.equal(withoutSecrets(`curl 'https://b.example/?sig=${KEY}' -H 'a: b'`), "curl 'https://b.example/?sig=[removed]' -H 'a: b'");
  const began = Date.now();
  let nested = "x";
  while (nested.length < 100_000) nested = `https://b.example/?a=${encodeURIComponent(nested)}`;
  for (const text of [nested, "https://b.example/?a=b".repeat(10_000), "?a=x".repeat(50_000), `?${"a-".repeat(50_000)}`]) withoutSecrets(text);
  assert.ok(Date.now() - began < 5000);
});

for (const [system, folder, home, paths] of [["posix", "/home/anna/shop", "/home/anna", path.posix], ["win32", "C:\\Users\\anna\\shop", "C:\\Users\\anna", path.win32]]) {
  test(`a thought says no more of where the person's things lie than a command (${system})`, () => {
    const work = new WorkLog({ folder, home, paths });
    const text = `Found ${folder}${paths.sep}a.txt and ${home}${paths.sep}.zshrc with TOKEN=${KEY} in it.`;
    // It comes in pieces, wherever they are cut.
    for (const piece of text.match(/.{1,7}/g)) work.add({ k: "reasoning", id: "r", text: piece });
    work.add({ k: "aside", text: "Next" });
    const [{ thought }] = work.take();
    assert.equal(thought, `Found .${paths.sep}a.txt and ~${paths.sep}.zshrc with TOKEN=[removed] in it.`);
    assert.equal(work.holds(1, "anna"), false);
    work.retell();
    assert.equal(work.take()[0].thought, thought);
    // One that is cut off for its length ends before the word it is cut in.
    const long = new WorkLog({ folder, home, paths });
    long.add({ k: "reasoning", id: "r", text: `${"word ".repeat(2399)}${home.slice(0, -1)}` });
    long.add({ k: "reasoning", id: "r", text: "more" });
    long.add({ k: "aside", text: "Next" });
    assert.ok(!JSON.stringify(long.take()).includes("ann"));
  });
}

test("the pages an answer used come without keys, in every depth and to consens", () => {
  for (const [url, gone, clean] of SIGNED_IN) {
    const event = { k: "tool", id: "1", name: "fetch", state: "succeeded", url };
    const work = log();
    work.add(event);
    const turn = { question: "q", assistant_response: "a", agent_activity: [{ sources: [{ url, title: `Page ${url}` }] }] };
    const { web_pages: pages } = reviewMaterial(turn, []);
    assert.deepEqual(pages, [{ title: `Page ${clean}`, url: clean }]);
    assert.ok(!JSON.stringify([pages, work.summary()]).includes(gone));
  }
});

test("a file that is too large to compare is told as changed and nothing of it as new", () => {
  const same = `Nobody changed this\n${"a line\n".repeat(30_000)}`;
  const many = (word) => Array.from({ length: 1500 }, (_, i) => `${word} ${i}`).join("\n");
  for (const [what, was, text] of [["large", `${same}old`, `${same}new`], ["too different", `Nobody changed this\n${many("a")}`, `${many("b")}\nNobody changed this`]]) {
    const work = log();
    work.add({ k: "wrote", steps: [{ path: "/home/anna/shop/list.txt", was, text }] });
    assert.deepEqual(work.summary()[0].changed, [{ path: "list.txt", lines: "[changed, the lines are not shown]" }], what);
  }
  const work = log();
  for (const originalFile of [undefined, null]) work.add({ k: "wrote", steps: claudeWrote({ type: "update", filePath: "/home/anna/shop/a.txt", content: "Nobody changed this\nnew\n", originalFile, structuredPatch: [] }) });
  work.add({ k: "wrote", steps: claudeWrote({ type: "create", filePath: "/home/anna/shop/b.txt", content: "new\n", originalFile: null, structuredPatch: [] }) });
  assert.deepEqual(work.summary().map(({ changed: [{ lines }] }) => lines), ["[changed, the lines are not shown]", "[changed, the lines are not shown]", "+new\n+"]);
});

test("code that only speaks of keys stays readable", () => {
  for (const text of [
    "const token = readToken(file);", "password: string;", "secret = process.env.SECRET", "if (token === null) return;", "the token is checked first",
    "https://a.example/a:b", "tokens: 1200", "const tokens = this.tokens;", "git log --oneline",
  ]) assert.equal(withoutSecrets(text), text);
});

test("files that are there for keys are known by name", () => {
  for (const name of [".env", "a/.env.production", "C:\\x\\.npmrc", "id_ed25519", "server.pem", "credentials.json"]) assert.equal(holdsKeys(name), true, name);
  for (const name of [".env.example", "keys.js", "secrets.test.js", "monkey.txt", "environment.md"]) assert.equal(holdsKeys(name), false, name);
  for (const command of ["cat .env", "head -5 /a/b/.env.local | sort", "openssl x509 -in 'server.pem'"]) assert.equal(namesKeyFile(command), true, command);
  for (const command of ["cat .env.example", "npm test", "cat environment.md"]) assert.equal(namesKeyFile(command), false, command);
});
