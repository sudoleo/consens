/** Which of the changed files a command names (connect/whose.mjs). */
import assert from "node:assert/strict";
import test from "node:test";

import { ranOver } from "../../connect/whose.mjs";

const AT = 1_000_000;
const files = (...names) => names.map((name) => ({ name, now: { changed: AT + 500 } }));
const own = (text, changed, times = { from: AT, to: AT + 1000 }) => [...ranOver("/work/app", changed, [{ text, ...times }])].sort();

test("a file is a command's where it names it, in full or by an end that means one file alone", () => {
  assert.deepEqual(own("cat > src/a.js <<E", files("src/a.js", "src/b.js")), ["src/a.js"]);
  assert.deepEqual(own("sed -i s/x/y/ ./src/a.js", files("src/a.js")), ["src/a.js"]);
  assert.deepEqual(own("python3 -c \"open('/work/app/src/a.js','w')\"", files("src/a.js")), ["src/a.js"]);
  assert.deepEqual(own("cd src && echo 1 >a.js", files("src/a.js")), ["src/a.js"]);
  assert.deepEqual(own("cp x $OUT/deep/a.js", files("src/deep/a.js")), ["src/deep/a.js"]);
  assert.deepEqual(own("cd src && touch index.js", files("src/index.js", "lib/index.js")), []);
  assert.deepEqual(own("cd src && touch index.js", files("index.js", "src/index.js")), []);
  assert.deepEqual(own("git -C src restore index.js", files("index.js", "src/index.js")), []);
  assert.deepEqual(own("touch index.js", files("index.js", "lib/index.js")), ["index.js"]);
  assert.deepEqual(own("rm gone.js", [{ name: "gone.js", now: undefined }]), ["gone.js"]);
});

test("another name, another place and another time are not its own", () => {
  assert.deepEqual(own("touch extra.js a.jsx", files("a.js")), []);
  assert.deepEqual(own("touch /work/other/a.js", files("a.js")), []);
  assert.deepEqual(own("npm run build && git pull", files("a.js", "src/b.js")), []);
  assert.deepEqual(own("ls src", files("src/a.js")), []);
  assert.deepEqual(own("touch a.js", files("a.js"), { from: AT + 60_000, to: AT + 61_000 }), []);
  assert.deepEqual(own("touch a.js", files("a.js"), { from: AT - 60_000, to: AT - 50_000 }), []);
});

test("a competing command can rule out both paths, even when a later write changed the time", () => {
  const changed = files("src/a.js", "lib/a.js", "lib/b.js");
  const possible = (text) => [...ranOver("/work/app", changed, [{ folder: "/work", text, from: AT - 60_000, to: AT - 50_000 }], { competing: true })];
  assert.deepEqual(possible("touch a.js"), ["src/a.js", "lib/a.js"]);
  assert.deepEqual(possible("touch app/src/A.js"), ["src/a.js"]);
  assert.deepEqual(possible("touch app/other/a.js"), []);
});

test("a competing command may name a whole path across punctuation, quotes and escapes", () => {
  for (const [argument, name] of [
    ["'my dir/notes.txt'", "my dir/notes.txt"],
    ['"app/[id]/notes.txt"', "app/[id]/notes.txt"],
    ["'Meier, Hans/a.txt'", "Meier, Hans/a.txt"],
    ["Meier,Hans/a.txt", "Meier,Hans/a.txt"],
    ["'app (alt)/a.txt'", "app (alt)/a.txt"],
    ["'my dir'/a.txt", "my dir/a.txt"],
    [String.raw`my\ dir/a.txt`, "my dir/a.txt"],
    [String.raw`my\ file.txt`, "my file.txt"],
    [String.raw`app\ \(alt\)/a.txt`, "app (alt)/a.txt"],
    ["'/u/My Project/a.txt'", "My Project/a.txt"],
  ]) {
    const changed = files(name, "unrelated.txt");
    for (const text of ["touch " + argument, "cat " + argument + " > output.txt"]) {
      assert.deepEqual([...ranOver("/u", changed, [{ text, folder: "/u" }], { competing: true })], [name], text);
    }
    assert.deepEqual(own("cat " + argument, changed), [], argument);
    if (argument.includes("\\")) assert.deepEqual(own("touch " + argument, changed), [], argument);
  }
  for (const text of ["touch app/other/a.js", "touch 'app/other dir/a.js'", "touch 'app/[id]/a.js'"]) {
    assert.deepEqual([...ranOver("/work", files("app/src/a.js"), [{ text }], { competing: true })], [], text);
  }
});

