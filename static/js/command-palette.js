// =====================================================================
// command-palette.js
// App.commandPalette: Cmd+K (Ctrl+K). One field over everything: the
// commands (commands.js), the projects, the chat models, the saved prompts and
// the chats, by their name at once and by their words when the server answers
// (chat-search.js), and the files of the project the open chat works in
// (named-files.js). Empty, it shows the newest chats and the commands.
//
// Everything but the words of the chats is drawn from what the page already
// holds, in the same frame as the letter. What the server adds later goes
// under it, so the row under the finger stays where it is.
// =====================================================================
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const t = (text, params) => App.t ? App.t(text, params) : text;
  const RECENT = 5, NAMED = 8, TEXT = 8, COMMANDS = 6, MODELS = 5, PROMPTS = 5, PROJECTS = 5;

  let dialog = null, input = null, box = null, status = null;
  let rows = [];
  let chosen = "";
  let texts = null;

  const fold = value => String(value || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ").trim();

  // How well a text answers the words typed: every word must be in it. Lower
  // is better; -1 is no match.
  function rank(text, words) {
    const value = fold(text);
    let worst = 0;
    for (const word of words) {
      const at = value.indexOf(word);
      if (at < 0) return -1;
      worst = Math.max(worst, at === 0 ? 0 : /[^\p{L}\p{N}]/u.test(value[at - 1]) ? 1 : 2);
    }
    return worst;
  }
  // The best rows for the words; ties keep their order (a list's own order
  // means something: the newest chat first).
  function best(items, words, limit) {
    if (!words.length) return items.slice(0, limit);
    return items.map(item => ({ item, score: rank(item.title, words) }))
      .map(entry => entry.score < 0 && entry.item.words && rank(`${entry.item.title} ${entry.item.words}`, words) >= 0
        ? { ...entry, score: 3 } : entry)
      .filter(entry => entry.score >= 0)
      .sort((a, b) => a.score - b.score).slice(0, limit).map(entry => entry.item);
  }

  // --- What there is -----------------------------------------------------

  function commandRows() {
    return App.commands.available().map(command => ({
      id: `command:${command.id}`, group: "Commands", title: t(command.title),
      words: `${command.title} ${command.words || ""}`, keys: App.commands.keysOf(command),
      run: () => App.commands.run(command.id)
    }));
  }
  function modelRows() {
    const select = document.getElementById("agentModelDropdown");
    if (!select || select.disabled || document.getElementById("agentModelControls")?.hidden) return [];
    return [...select.options].filter(option => option.value && !option.disabled).map(option => ({
      id: `model:${option.value}`, group: "Models", title: option.textContent.trim(), own: true,
      note: option.selected ? t("Selected") : "", words: "model modell",
      run() {
        select.value = option.value;
        select.dispatchEvent(new Event("change", { bubbles: true }));
        App.quote?.focusComposer?.();
      }
    }));
  }
  function promptRows() {
    return (App.savedPrompts?.list() || []).map(prompt => ({
      id: `prompt:${prompt.id}`, group: "Your prompts", title: prompt.name, own: true,
      words: prompt.text, run: () => App.savedPrompts.use(prompt)
    }));
  }
  // As their tile opens them (projects-page.js). A folder on a computer that is no project of its own counts too.
  function projectRows() {
    if (!App.watch?.openProject) return [];
    return (App.chatProjects?.all?.() || []).map(({ id, name }) => ({
      id: `project:${id}`, group: "Projects", title: name, own: true, words: "project projekt",
      run: () => App.watch.openProject(id, { focus: true })
    }));
  }
  // Newest first, over the chats at consens and those on the user's computers:
  // each comes in its own order, one after the other.
  function chatRows() {
    const time = meta => App.chatList?.toTime?.(meta.timestamp) || Date.parse(meta.timestamp) || 0;
    return (window.bookmarksData || []).filter(meta => meta?.id).sort((a, b) => time(b) - time(a)).map(meta => {
      const project = App.chatProjects?.nameOf?.(meta.project_id) || App.connectFolders?.of(meta.id)?.name || "";
      return {
        id: `chat:${meta.id}`, chat: meta.id, group: "Chats", own: true,
        title: String(meta.title || meta.query || "").replace(/\s+/g, " ").trim() || t("(untitled)"),
        note: project, words: `${meta.query || ""} ${project}`, run: () => window.openBookmark(meta.id)
      };
    });
  }
  function hitRows(chats, named) {
    const byChat = new Map(chats.map(row => [row.chat, row]));
    const shown = new Set(named.map(row => row.chat));
    return [...texts.hits().values()].filter(hit => !shown.has(hit.bookmark_id)).slice(0, TEXT).map(hit => ({
      ...(byChat.get(hit.bookmark_id) || { id: `chat:${hit.bookmark_id}`, title: hit.title || t("(untitled)"), own: true }),
      group: "In your chats", hit, run: () => App.chatSearch.openAt(hit.bookmark_id, hit)
    }));
  }

  function collect(value) {
    const words = fold(value).split(" ").filter(Boolean);
    const chats = chatRows();
    if (!words.length) return [...chats.slice(0, RECENT).map(row => ({ ...row, group: "Recent chats" })), ...commandRows()];
    const commands = best(commandRows(), words, COMMANDS);
    const named = best(chats, words, NAMED);
    const projects = best(projectRows(), words, PROJECTS);
    const others = [...best(modelRows(), words, MODELS), ...best(promptRows(), words, PROMPTS)];
    // What the words name best comes first: "settings" is a command, a trip is a chat.
    const first = commands.length && (!named.length || rank(commands[0].title, words) >= 0
      && rank(commands[0].title, words) <= Math.max(0, rank(named[0].title, words)));
    // A chat that is only found by its project stands behind the project itself.
    const homes = projects.length && named.length && rank(named[0].title, words) < 0 ? [...projects, ...named] : [...named, ...projects];
    const files = App.namedFiles?.rows(value.trim(), () => { if (dialog.open) draw({ keep: true }); }) || [];
    return [...(first ? [...commands, ...projects, ...others, ...named] : [...homes, ...others, ...commands]), ...files, ...hitRows(chats, named)];
  }

  // --- The list ----------------------------------------------------------

  function option(row, index) {
    const line = document.createElement("div");
    line.className = "palette-row";
    line.id = `paletteRow${index}`;
    line.setAttribute("role", "option");
    line.dataset.index = String(index);
    const name = document.createElement("span");
    name.className = "palette-name";
    name.textContent = row.title;
    // Names and words of the user's own, never the app's.
    if (row.own) name.setAttribute("translate", "no");
    line.append(name);
    if (row.hit) {
      const words = document.createElement("span");
      words.className = "palette-hit";
      words.setAttribute("translate", "no");
      const mark = document.createElement("mark");
      mark.textContent = row.hit.match || "";
      words.append(row.hit.before || "", mark, row.hit.after || "");
      line.append(words);
    }
    if (row.keys || row.note) {
      const note = document.createElement(row.keys ? "kbd" : "span");
      note.className = "palette-note";
      if (!row.keys) note.setAttribute("translate", "no");
      note.textContent = row.keys || row.note;
      line.append(note);
    }
    return line;
  }

  function choose(index, { scroll = true } = {}) {
    box.querySelector('[aria-selected="true"]')?.setAttribute("aria-selected", "false");
    const row = rows[index];
    chosen = row ? row.id : "";
    const line = row && document.getElementById(`paletteRow${index}`);
    if (!line) { input.removeAttribute("aria-activedescendant"); return; }
    line.setAttribute("aria-selected", "true");
    input.setAttribute("aria-activedescendant", line.id);
    if (scroll) line.scrollIntoView({ block: "nearest" });
    // The first row brings its group's name back with it.
    if (scroll && index === 0) box.scrollTop = 0;
  }

  // `keep`: rows came in under the ones there; the chosen one stays chosen.
  function draw({ keep = false } = {}) {
    rows = collect(input.value);
    const groups = [];
    rows.forEach((row, index) => {
      if (rows[index - 1]?.group !== row.group) {
        const group = document.createElement("div");
        group.setAttribute("role", "group");
        const name = document.createElement("div");
        name.className = "palette-group";
        name.id = `paletteGroup${groups.length}`;
        name.textContent = t(row.group);
        group.setAttribute("aria-labelledby", name.id);
        group.append(name);
        groups.push(group);
      }
      groups[groups.length - 1].append(option(row, index));
    });
    box.replaceChildren(...groups);
    const at = keep ? rows.findIndex(row => row.id === chosen) : 0;
    choose(Math.max(0, at), { scroll: !keep });
    const text = input.value.trim();
    status.textContent = rows.length || !text ? "" : texts.asking() ? t("Searching…")
      : texts.failed() ? t("Only the names of your chats could be searched. Try again.") : t("Nothing found");
    if (text && !status.textContent) status.textContent = texts.note();
  }

  function pick(index) {
    const row = rows[index];
    if (!row) return;
    // First the way back: what the row opens takes the focus from there.
    App.modalDialog.close(dialog);
    row.run();
  }

  function build() {
    dialog = document.createElement("dialog");
    dialog.id = "commandPalette";
    dialog.className = "modal";
    dialog.setAttribute("aria-label", "Search and commands");
    dialog.innerHTML = `<div class="modal-content palette-content">
      <input type="text" class="palette-input" role="combobox" aria-expanded="true" aria-controls="paletteList" aria-autocomplete="list"
        aria-label="Search and commands" placeholder="Search chats and commands" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="go">
      <div id="paletteList" class="palette-list" role="listbox" aria-label="Results"></div>
      <p class="palette-status" role="status"></p></div>`;
    input = dialog.querySelector("input");
    box = dialog.querySelector(".palette-list");
    status = dialog.querySelector(".palette-status");
    texts = App.chatSearch.finder(() => { if (dialog.open) draw({ keep: true }); });
    document.body.append(dialog);
    App.modalDialog.bind(dialog, { onClose: () => texts.reset() });

    input.addEventListener("input", () => {
      texts.look(input.value);
      draw();
      if (!input.value.trim()) return;
      window.loadAllBookmarkMetadata?.()?.then?.(() => { if (dialog.open) draw({ keep: true }); }, () => {});
    });
    input.addEventListener("keydown", event => {
      if (App.isComposingKey(event)) return;
      if (event.key.toLowerCase() === "k" && (App.commands.onApple ? event.metaKey : event.ctrlKey)) {
        event.preventDefault();
        App.modalDialog.close(dialog);
        return;
      }
      const at = rows.findIndex(row => row.id === chosen);
      const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
      if (step && rows.length) {
        event.preventDefault();
        choose((at + step + rows.length) % rows.length);
      } else if (event.key === "Enter") {
        event.preventDefault();
        pick(at);
      }
    });
    // The field keeps the focus: a phone's keyboard would leave with it.
    box.addEventListener("pointerdown", event => event.preventDefault());
    box.addEventListener("pointermove", event => {
      const line = event.target.closest(".palette-row");
      if (line && event.pointerType === "mouse" && line.getAttribute("aria-selected") !== "true") choose(Number(line.dataset.index), { scroll: false });
    });
    box.addEventListener("click", event => {
      const line = event.target.closest(".palette-row");
      if (line) pick(Number(line.dataset.index));
    });
  }

  function open() {
    if (!dialog?.isConnected) build();
    if (dialog.open) return;
    App.savedPrompts?.load();
    input.value = "";
    draw();
    App.modalDialog.open(dialog, { focus: input, opener: document.getElementById("questionInput") });
  }

  App.commandPalette = Object.freeze({ open });
})();
