// App.connectExport: a chat on the user's own computer as a Markdown file.
// consens has no copy of it, so this page reads it page by page and writes the
// document the server writes for its own chats (app/services/chat_export.py):
// tests/js/connect-export.test.mjs holds one against the other.
//   file(id, title)   a Blob; rejects like a request ({status})
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const PICTURE = /!\[[^\]\n]*\]\(\s*picture:[A-Za-z0-9_-]{1,64}\s*\)/g;
  const CITATION = /\[(S\d+(?:,\s*S?\d+)*)\](?!\()/gi;
  // A fenced block or inline code: nothing in it is a source or a picture.
  const CODE = /(^ {0,3}(`{3,}|~{3,})[^]*?^ {0,3}\2[`~]*[ \t]*$|`+(?!`)[^\n]*?[^`\n]`+(?!`))/gm;

  const line = value => String(value ?? "").replace(/\s+/g, " ").trim();
  // Plain text as Markdown: a file or page name is no markup.
  const words = value => line(value).replace(/([\\`*_[\]<>])/g, "\\$1");
  // As the target of a link: a bracket or space would end it early.
  const address = value => line(value).replace(/ /g, "%20").replace(/\(/g, "%28").replace(/\)/g, "%29").replace(/</g, "%3C").replace(/>/g, "%3E");
  const note = (...parts) => { const said = parts.filter(Boolean).join(" · "); return said ? `*${said}*` : ""; };

  function time(value) {
    const at = new Date(value || NaN);
    if (Number.isNaN(at.getTime())) return "";
    const two = number => String(number).padStart(2, "0");
    return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}:${two(at.getMinutes())}`;
  }

  function prose(text, urls) {
    let kept = text.replace(PICTURE, "");
    if (kept !== text) kept = kept.replace(/\n{3,}/g, "\n\n");
    return kept.replace(CITATION, (whole, list) => {
      const ids = list.split(",").map(part => `S${part.replace(/\D/g, "")}`);
      return ids.every(id => urls.has(id)) ? ids.map(id => `[${id}](${urls.get(id)})`).join(" ") : whole;
    });
  }
  function answer(text, sources) {
    const urls = new Map(sources.filter(source => source.id).map(source => [String(source.id).toUpperCase(), address(source.url)]));
    const whole = String(text || "").replace(/\r\n/g, "\n");
    let written = "", end = 0;
    for (const code of whole.matchAll(CODE)) {
      written += prose(whole.slice(end, code.index), urls) + code[0];
      end = code.index + code[0].length;
    }
    return (written + prose(whole.slice(end), urls)).trim();
  }

  // A question about a passage carries it in the words the model reads
  // (composer-quote.js); here they are the reader's.
  function question(value) {
    const text = String(value || "").trim(), { quoteOnlyPrefix: only, typedMarker: typed, close } = App.quote.format;
    const alone = text.startsWith(only), at = alone ? 0 : text.indexOf(typed);
    if (at < 0) return text;
    const passage = text.slice(at + (alone ? only : typed).length);
    const quote = (passage.endsWith(close) ? passage.slice(0, -close.length) : passage).trim()
      .split("\n").map(row => `> ${row}`.trimEnd()).join("\n");
    return [text.slice(0, at).trim(),
      App.t(alone ? "Please comment on this passage from the previous answer:" : "Quoted from the previous answer:"), quote].filter(Boolean).join("\n\n");
  }

  // Several models asked at once and none chosen yet: each answer under its name.
  function answers(turn, sources) {
    const settings = turn.agent_settings || {};
    if (App.connectSeveral?.undecided(turn)) {
      return settings.several.map((one, index) => [`## ${line(App.answerModel(one).label)}`, note(time(turn.completed_at)), answer(App.connectSeveral.wordsOf(turn, index), sources)])
        .filter(([, , text]) => text).flat();
    }
    const made = Number(turn.made_images) || 0;
    const missing = made ? note(words(App.t(made === 1 ? "A picture made with AI belongs here. It is in the chat." : "Pictures made with AI belong here. They are in the chat."))) : "";
    const text = [missing, answer(turn.consensus, sources)].filter(Boolean).join("\n\n");
    return text ? [`## ${App.t("Answer")}`, note(line(App.answerModel(settings).label), time(turn.completed_at)), text] : [];
  }

  function write(title, turns) {
    const blocks = line(title) ? [`# ${words(title)}`] : [];
    for (const turn of turns) {
      const sources = (Array.isArray(turn.sources) ? turn.sources : []).filter(source => source?.url);
      const files = (Array.isArray(turn.attachments) ? turn.attachments : []).map(file => words(file?.name)).filter(Boolean);
      const additions = (Array.isArray(turn.agent_activity) ? turn.agent_activity : [])
        .filter(item => item?.from_user && typeof item.text === "string" && !App.reactions?.read(item.text)).map(item => item.text.trim());
      blocks.push(`## ${App.t("Question")}`, note(time(turn.created_at)), question(turn.question), ...additions, files.map(name => `- ${name}`).join("\n"),
        ...answers(turn, sources), sources.length ? `### ${App.t("Sources")}` : "",
        sources.map(source => `- ${source.id ? `${source.id}: ` : ""}[${words(source.title || source.url)}](${address(source.url)})`).join("\n"));
    }
    return `${blocks.filter(Boolean).join("\n\n")}\n`;
  }

  async function file(id, title) {
    const user = window.auth?.currentUser;
    const pages = [];
    let cursor = "";
    do {
      const headers = { Authorization: `Bearer ${await user.getIdToken(false)}` };
      const response = await App.connect.fetch(`/bookmarks/${encodeURIComponent(id)}/conversation?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`, { headers });
      if (!response.ok) throw Object.assign(new Error(`Request failed (${response.status})`), { status: response.status });
      const page = await response.json();
      pages.push(page.turns || []);
      cursor = page.has_more ? page.next_cursor || "" : "";
    } while (cursor);
    return new Blob([write(title, pages.flat())], { type: "text/markdown;charset=utf-8" });
  }

  App.connectExport = Object.freeze({ file, write });
})();