test("whole paths inside scripts can dispute ownership but never establish it", () => {
  const folder = process.cwd();
  for (const [text, name, cwd = folder] of [
    [`node -e "save('./app/[id]/page.tsx')"`, "app/[id]/page.tsx"],
    [`bash -c "echo B >> 'my dir'/notes.txt"`, "my dir/notes.txt"],
    [`python3 -c "open('my dir/notes.txt','a')"`, "app/my dir/notes.txt", folder + "/app"],
    ["cd app/routes && echo x > '$id.tsx'", "app/routes/$id.tsx"],
    ["cd app/routes && echo x > ./\\$id.tsx", "app/routes/$id.tsx"],
    ['echo x > "$OUT/routes/\\$id.tsx"', "app/routes/$id.tsx"],
  ]) {
    const changed = files(name, "unrelated.txt");
    const commands = [{ text, folder: cwd, from: AT, to: AT + 1000 }];
    assert.deepEqual([...ranOver(folder, changed, commands, { competing: true })], [name], text);
    assert.deepEqual([...ranOver(folder, changed, commands)], [], text);
  }
  for (const text of [
    `node -e "save('extra.js')"`, `node -e "save('./app/src/a.jsx')"`,
    `bash -c "echo x > 'app/other/a.js'"`, "echo x > app/other/\\$id.tsx",
  ]) {
    const changed = files("a.js", "app/src/a.js", "app/src/$id.tsx");
    assert.deepEqual([...ranOver(folder, changed, [{ text }], { competing: true })], [], text);
  }
});

test("nested path suffixes and escaped literals can only dispute matching files", () => {
  const folder = process.cwd();
  for (const [text, name, other] of [
    [`cd app && python3 -c "open('my dir/notes.txt','a')"`, "app/my dir/notes.txt", "app/other/notes.txt"],
    [`cd app && node -e "save('./routes/[id]/page.tsx')"`, "app/routes/[id]/page.tsx", "app/routes/[slug]/page.tsx"],
    [String.raw`node -e "save('app/O\'Brien/a.txt')"`, "app/O'Brien/a.txt", "app/other/a.txt"],
    [String.raw`cd app/sub && node -e "save('O\'Brien/my file.txt')"`, "app/sub/O'Brien/my file.txt", "app/sub/other/my file.txt"],
    [`node -e "save('app/other/a.js')"`, "app/other/a.js", "app/src/a.js"],
    [`node -e "save('extra.js')"`, "extra.js", "a.js"],
  ]) {
    const changed = files(name, other);
    const commands = [{ text, folder, from: AT, to: AT + 1000 }];
    assert.deepEqual([...ranOver(folder, changed, commands, { competing: true })], [name], text);
    assert.deepEqual([...ranOver(folder, changed, commands)], [], text);
  }
});

test("competing patch headers and brace lists dispute literal basenames across directories", () => {
  const changed = files("src/a.js", "src/b.js", "lib/a.js", "lib/b.js", "src/extra.js", "lib/a.jsx");
  for (const text of [
    "rm src/{a.js,b.js}",
    String.raw`printf '%s\n' '--- a/src/a.js' '+++ b/src/b.js' | helper`,
    "rm ${R}/src/{a.js,b.js}",
    "rm {src,lib}/a.js {src,lib}/b.js",
    "rm unknown/{a.js,${next},b.js}",
    String.raw`cd . && bash -c 'rm unknown/{a\.js,b\.js}'`,
  ]) {
    assert.deepEqual([...ranOver("/work", changed, [{ text }], { competing: true })], ["src/a.js", "src/b.js", "lib/a.js", "lib/b.js"], text);
    assert.deepEqual(own(text, changed), [], text);
  }
});

