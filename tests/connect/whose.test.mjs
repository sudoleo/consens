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
