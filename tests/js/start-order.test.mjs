import { readFileSync } from "node:fs";
import { parseAst } from "vite";
import { expect, it } from "vitest";

// A later group can supply a stand-in (later.test.mjs). Nothing can stand
// in for app.js while the browser is still evaluating auth or Firebase.
const key = node => node?.computed ? node.property.value : node?.property?.name;
const app = node => node?.type === "Identifier" && node.name === "App"
  || node?.object?.name === "window" && key(node) === "App";

// App.name?.method() works before its owner exists. chat-list.js also
// encloses its whole block for connected computers in if (App.connectChats).
function guards(node, name) {
  if (node?.type === "LogicalExpression" && node.operator === "&&") {
    return guards(node.left, name) || guards(node.right, name);
  }
  return app(node?.object) && key(node) === name;
}

function references(source) {
  const writes = new Set(), reads = new Set();
  const functions = new Map(), called = new Set();
  const conditions = [];
  function visit(node, parent, immediate) {
    if (!node?.type) return;
    if (["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"].includes(node.type)
        && parent?.callee !== node) {
      // Only follow unambiguous calls by name within this file. Don't
      // conflate two unrelated helpers named init in different closures.
      const name = node.id?.name || parent?.id?.name;
      if (name) functions.set(name, functions.has(name) ? null : node);
      immediate = false;
    }
    if (immediate && node.type === "CallExpression" && node.callee.type === "Identifier") called.add(node.callee.name);
    if (node.type === "MemberExpression" && app(node.object) && key(node)) {
      if (parent.type === "AssignmentExpression" && parent.left === node && parent.operator === "=") writes.add(key(node));
      else if (immediate && !parent.optional
          && !conditions.some(test => guards(test, key(node)))) reads.add(key(node));
    }
    if (node.type === "CallExpression" && node.callee.object?.name === "Object" && key(node.callee) === "assign"
        && app(node.arguments[0])) {
      for (const arg of node.arguments.slice(1)) {
        for (const item of arg.properties || []) if (item.key) writes.add(item.key.name || item.key.value);
      }
    }
    if (immediate && node.type === "VariableDeclarator" && node.id.type === "ObjectPattern" && app(node.init)) {
      for (const item of node.id.properties) if (item.key) reads.add(item.key.name || item.key.value);
    }
    for (const child of Object.values(node)) {
      if (Array.isArray(child)) child.forEach(item => visit(item, node, immediate));
      else if (child?.type) {
        const guarded = node.type === "IfStatement" && child !== node.alternate;
        if (guarded) conditions.push(node.test);
        visit(child, node, immediate);
        if (guarded) conditions.pop();
      }
    }
  }
  visit(parseAst(source), null, true);
  for (const name of called) {
    const fn = functions.get(name);
    if (fn) visit(fn.body, fn, true);
  }
  return { writes, reads };
}

it("follows immediately invoked wrappers and leaves callbacks to their owners", () => {
  const data = references(`
    (() => {
      Object.assign(window.App, { early, other: 1 });
      App.ready = true;
      const { picker } = App;
      window.App.chat.open();
      App['start']();
      App.optional?.show();
      if (App.present && selected) App.present.open();
      if (App.required.show()) return;
      const init = () => mount();
      function mount() { App.nested(); }
      init();
      document.addEventListener('click', () => App.onClick());
    })();
  `);
  expect([...data.writes]).toEqual(["early", "other", "ready"]);
  expect([...data.reads]).toEqual(["picker", "chat", "start", "required", "nested"]);
});

it("keeps the first scripts independent of exports from the second stage", () => {
  const read = file => readFileSync(file, "utf8");
  const { groups, later } = JSON.parse(read("static/js/bundles.json"));
  const modules = [...groups, ...later].flatMap(group => (group.files || [group.entry]).map(entry => {
    const file = entry.file || entry;
    return { file, group: group.name, ...references(read(file)) };
  }));
  const first = modules.filter(m => ["head", "auth", "firebase"].includes(m.group));
  const exports = new Set(first.flatMap(m => [...m.writes]));
  const violations = [];
  for (const { file, reads } of first) {
    for (const name of reads) {
      if (exports.has(name)) continue;
      const owner = modules.find(m => m.writes.has(name));
      if (owner) violations.push(`${file} reads App.${name} from ${owner.group} (${owner.file})`);
    }
  }
  expect(violations).toEqual([]);
  for (const name of ["enterSends", "runRegistry", "earlySend", "chatList", "chatProjects", "authState"]) {
    expect(exports, name).toContain(name);
  }
});