test("a parallel patch command disputes every edit even alongside visible headers", () => {
  const changed = files("src/über.txt", "mine.txt");
  for (const text of [
    "git apply <<'EOF'\n--- a/src/a.js\n+++ b/src/b.js\nEOF",
    "git apply <<'EOF'\ndiff --git a/src/a.js b/src/b.js\nEOF",
    "patch -p2 <<'EOF'\n--- old/tree/src/a.js\n+++ new/tree/src/b.js\nEOF",
    "git apply <<-'EOF'\n\t--- i/src/a.js\n\t+++ w/src/b.js\n\tEOF",
    "patch <<'EOF'\n--- unknown/a.js\n+++ unknown/b.js\nEOF",
    String.raw`git apply <<< $'--- a/src/a.js\n+++ b/src/b.js\n'`,
    String.raw`printf '--- arbitrary/a\.js\n+++ arbitrary/b\.js\n' | git apply`,
    "git apply <<'EOF'\n--- a/src/extra.js\n+++ b/src/b.jsx\nEOF",
    "grep -c '^diff --git a/' x.diff; git apply changes.diff",
    String.raw`printf '--- a/file\n+++ b/%s\n' "$target" | git apply`,
    "echo '--- status ---' && patch -p1 < changes.diff",
    "echo '--- status ---' && /usr/bin/git -C project apply changes.diff",
    "git apply <<< '--- '", String.raw`printf '--- %s\n+++ %s' "$old" "$new" | git apply`,
    String.raw`printf '--- a/%s\n+++ b/%s' "$file" "$file" | git apply`,
    "git apply changes.diff", "git -C src apply < /tmp/changes", "patch -Np1 < changes.diff",
    String.raw`git apply <<< 'diff --git "a/\303\274ber.txt" "b/\303\274ber.txt"'`,
  ]) {
    assert.deepEqual([...ranOver("/work", changed, [{ text }], { competing: true })], ["src/über.txt", "mine.txt"], text);
    assert.deepEqual(own(text, changed), [], text);
  }
});

test("simple paths and longer names in complex commands do not dispute unrelated files", () => {
  const changed = files("src/a.js", "src/b.js");
  for (const text of [
    "touch other/a.js", "touch other/patch.txt other/a.js", "touch other/fix.patch", "rm src/{extra.js,b.jsx}",
    "helper <<'EOF'\n--- a/src/extra.js\n+++ b/src/b.jsx\nEOF",
  ]) {
    assert.deepEqual([...ranOver("/work", changed, [{ text }], { competing: true })], [], text);
  }
});

test("a quoted tab in a file name does not also identify its prefix or suffix", () => {
  assert.deepEqual(own("touch 'preis\tneu.txt'", files("preis", "neu.txt", "preis\tneu.txt")), ["preis\tneu.txt"]);
});

test("a shell changing folders cannot claim the user's namesake at the root", () => {
  const both = files("index.js", "src/index.js");
  assert.deepEqual(own("/bin/zsh -lc 'cd src && echo 1 >index.js'", both), []);
  assert.deepEqual(own('/bin/bash -c "cd $dir && echo 1 >index.js"', both), []);
  assert.deepEqual(own("/bin/zsh -lc 'cd src && echo 1 >index.js'", files("index.js")), []);
  assert.deepEqual(own("/bin/zsh -lc 'cd src && echo 1 >index.js'", files("src/index.js")), ["src/index.js"]);
});

