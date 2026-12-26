/**
 * A page as lines of text: what a screen reader would find there, in its order,
 * from the tree the browser keeps for that anyway (Accessibility.getFullAXTree).
 * What can be used carries a mark (`[e5]`) that stays with it as long as it is
 * on the page.
 */
const NAME = 200;
/** Nothing of their own to say. What is in them counts. */
const THROUGH = new Set(["generic", "none", "presentation", "RootWebArea", "WebArea", "LayoutTable", "LayoutTableRow", "LayoutTableCell", "LabelText", "Legend", "rowgroup", "Section", "GenericContainer", "paragraph", "strong", "emphasis", "mark", "Pre", "code", "time", "LineBreak", "ListMarker", "Abbr", "subscript", "superscript", "MenuListPopup"]);
const LEFT_OUT = new Set(["InlineTextBox", "LineBreak", "ListMarker"]);
const USED = new Set(["button", "link", "textbox", "searchbox", "combobox", "ComboBoxSelect", "listbox", "option", "checkbox", "radio", "switch", "slider", "spinbutton", "menuitem", "menuitemcheckbox", "menuitemradio", "tab", "treeitem", "DisclosureTriangle", "Date", "DateTime", "InputTime", "ColorWell", "PopUpButton", "Canvas", "Video", "Audio", "PdfRoot"]);
const WORDS = { ComboBoxSelect: "select", MenuListOption: "option", DisclosureTriangle: "button", PopUpButton: "button", Canvas: "canvas", Video: "video", Audio: "audio", Iframe: "frame", Date: "date field", DateTime: "date and time field", InputTime: "time field", ColorWell: "color field", SvgRoot: "image", DescriptionList: "list", ImageMap: "image" };
const STATES = ["disabled", "checked", "expanded", "selected", "pressed", "required", "invalid", "focused", "readonly"];

const line = (text, limit = NAME) => {
  const flat = String(text ?? "").replace(/\s+/g, " ").trim();
  return flat.length > limit ? `${flat.slice(0, limit - 1).toWellFormed()}…` : flat;
};
const quoted = (text) => JSON.stringify(line(text));

/** `/cart` for an address of the page's own origin, else the whole of it. */
export function shortUrl(url, base) {
  try {
    const to = new URL(url);
    return line(to.origin === new URL(base).origin ? to.pathname + to.search + to.hash : url, 160);
  } catch {
    return line(url, 160);
  }
}

function states(properties, focusedToo) {
  const found = [];
  for (const { name, value } of properties) {
    if (!STATES.includes(name) || value?.value === undefined || value.value === "false" || (name === "focused" && !focusedToo)) continue;
    if (["expanded", "checked", "pressed", "selected"].includes(name)) {
      const on = String(value.value);
      if (on === "true") found.push(name);
      else if (on === "mixed") found.push(`${name}: mixed`);
      else if (name === "expanded") found.push("collapsed");
    } else if (value.value) found.push(name);
  }
  return found;
}

/**
 * `frame`: `{ nodes, base }` of the page itself, `inside(backendNodeId)` the
 * same of the one an element on it shows. `mark(backendNodeId)`
 * gives what an element is called. Of a field in `secret` it says that something
 * stands there, not what. Returns the lines.
 */
export function outline({ frame, inside, mark, secret = new Set() }) {
  const lines = [];
  const draw = ({ nodes, base }, level, seen) => {
    const known = new Map(nodes.map((node) => [node.nodeId, node]));
    const visit = (id, depth, above) => {
      const node = known.get(id);
      if (!node || LEFT_OUT.has(node.role?.value)) return;
      const children = (at, name) => (node.childIds || []).forEach((child) => visit(child, at, name));
      const role = node.role?.value || "";
      if (node.ignored) {
        children(depth, above);
        return;
      }
      const name = line(node.name?.value);
      const properties = node.properties || [];
      // The options of a closed list are chosen by its words, not clicked.
      const can = USED.has(role) || (!["RootWebArea", "WebArea", "Iframe", "MenuListOption"].includes(role) && properties.some((one) => one.name === "focusable" && one.value?.value));
      if (role === "StaticText") {
        if (!name || (above && above.includes(name))) return;
        const last = lines.at(-1);
        // Words of one sentence, taken apart by a link or bold letters.
        if (last?.text && last.depth === depth) last.words = `${last.words} ${name}`;
        else lines.push({ depth, text: true, words: name });
        return;
      }
      if (THROUGH.has(role) && !can) {
        children(depth, above);
        return;
      }
      const value = node.value?.value;
      const hidden = secret.has(node.backendDOMNodeId);
      const url = properties.find((one) => one.name === "url")?.value?.value;
      const heading = role === "heading" ? properties.find((one) => one.name === "level")?.value?.value : null;
      const words = [
        WORDS[role] || (THROUGH.has(role) ? "element" : role), heading, name && quoted(name), can && node.backendDOMNodeId ? `[${mark(node.backendDOMNodeId)}]` : "",
        hidden ? value && "filled in" : value !== undefined && value !== "" && String(value) !== name && role !== "link" ? `value ${quoted(value)}` : "",
        ...states(properties, can), role === "link" && url ? `→ ${shortUrl(url, base)}` : "",
      ].filter(Boolean).join(" ");
      const at = lines.push({ depth, words });
      const other = role === "Iframe" && !seen.includes(node.backendDOMNodeId) ? inside(node.backendDOMNodeId) : null;
      if (other) draw(other, depth + 1, [...seen, node.backendDOMNodeId]);
      else if (!hidden) children(depth + 1, `${above} ${name}`);
      // An unnamed box around nothing says nothing.
      if (!name && !can && !other && lines.length === at && !value) lines.pop();
    };
    const root = nodes.find((node) => !node.parentId) || nodes[0];
    if (root) visit(root.nodeId, level, "");
  };
  draw(frame, 0, []);
  // The words beside a field are its name already.
  return lines.filter(({ text, words }, i) => !(text && lines[i + 1] && !lines[i + 1].text && lines[i + 1].words.includes(quoted(words)))).map(({ depth, words, text }) => `${"  ".repeat(Math.min(depth, 12))}${text ? quoted(words) : words}`);
}
