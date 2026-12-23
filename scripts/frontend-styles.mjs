/**
 * Which rules of app.css come with a later group (bundles.json "later").
 *
 * The sheets under static/css keep their rules where they belong by subject;
 * nobody has to sort them. A class or id belongs to a group when only the
 * group's own files mention it (its scripts, and the `markup` of the page that
 * it alone opens). A rule goes into the group's sheet when each of its
 * selectors needs such a name: nothing it can match exists before.
 *
 * A group's sheet stands after app.css. Between two rules of equal weight the
 * later one wins, so a rule stays in app.css when one that used to follow it
 * would otherwise come before it.
 */
import postcss from "postcss";

const isKeyframes = (node) => /keyframes$/i.test(node.name || "");

/** Splits at `separator` (a RegExp for one character) outside brackets. */
function splitOutside(text, separator) {
  const parts = [];
  let depth = 0, from = 0;
  for (let i = 0; i < text.length; i++) {
    if ("([".includes(text[i])) depth++;
    else if (")]".includes(text[i])) depth--;
    else if (!depth && separator.test(text[i])) { parts.push(text.slice(from, i)); from = i + 1; }
  }
  parts.push(text.slice(from));
  return parts.map((part) => part.trim()).filter(Boolean);
}

/** [name, argument] of every functional pseudo-class, and the text without them. */
function functions(selector) {
  const found = [];
  let rest = "";
  for (let i = 0; i < selector.length; i++) {
    const start = /^:([\w-]+)\(/.exec(selector.slice(i));
    if (!start) { rest += selector[i]; continue; }
    let depth = 1, end = i + start[0].length;
    while (depth && end < selector.length) { if (selector[end] === "(") depth++; if (selector[end] === ")") depth--; end++; }
    found.push([start[1], selector.slice(i + start[0].length, end - 1)]);
    i = end - 1;
  }
  return { found, rest };
}

const names = (text) => [...text.matchAll(/[.#]([A-Za-z_][\w-]*)/g)].map((match) => match[1]);

/** The classes and ids (with `attributes`, those too) an element or one of its ancestors must have. */
function required(selector, attributes = false) {
  const { found, rest } = functions(selector);
  const own = names(rest.replace(/\[[^\]]*\]/g, ""));
  if (attributes) own.push(...[...rest.matchAll(/\[([\w-]+)/g)].map((match) => match[1]));
  // :is() and :where() require what all their choices share.
  for (const [name, argument] of found) {
    if (name !== "is" && name !== "where") continue;
    const choices = splitOutside(argument, /,/).map((choice) => required(choice, attributes));
    own.push(...choices[0].filter((item) => choices.every((choice) => choice.includes(item))));
  }
  return own;
}

export function specificity(selector) {
  const { found, rest } = functions(selector);
  const bare = rest.replace(/\[[^\]]*\]/g, "[]");
  const count = [
    (bare.match(/#[\w-]+/g) || []).length,
    (bare.match(/\.[\w-]+|\[\]|(?<!:):(?!:)[\w-]+/g) || []).length,
    (bare.replace(/#[\w-]+|\.[\w-]+|\[\]|::?[\w-]+/g, " ").match(/[a-z][\w-]*/gi) || []).length + (bare.match(/::[\w-]+/g) || []).length,
  ];
  for (const [name, argument] of found) {
    if (name === "where") continue;
    if (["is", "not", "has"].includes(name)) {
      const most = splitOutside(argument, /,/).map(specificity).sort(compare).at(-1) || [0, 0, 0];
      most.forEach((value, index) => { count[index] += value; });
    } else count[1] += 1;
  }
  return count;
}
const compare = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

/** The element a selector is about: its tag, ids, classes and pseudo-element. */
function subject(selector) {
  const compound = splitOutside(selector.replace(/\s*([>+~])\s*/g, "$1"), /[\s>+~]/).at(-1) || "";
  const { found, rest } = functions(compound);
  const listed = [];
  for (const [name, argument] of found) if (name === "is" || name === "where") for (const choice of splitOutside(argument, /,/)) listed.push(...names(choice));
  return {
    tag: /^[a-z][\w-]*/i.exec(rest)?.[0].toLowerCase() || null,
    ids: [...rest.matchAll(/#([\w-]+)/g)].map((match) => match[1]),
    names: [...names(rest), ...listed],
    pseudo: /::([\w-]+)/.exec(compound)?.[1] || (/:(before|after)\b/.exec(rest)?.[1] ?? null),
  };
}

const STATE = /^(is|has|viewer)-/;
/** Whether both can be about one element, as far as names tell. */
function meet(a, b, apart) {
  if (a.pseudo !== b.pseudo) return false;
  if (a.tag && b.tag && a.tag !== b.tag) return false;
  if (a.ids.length && b.ids.length && !a.ids.some((id) => b.ids.includes(id))) return false;
  const left = a.names.filter((name) => !STATE.test(name)), right = b.names.filter((name) => !STATE.test(name));
  if (!left.length || !right.length) return true;
  return left.some((one) => right.some((other) => one === other || !apart(one, other)));
}

const SIDES = /^(top|right|bottom|left)$/;
function touches(a, b) {
  if (a === b || a.startsWith(`${b}-`) || b.startsWith(`${a}-`) || a === "all" || b === "all") return true;
  const pair = (one, other) => (one === "inset" && SIDES.test(other)) || (one === "font" && other === "line-height")
    || (one === "grid-area" && /^grid-(row|column)/.test(other));
  return pair(a, b) || pair(b, a);
}

/** Without comments; only those on lines of their own, as "image/*" opens none. */
const bare = (text) => text.replace(/^\s*\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->|\{#[\s\S]*?#\}/gm, "").replace(/^\s*\/\/.*$/gm, "");
const words = (text) => text.match(/[A-Za-z_][\w-]*/g) || [];
/** Beginnings a script completes itself: `state-${name}`, "state-" + name. */
const begun = (text) => [...text.matchAll(/([A-Za-z_][\w-]*-)(?:\$\{|["'`]\s*\+)/g)].map((match) => match[1]);

/**
 * `css` in cascade order, `groups` [{ name, texts }] with the files and the
 * markup of each surface, `outside` the texts of everything else in the page.
 * Returns { start, later: { name: css }, kept } with the number of rules that
 * stay only for the order's sake.
 */
export function splitStyles(css, groups, outside) {
  const root = postcss.parse(css);
  const sources = groups.map((group) => group.texts.map(bare));
  const elsewhere = groups.map((_, own) => {
    const texts = [...outside.map(bare), ...sources.filter((_, index) => index !== own).flat()];
    return { said: new Set(texts.flatMap(words)), begun: [...new Set(texts.flatMap(begun))] };
  });
  const owners = groups.map((_, index) => {
    const own = new Set(sources[index].flatMap(words));
    const { said, begun: beginnings } = elsewhere[index];
    return (name) => own.has(name) && !said.has(name) && !beginnings.some((beginning) => name.startsWith(beginning));
  });

  // Per file of a surface: every word in it, and the words it shares a string
  // or an attribute with. A name in data-* also counts as the script writes it.
  const parts = sources.map((texts) => texts.map((text) => {
    const beside = new Map();
    for (const [, , string] of text.matchAll(/(["'`])((?:(?!\1)[^\n]){1,400})\1/g)) {
      const all = words(string);
      for (const name of all) { if (!beside.has(name)) beside.set(name, new Set()); all.forEach((other) => beside.get(name).add(other)); }
    }
    return { beside, said: new Set(words(text)) };
  }));
  const camel = (name) => name.replace(/^data-/, "").replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
  // What <html> and <body> carry holds for every surface.
  const page = new Set();
  root.walkRules((rule) => {
    for (const [, compound] of rule.selector.matchAll(/(?:^|[\s,>(])(?:html|body|:root)((?:[.#:[][^\s,>+~]*)*)/g)) names(compound).forEach((name) => page.add(name));
  });

  const rules = [];
  root.walkRules((rule) => {
    if (rule.parent.type === "atrule" && isKeyframes(rule.parent)) return;
    // Nested rules go with the rule they stand in.
    for (let around = rule.parent; around; around = around.parent) if (around.type === "rule") return;
    const selectors = splitOutside(rule.selector, /,/);
    const needed = selectors.map((selector) => required(selector));
    const place = owners.findLastIndex((owns) => needed.every((all) => all.some(owns)));
    const sets = [];
    rule.walkDecls((node) => sets.push([node.prop.startsWith("--") ? node.prop : node.prop.toLowerCase(), Boolean(node.important)]));
    rules.push({
      rule, place, sets, order: rules.length,
      selectors: selectors.map((selector) => ({
        weight: specificity(selector).join(),
        about: subject(selector),
        needs: required(selector, true).filter((name) => !STATE.test(name) && !page.has(name)),
      })),
    });
  });
  /** Whether `other` can be about the element `item` is about, seen from the files of `item`'s surface. */
  const near = (item, one, other) => parts[item.place].some(({ said, beside }) => {
    const mentions = (name) => said.has(name) || (name.startsWith("data-") && said.has(camel(name)));
    const mine = one.about.names.filter((name) => !STATE.test(name));
    return (!mine.length || mine.some((name) => said.has(name))) && other.needs.every(mentions)
      && meet(one.about, other.about, (a, b) => !beside.get(a)?.has(b));
  });
  const collide = (a, b) => a.sets.some(([one, first]) => b.sets.some(([other, second]) => first === second && touches(one, other)))
    && a.selectors.some((one) => b.selectors.some((other) => one.weight === other.weight && near(a, one, other)));

  const byWeight = new Map();
  for (const item of rules) for (const weight of new Set(item.selectors.map((selector) => selector.weight))) {
    if (!byWeight.has(weight)) byWeight.set(weight, []);
    byWeight.get(weight).push(item);
  }
  // A rule that goes back to the start can hold others there: until none does.
  let kept = 0;
  for (let changed = true; changed;) {
    changed = false;
    for (const item of rules) {
      if (item.place < 0) continue;
      const followers = [...new Set(item.selectors.flatMap((selector) => byWeight.get(selector.weight)))]
        .filter((other) => other.order > item.order && other.place < item.place);
      if (followers.some((other) => collide(item, other))) { item.place = -1; kept += 1; changed = true; }
    }
  }

  // Each group's rules inside the same @media and @supports they stand in.
  const sheets = groups.map(() => postcss.root());
  const shells = groups.map(() => new Map());
  const shellFor = (place, parent) => {
    if (parent.type === "root") return sheets[place];
    if (!shells[place].has(parent)) {
      const shell = parent.clone({ nodes: [] });
      shellFor(place, parent.parent).append(shell);
      shells[place].set(parent, shell);
    }
    return shells[place].get(parent);
  };
  for (const { rule, place } of rules) {
    if (place < 0) continue;
    const shell = shellFor(place, rule.parent);
    shell.append(rule.clone());
    rule.remove();
  }
  root.walkAtRules((node) => { if (node.nodes && !node.nodes.some((child) => child.type !== "comment") && !isKeyframes(node)) node.remove(); });
  const later = Object.fromEntries(groups.map((group, index) => [group.name, sheets[index].toString()]));
  return { start: root.toString(), later, kept };
}