test("shell quotes enclose the command, inner quotes enclose a single name", () => {
  assert.deepEqual(own("/bin/zsh -lc 'cat a.js'", files("a.js")), []);
  assert.deepEqual(own("/bin/zsh -lc 'touch a.js'", files("a.js")), ["a.js"]);
  assert.deepEqual(own('/bin/bash -lc "sed -i s/x/y/ src/a.js"', files("src/a.js")), ["src/a.js"]);
  assert.deepEqual(own(`/bin/sh -c 'touch "old name.js"'`, files("old", "name.js", "old name.js")), ["old name.js"]);
});

test("escaped spaces and quotes cannot prove authorship of a shorter name", () => {
  const changed = files("name.js", "old", "old name.js");
  for (const command of [String.raw`touch old\ name.js`, String.raw`echo it\'s; touch 'old name.js'`, String.raw`/bin/zsh -lc 'touch old\ name.js'`]) {
    const matched = own(command, changed);
    assert.ok(!matched.includes("name.js") && !matched.includes("old"), command);
  }
  assert.deepEqual(own(String.raw`touch src\a.js`, files("src/a.js")), ["src/a.js"]);
});

test("a shell argument never identifies just the part after a separator", () => {
  const cwd = { folder: process.cwd(), from: AT, to: AT + 1000 };
  const names = files("index.js", "src/index.js", "a,index.js", "foo&index.js");
  const matches = text => [...ranOver(cwd.folder, names, [{ ...cwd, text: "/bin/zsh -lc '" + text + "'" }])];
  assert.deepEqual(matches("touch src/{a.js,index.js,b.js}"), []);
  assert.deepEqual(matches(String.raw`touch foo\&index.js`), []);
  assert.deepEqual(matches('touch "a,index.js"'), ["a,index.js"]);
  assert.deepEqual(matches('touch "foo&index.js"'), ["foo&index.js"]);
  assert.deepEqual(matches("touch a,index.js"), ["a,index.js"]);
  assert.deepEqual(matches("tar -C src -xf a.tar index.js"), []);
  for (const prefix of ["env --chdir=src", "npm --prefix src", "git --work-tree=src", "chdir src &&", "yarn --cwd src", "pnpm --dir src", "git --git-dir=src"]) {
    assert.deepEqual(matches(prefix + " touch index.js"), [], prefix);
  }
  assert.deepEqual(matches("tar -Csrc -xf a.tar index.js"), []);
  assert.deepEqual(matches("cat > src/index.js <<EOF\nindex.js\nEOF"), []);
  assert.deepEqual(matches("git -c a=b -C src restore index.js"), []);
  assert.deepEqual(matches("find src -name index.js -exec sed -i s/a/b/ {} +"), []);
});

test("quoting a directory option cannot assign a name to the root", () => {
  const folder = process.cwd();
  const names = files("index.js", "src/index.js");
  const matches = (text, competing = false) => [...ranOver(folder, names, [{ folder, text, from: AT, to: AT + 1000 }], { competing })];
  for (const prefix of ["yarn '--cwd' src", 'npm "--prefix"=src', 'pnpm --"dir" src', "git '-Csrc'"]) {
    const command = prefix + " touch index.js";
    assert.deepEqual(matches(command), [], prefix);
    assert.deepEqual(matches(command, true), ["index.js", "src/index.js"], prefix);
  }
  assert.deepEqual(matches('tool "--dir-name" src touch index.js'), ["index.js"]);
});

test("a disguised folder change cannot prove ownership at the root", () => {
  const folder = process.cwd(), names = files("index.js", "src/index.js");
  for (const text of [
    "'cd' src && touch index.js", "\\cd src; touch index.js", 'c"d" src && touch index.js',
    "yarn \\--cwd src touch index.js", "yarn --cw\\d src touch index.js", "yarn $'--cwd' src touch index.js",
    "cd; touch index.js", "cd&& touch index.js", "make -sC src index.js", "make -sCsrc index.js", "/bin/zsh -lc 'make -sC src index.js'",
  ]) {
    const commands = [{ text, folder, from: AT, to: AT + 1000 }];
    assert.deepEqual([...ranOver(folder, names, commands)], [], text);
    assert.deepEqual(own(text, files("index.js")), [], text);
    assert.deepEqual([...ranOver(folder, names, commands, { competing: true })], ["index.js", "src/index.js"], text);
  }
  assert.deepEqual(own("make -s index.js", names), ["index.js"]);
  assert.deepEqual(own('touch "cd-notes.txt"', files("cd-notes.txt")), ["cd-notes.txt"]);
});

