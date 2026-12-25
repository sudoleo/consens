// Reads the lines of a file for their syntax tones, off the page's thread
// (code-highlight.js `file`). In: { language, texts: [[part, …], …] }, a part
// being whole lines. Out: the same lists with each part's markup, or null for
// a language highlight.js does not know.
import highlighter from "/static/vendor/highlightjs/11.12.0/es/highlight.min.js";

// Every part gets markup of its own: a comment or string that runs on over
// its end is closed there and opened again in the next.
export function split(markup, parts) {
  const out = [], open = [], marks = /<span[^>]*>|<\/span>|\n/g;
  let from = 0, index = 0, left = lines(parts[0]), before = "";
  for (let found = marks.exec(markup); found && index < parts.length - 1; found = marks.exec(markup)) {
    if (found[0] === "</span>") open.pop();
    else if (found[0] !== "\n") open.push(found[0]);
    else if (--left === 0) {
      out.push(before + markup.slice(from, marks.lastIndex - (parts[index].endsWith("\n") ? 0 : 1)) + "</span>".repeat(open.length));
      before = open.join("");
      from = marks.lastIndex;
      index += 1;
      left = lines(parts[index]);
    }
  }
  out.push(before + markup.slice(from));
  return out;
}
const lines = part => part.split("\n").length - (part.endsWith("\n") ? 1 : 0);

export function read({ language, texts }) {
  if (!highlighter.getLanguage(language)) return null;
  return texts.map(parts => {
    const text = parts.map((part, index) => (index === parts.length - 1 || part.endsWith("\n") ? part : `${part}\n`)).join("");
    return split(highlighter.highlight(text, { language, ignoreIllegals: true }).value, parts);
  });
}

if (typeof WorkerGlobalScope === "function" && self instanceof WorkerGlobalScope) self.onmessage = ({ data }) => self.postMessage(read(data));
