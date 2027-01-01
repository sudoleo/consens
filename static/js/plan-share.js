// App.planShare: a public page from an answer of the user's own computer
// (docs/connect.md "Teilen"), in its chat there or where the conversation went
// on at consens. Such words name what is on that computer, so this page draws
// up what goes out, shows exactly that, and hands it in with the click and not
// before (share-dialog.js asks for `prepare`).
//   draft(turn, {devices, folder})   what would go out, or null without an answer
//   names(turn)                      what draft() has to know where the turn goes
//                                    on without its steps (chat-handoff.js)
//   open(turn, {trigger, chatId})    the dialog with the preview
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const t = (text, values) => App.t(text, values);

  const MAX_QUESTION = 2000, MAX_ANSWER = 100000, MAX_SOURCES = 50;

  // --- What stays on the computer --------------------------------------------------
  // "…" stands for a path, a folder or a computer; the sign before it lets the
  // preview mark the place and is gone from what is sent.
  const MARK = "\uE000", GAP = `${MARK}…`;
  const plain = text => text.replaceAll(MARK, "");

  // What a page may link: the server's rule (share_snapshots.public_link).
  const PRIVATE_HOST = /(^|\.)(localhost|local|internal|lan|home|corp|intranet|flycast)$|\.sprites\.(dev|app)$/i;
  const SECRET = /token|key|sig|secret|passw|auth|session|credential|code/i;
  const ADDRESS = /^(\d{1,3}(\.\d{1,3}){3}|\[.*\])$/;
  const LOOPBACK = /^(localhost|127(\.\d+){3}|0\.0\.0\.0|\[::1\])$/i;
  function parsed(value) {
    try { return new URL(value); } catch (_) { return null; }
  }
  function publicLink(value) {
    value = App.linkCredentials.fragment(String(value || "").trim());
    const url = parsed(value);
    if (!url || !/^https?:$/.test(url.protocol) || url.href.length > 1000 || !url.hostname.includes(".") || url.username || url.password) return "";
    if (!["", "80", "443"].includes(url.port) || PRIVATE_HOST.test(url.hostname) || ADDRESS.test(url.hostname)) return "";
    return [...url.searchParams.keys()].some(name => SECRET.test(name)) ? "" : value;
  }

  // An address as words. One on this very computer says nothing about it
  // (localhost); one in the user's network does, and so does a sign-in.
  function address(value) {
    if (/^(file|vscode|cursor|jetbrains):/i.test(value)) return GAP + lastOf(decoded(value));
    const url = parsed(value);
    if (!url) return value;
    if (!LOOPBACK.test(url.hostname) && (PRIVATE_HOST.test(url.hostname) || PRIVATE_IP.test(url.hostname))) return GAP;
    let kept = value;
    if (url.username || url.password) kept = kept.replace(/\/\/[^/@]*@/, `//${GAP}@`);
    if ([...url.searchParams.keys()].some(name => SECRET.test(name))) kept = kept.replace(/\?.*$/, `?${GAP}`);
    return kept;
  }
  const PRIVATE_IP = /^(10(\.\d{1,3}){3}|192\.168(\.\d{1,3}){2}|172\.(1[6-9]|2\d|3[01])(\.\d{1,3}){2}|169\.254(\.\d{1,3}){2}|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])(\.\d{1,3}){2})$/;
  const decoded = value => { try { return decodeURIComponent(value); } catch (_) { return value; } };

  // The name of a file may stay, the way to it and the name of a folder not.
  const PLACE = /(:\d+([:-]\d+)*|#L\d+(-L?\d+)?)$/;
  const FILE = /^(\.?[^.].*\.[A-Za-z][A-Za-z0-9]{0,9}|\.[a-z][\w.-]*|Makefile|Dockerfile|LICENSE|README|Gemfile|Procfile)$/;
  function lastOf(path, names = []) {
    const place = PLACE.exec(path)?.[0] || "", last = path.slice(0, path.length - place.length).split(/[\\/]/).at(-1);
    return FILE.test(last) && !names.includes(last.toLowerCase()) ? `/${last}${place}` : "";
  }

  const STEP = String.raw`(?:\[[\w.$-]+\]|\([\w.-]+\)|[^\s"'\`<>|()\[\]{}*,;…“”„])`;
  // A terminal writes the space in a name as "\\ ".
  const ESCAPED = String.raw`(?:\\[ ()&']|${STEP})`, unescaped = path => path.replace(/\\([ ()&'])/g, "$1");
  const HOME = String.raw`(?:~|\$HOME|\$\{HOME\}|\$env:USERPROFILE|%(?:USERPROFILE|APPDATA|LOCALAPPDATA)%)[\\/]`;
  const DRIVE = String.raw`[A-Za-z]:[\\/](?![\\/]|Windows\b|Program(?:\s|Data\b))`;
  const FOREIGN = "Users|home|root|Volumes|private|var/folders", WORKED = "tmp|var/www|var/tmp|mnt|media|srv|workspaces?";
  const escaped = value => value.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

  // Where such a path may begin: not in the middle of a word or an address.
  const atStart = (text, index) => index === 0 || !/[\w/.:~}\\-]/.test(text[index - 1]);

  function rooted(known) {
    const roots = [FOREIGN, ...(known.reaches ? [WORKED] : []), ...known.roots.map(escaped)].join("|");
    const network = known.reaches ? String.raw`|\\\\[\w.-]{2,}\\(?=[\w$])` : "";
    return new RegExp(`(?:${HOME}|${DRIVE}|/(?:${roots})/${network})${ESCAPED}*`, "g");
  }

  // A folder may have a space in its name. Outside of quotes the path goes on
  // behind one where the words up to the next slash look like such a name, or
  // where they are the name of the chat's own folder.
  function pathEnd(text, start, end, names) {
    for (;;) {
      const last = Math.max(text.lastIndexOf("/", end - 1), text.lastIndexOf("\\", end - 1)) + 1;
      const name = names.find(one => one.includes(" ") && last > start && end < last + one.length && text.slice(last, last + one.length).toLowerCase() === one);
      const more = name ? [text.slice(end, last + name.length)]
        : FILE.test(text.slice(last, end)) ? null : /^ (?!&&|-+\w)[\p{Lu}\d&_(-][^\s/\\"'`<>|]*(?: [^\s/\\"'`<>|]+){0,3}[\\/]/u.exec(text.slice(end, end + 120));
      if (!more) return end;
      end += more[0].length;
      end += new RegExp(`^${ESCAPED}*`).exec(text.slice(end))[0].length;
    }
  }

  function withoutPaths(text, known) {
    const { said, names } = known, pattern = rooted(known);
    let written = "", done = 0;
    for (let found; (found = pattern.exec(text));) {
      if (!atStart(text, found.index)) { pattern.lastIndex = found.index + 1; continue; }
      // Between quotes all of it is the path.
      const close = { "`": "`", '"': '"', "'": "'", "“": "”", "„": "“" }[text[found.index - 1]];
      const quoted = close ? text.indexOf(close, found.index) : -1;
      let end = quoted > 0 && !/\n|\s[-/~$|&]/.test(text.slice(found.index, quoted)) ? quoted : pathEnd(text, found.index, found.index + found[0].length, names);
      while (end > found.index + 1 && /[.,;:!?…]/.test(text[end - 1])) end -= 1;
      const path = text.slice(found.index, end);
      written += text.slice(done, found.index) + (said(path) ? path : GAP + lastOf(unescaped(path), names));
      done = pattern.lastIndex = end;
    }
    return written + text.slice(done);
  }

  // Ways inside the chat's folder ("src/shop/cart.js"). In a block of code
  // only those the work itself touched: an import is no such way.
  const PART = `(?:\\\\ |${STEP.replace("[^", "[^/\\\\")})`;
  const INNER = new RegExp(`(?:\\.{1,2}/)*(?:${PART}{1,200}/)+${PART}{0,200}`, "g");
  function withoutInner(text, known, block) {
    if (!known.reaches) return text;
    return text.replace(INNER, (whole, index) => {
      const end = /[.,;:!?]*$/.exec(whole)[0], path = unescaped(whole.slice(0, whole.length - end.length));
      if (!atStart(text, index) || known.said(path)) return whole;
      const place = PLACE.exec(path)?.[0] || "", bare = path.slice(0, path.length - place.length).replace(/^(\.{1,2}\/)+/, "");
      if (!bare.includes("/")) return whole;
      const dir = bare.replace(/\/$/, ""), touched = known.inner(bare);
      if (touched || known.dirs.has(dir) || bare.split("/").slice(0, -1).some(part => known.names.includes(part.toLowerCase()))) return GAP + lastOf(path, known.names) + end;
      const [first] = bare.split("/");
      if (block || first.startsWith("@") || /^[\w-]+(\.[\w-]+)+$/.test(first) || !FILE.test(bare.split("/").at(-1))) return whole;
      return GAP + lastOf(path, known.names) + end;
    });
  }

  // "anna@mbp shop % ls": who and where stand before a command that was typed.
  const PROMPT = /^([ \t]*[[(]?)[\w.-]{1,64}@[\w.-]{1,64}(?=[ :][^\n]{0,200}?[$%#](?: |$))/gm;
  function withoutNames(text, known) {
    let kept = text.replace(PROMPT, (whole, before) => (known.said(whole.trim()) ? whole : before + GAP)).replace(/(^|[^\w.])(\d{1,3}(?:\.\d{1,3}){3})(?![\w.]*\d)/g, (whole, before, ip) => (PRIVATE_IP.test(ip) && !known.said(ip) ? before + GAP : whole));
    for (const pattern of known.patterns) kept = kept.replace(pattern, (whole, before, name, after) => before + GAP + (typeof after === "string" ? after : ""));
    return kept;
  }

  // One piece of text that is no link target: its addresses, then the rest.
  const ADDRESSES = /\b[a-z][a-z0-9+.-]{0,30}:\/\/[^\s<>"'`|]+/gi;
  function cleaned(text, known, block = false) {
    let written = "", done = 0;
    const words = part => withoutNames(withoutInner(withoutPaths(part, known), known, block), known);
    for (const found of text.matchAll(ADDRESSES)) {
      const tail = /[.,;:!?*_]*$/.exec(found[0])[0];
      let url = found[0].slice(0, found[0].length - tail.length);
      // The bracket that closes the sentence around it is not a part of it.
      while (/[)\]]$/.test(url) && url.split(/[)\]]/).length > url.split(/[([]/).length) url = url.slice(0, -1);
      written += words(text.slice(done, found.index)) + (known.said(url) ? url : address(url));
      done = found.index + url.length;
    }
    return written + words(text.slice(done));
  }

  // --- Markdown -----------------------------------------------------------------------
  const CODE = /(^ {0,3}(`{3,}|~{3,})[^]*?(?:^ {0,3}\2[`~]*[ \t]*$|$(?![^]))|`+(?!`)[^\n]*?[^`\n]`+(?!`))/gm;
  const PICTURE = /!\[[^\]\n]*\](?:\([^)\n]*\)|\[[^\]\n]*\])|<img\b[^>]*>/gi;
  const LINK = /\[((?:[^[\]\n]|\[[^\]\n]*\])*)\]\(\s*(?:<([^>\n]*)>|((?:[^\s()]|\([^\s()]*\))*))(?:\s+(?:"[^"\n]*"|'[^'\n]*'|\([^)\n]*\)))?\s*\)/g;
  const TARGET = /^ {0,3}\[([^\]\n]+)\]:[ \t]*(?:<([^>\n]*)>|(\S+)).*$/gm;
  const CITED = /\[(S\d+(?:,\s*S?\d+)*)\](?!\()/gi;

  function prose(text, known, links) {
    const kept = [];
    const keep = value => { kept.push(value); return `\uE001${kept.length - 1}\uE001`; };
    return cleaned(text.replace(PICTURE, "")
      .replace(TARGET, (whole, id, angled, bare) => (publicLink(angled ?? bare) ? keep(`[${id}]: ${angled ?? bare}`) : ""))
      .replace(LINK, (whole, label, angled, bare) => {
        const target = publicLink(angled ?? bare);
        return target ? `[${label}]${keep(`(${angled === undefined ? target : `<${target}>`})`)}` : label;
      })
      .replace(/\[([^\]\n]+)\]\[([^\]\n]*)\]/g, (whole, label, id) => (links.get((id || label).toLowerCase()) === false ? label : whole))
      .replace(CITED, (whole, list) => {
        const ids = list.split(",").map(part => `S${part.replace(/\D/g, "")}`);
        const left = ids.filter(id => !known.closed.has(id));
        return left.length === ids.length ? whole : left.length ? `[${left.join(", ")}]` : "";
      }), known).replace(/\uE001(\d+)\uE001/g, (_, index) => kept[index]);
  }

  const strip = text => App.linkCredentials.strip(String(text || ""), GAP);
  function answer(raw, known) {
    const whole = strip(String(raw || "").slice(0, MAX_ANSWER).replace(/\r\n?/g, "\n").replace(/[\uE000\uE001]/g, ""));
    const links = new Map(Array.from(whole.matchAll(TARGET), ([, id, angled, bare]) => [id.toLowerCase(), Boolean(publicLink(angled ?? bare))]));
    let written = "", end = 0;
    for (const code of whole.matchAll(CODE)) {
      written += prose(whole.slice(end, code.index), known, links) + cleaned(code[0], known, /^ {0,3}(`{3}|~{3})/.test(code[0]));
      end = code.index + code[0].length;
    }
    return (written + prose(whole.slice(end), known, links)).replace(/\n{3,}/g, "\n\n").trim();
  }

  // --- What names this computer ---------------------------------------------------------
  // "Mac" or "Home" says nothing about it, and would be missing everywhere.
  const COMMON = /^((my|mein)\s+)?(mac|pc|macbook|imac|mac ?mini|mac ?studio|macbook ?(pro|air)|mac ?pro|desktop|laptop|notebook|computer|rechner|windows|linux|ubuntu|debian|server|home|work|office|büro|arbeit)( \d+)?$/i;
  const spellings = name => [name, name.replace(/['’]/g, "").replace(/\s+/g, "-"), name.replace(/['’]/g, "").replace(/\s+/g, "")];
  const strings = (turn, key) => (turn.agent_activity || []).map(item => item?.[key]).filter(value => typeof value === "string");

  // The rest of a turn says it, or, after the conversation has moved, its
  // `place_names`. Without those the chat may have worked in any folder.
  function placeOf(turn, { devices = [], folder = "" }) {
    const told = turn.place_names && typeof turn.place_names === "object" ? turn.place_names : {};
    const list = key => (Array.isArray(told[key]) ? told[key] : []).filter(value => typeof value === "string" && value);
    const files = [...(turn.changes?.files || []).map(file => file.path), ...strings(turn, "path")].filter(Boolean);
    const outer = [...files.filter(path => path.startsWith("/")), ...strings(turn, "command").flatMap(command => Array.from(command.matchAll(/\bcd\s+["']?(\/[^\s"';&]+)/g), found => found[1]))];
    const inner = [...files.filter(path => !/^([/~]|[A-Za-z]:)/.test(path)).map(path => path.replace(/\\/g, "/")), ...list("files")];
    const roots = [...outer.map(path => path.split("/")[1]).filter(root => root && !/^(usr|bin|sbin|etc|dev|opt|lib\d*|proc|sys|var|System|Library|Applications)$/.test(root)), ...list("roots")];
    const users = [...Array.from([turn.consensus, ...files, ...strings(turn, "command")].join("\n").matchAll(/(?:\/(?:Users|home)\/|[A-Za-z]:[\\/]Users[\\/])([^\s\\/"'`<>|:]+)/g), found => found[1]), ...list("users")]
      .filter(user => !/^(shared|public|default|user|runner|ubuntu|admin)$/i.test(user));
    return { inner, roots: [...new Set(roots)], users: [...new Set(users)], devices: [...new Set([...devices, ...list("devices")])],
      folder: typeof told.folder === "string" && told.folder ? told.folder : folder,
      reaches: typeof told.reaches === "boolean" ? told.reaches : ["folder", "all"].includes(turn.agent_settings?.project?.access) || (turn.answer_origin === "plan" && !turn.plan_chat) };
  }

  // Only what the words of this answer show anyway: the rest of a path, other
  // files and other names stay behind.
  function names(turn, where) {
    const place = placeOf(turn, where), all = [turn.question, turn.consensus, ...(turn.sources || []).map(source => source?.title)].join("\n");
    const text = `${all}\n${unescaped(all).replace(/\\/g, "/")}`, lower = text.toLowerCase(), shown = value => lower.includes(value.toLowerCase());
    const short = (values, most) => [...new Set(values)].filter(value => value.length <= 300).slice(0, most);
    const pieces = place.inner.flatMap(file => {
      const parts = file.split("/"), found = [];
      const from = parts.findIndex((_, index) => text.includes(parts.slice(index).join("/")));
      if (from === 0) return [file];
      if (from > 0 && from < parts.length - 1) found.push(`…/${parts.slice(from).join("/")}`);
      const to = parts.findLastIndex((_, index) => index > 0 && text.includes(`${parts.slice(0, index).join("/")}/`));
      if (to > 0) found.push(`${parts.slice(0, to).join("/")}/`);
      return found;
    });
    return { reaches: place.reaches, folder: shown(place.folder) && place.folder.length <= 300 ? place.folder : "",
      devices: short(place.devices.filter(name => !COMMON.test(name.trim())).flatMap(name => spellings(name.trim())).filter(shown), 20),
      users: short(place.users.filter(shown), 20), roots: short(place.roots.filter(root => shown(`/${root}/`)), 20), files: short(pieces, 200) };
  }

  function knowing(turn, question, where) {
    const asked = question.toLowerCase(), said = value => asked.includes(value.toLowerCase());
    const { inner, roots, devices, folder, reaches, ...place } = placeOf(turn, where);
    const dirs = new Set(inner.flatMap(path => path.split("/").slice(0, -1).map((_, index, parts) => parts.slice(0, index + 1).join("/"))));
    const users = place.users.filter(user => !said(user));
    const names = folder && !said(folder) ? [folder.toLowerCase()] : [];
    // A name as a whole word: {what stands before it}{name}.
    const START = "(^|[^\\p{L}\\p{N}_])", END = "(?![\\p{L}\\p{N}_])";
    const word = name => `${START}(${escaped(name)})${END}`;
    const patterns = [];
    const add = (source, flags = "giu") => patterns.push(new RegExp(source, flags));
    for (const name of devices.filter(name => name && !COMMON.test(name.trim()) && !said(name)))
      for (const one of new Set(spellings(name.trim()))) add(`${START}(${escaped(one)}(?:\\.(?:local|fritz\\.box|lan))?)${END}`);
    for (const name of names) {
      // A name like "shop" is a word, too: only where it stands as a name.
      if (/[\d_\-. ]|\p{Ll}\p{Lu}/u.test(folder)) add(word(name));
      else {
        add(`([\`"'“„])(${escaped(name)})(/?[\`"'”“])`);
        add(`((?:folder|directory|project|repo(?:sitory)?|ordner|verzeichnis|projekt|projektordner)\\s+)(${escaped(name)})${END}`);
      }
    }
    for (const user of users) add(user.length > 4 ? word(user) : `${START}(${escaped(user)})(?=@)`, "gu");
    return { said, names, dirs, roots, patterns, reaches,
      inner: path => inner.some(file => file === path || file.endsWith(`/${path}`) || `/${path}`.endsWith(`/${file}`)), closed: new Set() };
  }

  // The typed words of a question. A passage of an earlier answer or lines of
  // a file that hang on it are not the person's own.
  function asked(turn) {
    const { typed, items, quote, lines } = App.quote?.split(turn.question) || { typed: turn.question };
    const own = [typed, ...(items || []).map(item => item.comment), ...(lines || []).map(note => note.text)].map(part => String(part || "").trim()).filter(Boolean);
    return { own: own.join("\n\n"), quote: String(items?.[0]?.text || quote || "").trim() };
  }

  function draft(turn, { devices = [], folder = "" } = {}) {
    const { own: typed, quote } = asked(turn), own = strip(typed), known = knowing(turn, plain(own), { devices, folder });
    const sources = [];
    let signsIn = own !== typed || strip(turn.consensus) !== String(turn.consensus || "");
    for (const source of Array.isArray(turn.sources) ? turn.sources : []) {
      const url = publicLink(source?.url), id = String(source?.id || "").toUpperCase().slice(0, 10);
      signsIn ||= App.linkCredentials.address(String(source?.url || "")) !== String(source?.url || "");
      if (url && sources.length < MAX_SOURCES) sources.push({ id, title: plain(cleaned(strip(source.title), known)).slice(0, 300), url });
      else if (id) known.closed.add(id);
    }
    const reply = App.answerModel(turn.agent_settings, turn.consensus);
    const text = answer(reply.text, known).slice(0, MAX_ANSWER);
    const pictures = Boolean(turn.made_images || String(turn.consensus).match(PICTURE));
    const pictureOnly = !plain(text) && pictures;
    const shown = pictureOnly ? t("Shared pictures") : text;
    const asking = (own || answer(quote, known)).slice(0, MAX_QUESTION).trim(), question = plain(asking);
    if (!plain(shown) || !question) return null;
    const plan = App.connect.planOf(turn.agent_settings?.model_id) || null;
    return { shown, asking, signsIn, pictures, pictureOnly, checked: Boolean(turn.agent_review),
      body: { question, answer: plain(shown), sources, plan,
        label: String(reply.label).slice(0, 120), answered_at: String(turn.completed_at || "").slice(0, 40),
        pictures: Math.min(Number(turn.made_images) || 0, 99) } };
  }

  // --- The dialog -----------------------------------------------------------------------
  function el(tag, className, words = "") {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (words) node.textContent = words;
    return node;
  }

  // The places where something was taken out, so nobody has to look for them.
  function mark(root) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT), nodes = [];
    while (walker.nextNode()) if (walker.currentNode.data.includes(MARK)) nodes.push(walker.currentNode);
    for (const node of nodes) {
      const parts = node.data.split(new RegExp(`(${GAP})`));
      node.replaceWith(...parts.filter(Boolean).map(part => (part === GAP ? el("mark", "plan-share-gap", "…") : document.createTextNode(plain(part)))));
    }
    return nodes.length > 0;
  }

  function preview({ body, shown, asking, signsIn, checked }, moved) {
    const view = document.createDocumentFragment();
    const page = el("div", "plan-share-page");
    page.tabIndex = 0;
    page.setAttribute("role", "region");
    page.setAttribute("aria-label", t("What the page shows"));
    const question = el("p", "plan-share-question", asking), text = el("div", "plan-share-answer");
    question.dataset.i18nSkip = "";
    window.injectMarkdown(text, shown, body.sources);
    for (const link of text.querySelectorAll("a[href]")) link.setAttribute("href", link.getAttribute("href").replace(/%EE%80%80|\uE000/gi, ""));
    const gaps = mark(text), asked = mark(question);
    page.append(question, text);
    if (body.sources.length) {
      const list = el("ol", "plan-share-sources");
      list.dataset.i18nSkip = "";
      for (const source of body.sources) {
        const link = el("a", "", source.title || source.url), item = el("li");
        Object.assign(link, { href: source.url, target: "_blank", rel: "noopener noreferrer nofollow" });
        item.append(link);
        list.append(item);
      }
      page.append(el("p", "plan-share-sources-title", t("Sources")), list);
    }
    const notes = [(gaps || asked) && t("“…” stands where the answer named a path, a folder or your computer."),
      signsIn && t("Passwords and access keys in links are left out."),
      checked && t("What the checking AIs noted stays in the chat.")].filter(Boolean);
    view.append(el("p", "", t(moved ? "The question and this answer become a public page. Anyone with the link can read it until you stop sharing it."
      : "The question and this answer go to consens.io and become a public page. Anyone with the link can read it until you stop sharing it.")),
      page, ...(notes.length ? [el("p", "plan-share-notes", notes.join(" "))] : []));
    return view;
  }

  // What this page knows of the computer besides the turn.
  function here(turn) {
    const connect = App.connect;
    return { devices: (connect?.devices?.() || []).map(device => device.name),
      folder: turn.agent_settings?.project?.name || connect?.project?.(turn.plan_chat)?.name || "" };
  }

  function open(turn, { trigger, chatId, answerBody } = {}) {
    const made = turn && draft(turn, here(turn));
    if (!made) return App.toast?.({ message: t("This answer isn’t finished yet. Share it once it is.") });
    const path = turn.plan_chat ? "/agent/connect/share-result"
      : `/agent/chats/${encodeURIComponent(chatId)}/turns/${encodeURIComponent(turn.id || turn.turn_id)}/share-result`;
    const prepare = async epoch => (await App.sharedModal.request("POST", path, made.body, epoch)).result_id;
    prepare.forget = () => true;
    return App.sharedModal.open("confirm", { trigger, prepare, title: made.body.question, preview: () => preview(made, !turn.plan_chat),
      pictures: { answerBody, expected: made.pictures ? Math.max(1, made.body.pictures) : 0, required: made.pictureOnly } });
  }

  App.planShare = Object.freeze({ draft, names: turn => names(turn, here(turn)), open });
})();