test("a shell comment or printed text cannot claim a personal save", () => {
  for (const command of [
    "echo hi # a.txt", "touch b.txt;# a.txt", "touch b.txt #a a.txt", "/bin/sh -c 'touch b.txt # a.txt'",
    "touch b.txt\n# a.txt", "touch b.txt # open('/work/app/a.txt')", "echo 'a.txt'", "printf '%s' a.txt",
  ]) {
    assert.deepEqual(own(command, files("a.txt")), [], command);
  }
  assert.deepEqual(own("touch '# a.txt' x#a.txt", files("# a.txt", "x#a.txt", "a.txt")), ["# a.txt", "x#a.txt"]);
  assert.deepEqual(own("echo hi > a.txt", files("a.txt")), ["a.txt"]);
  assert.deepEqual(own("printf '%s' a.txt >> b.txt", files("a.txt", "b.txt")), ["b.txt"]);
  assert.deepEqual(own('echo ">" a.txt', files("a.txt")), []);
  assert.deepEqual(own(`echo "open('/work/app/a.txt')"`, files("a.txt")), []);
  const competing = [{ text: "touch b.txt # a.txt", from: AT, to: AT + 1000 }];
  assert.deepEqual([...ranOver("/work/app", files("a.txt"), competing, { competing: true })], ["a.txt"]);
});

for (const [text, ...inputs] of [
  ["node a.js", "a.js"],
  ["pytest a.py", "a.py"],
  ["node --import ./x.mjs --test a.test.js", "x.mjs", "a.test.js"],
]) test(`running a script or test cannot claim its inputs: ${text}`, () => {
  const changed = files(...inputs, "out.txt");
  assert.deepEqual(own(text, changed), []);
  assert.deepEqual(own(text + " > out.txt", changed), ["out.txt"]);
  assert.deepEqual([...ranOver("/work/app", changed, [{ text }], { competing: true })], inputs);
});

test("reading one path and changing another cannot claim the input", () => {
  for (const command of [
    "sed -n 1,20p a.txt && touch b.txt", "'cat' a.txt && touch b.txt", "sed '-n' 1p a.txt && touch b.txt",
    "sed -ne 1p a.txt && touch b.txt", "sed -nE 1p a.txt && touch b.txt", "sed -E -n 1p a.txt && touch b.txt",
    "sed --quiet 1p a.txt && touch b.txt", "sed 1p a.txt > b.txt", "sed -e 1p a.txt && touch b.txt",
    "cat a.txt && touch b.txt", "/bin/sh -c 'cat a.txt && touch b.txt'", "head a.txt | sort > b.txt",
    "git diff -- a.txt", "/usr/bin/diff a.txt c.txt", "node --test a.txt", "python3.12 a.txt",
    "cat a.txt > b.txt", "sort < a.txt > b.txt", "python3 -c \"print('/work/app/a.txt')\"",
    "python3 -c \"open('/work/app/a.txt','r')\"", "node -e \"readFileSync('/work/app/a.txt')\"",
  ]) {
    assert.deepEqual(own(command, files("a.txt")), [], command);
    assert.deepEqual([...ranOver("/work/app", files("a.txt"), [{ text: command }], { competing: true })], ["a.txt"], command);
  }
  assert.deepEqual(own("git diff -- a.txt > b.txt", files("a.txt", "b.txt")), ["b.txt"]);
  assert.deepEqual(own("cat a.txt > b.txt", files("a.txt", "b.txt")), ["b.txt"]);
});
