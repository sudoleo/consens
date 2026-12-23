// Shapes an answer draws from what a model already writes as plain Markdown.
// The rules read the structure alone: no syntax a model would have to learn,
// no word of any language. One file for /app (markdown-stream.js asks it for
// every rendered answer) and for the public pages, which load it on their
// own and draw their server-rendered answers with the same rules.
//
//   figures   a table of one row: its values large over their headings
//   timeline  a table whose first column holds only dates: dates on a rail
//   facing    a table of two text columns whose rows are no pairs: two sides
//   bars      a label and one column of comparable amounts: a bar beside each
//   pick      bars with exactly one row whose label is bold: that row in green
//   steps     a numbered list whose items open with a bold title: a rail
// Two rules draw nothing: a block in Arabic or Hebrew stands from the right
// (directions), and bold in every row of a column stands in
// the column's own weight (evenWeight).
(function () {
  "use strict";

  const textOf = node => (node?.textContent || "").replace(/\s+/g, " ").trim();
  const bodyRows = table => Array.from(table.tBodies || []).flatMap(body => Array.from(body.rows || []));
  const headCells = table => (table.tHead?.rows.length === 1 ? Array.from(table.tHead.rows[0].cells) : []);
  const docOf = node => node.ownerDocument || document;

  // The nodes that carry something: no blank text between tags.
  const meaningful = host => Array.from(host.childNodes).filter(node => node.nodeType !== 3 || node.nodeValue.trim());
  const isBold = node => node?.nodeType === 1 && (node.tagName === "STRONG" || node.tagName === "B");
  // A cell written in bold throughout, "**Air heat pump**".
  const wholeBold = cell => {
    const nodes = meaningful(cell);
    return nodes.length === 1 && isBold(nodes[0]) && textOf(nodes[0]).length > 0;
  };

  // "12.000 €", "€1,200.50", "4,6 t", "35 %": the amount and its unit. Both
  // thousands conventions occur; a lone separator before exactly three
  // digits is read as thousands after one to three digits that do not start
  // with 0 ("0.125" and "1234.567" are decimals).
  const AMOUNT = /^([€$£¥]\s?)?(\d[\d.,\s]*)(\s?[^\d\s.,()+-][^\d()]{0,9})?$/;

  function parseAmount(text) {
    const match = String(text || "").replace(/[  ]/g, " ").trim().match(AMOUNT);
    if (!match) return null;
    let digits = match[2].replace(/\s/g, "");
    if (/[.,]$/.test(digits)) return null;
    const dot = digits.lastIndexOf("."), comma = digits.lastIndexOf(",");
    // Several separators are thousands only in groups of three: "12.03.2025"
    // and "19.1.0" are a date and a version, no amounts.
    const thousands = parts => /^\d{1,3}$/.test(parts[0]) && parts.slice(1).every(part => /^\d{3}$/.test(part));
    if (dot !== -1 && comma !== -1) {
      const decimal = dot > comma ? "." : ",";
      const sides = digits.split(decimal);
      const groups = sides[0].split(decimal === "." ? "," : ".");
      if (sides.length !== 2 || !thousands(groups)) return null;
      digits = `${groups.join("")}.${sides[1]}`;
    } else if (dot !== -1 || comma !== -1) {
      const mark = dot !== -1 ? "." : ",";
      const parts = digits.split(mark);
      if (parts.length > 2 && !thousands(parts)) return null;
      const grouped = parts.length > 2 || (parts[1].length === 3 && /^[1-9]\d{0,2}$/.test(parts[0]));
      digits = grouped ? parts.join("") : parts.join(".");
    }
    const value = Number(digits);
    // "$1.2B": the currency and the size behind it are one unit together.
    const unit = [match[1], match[3]].map(part => (part || "").trim()).filter(Boolean).join(" ");
    return Number.isFinite(value) ? { value, unit } : null;
  }

  // --- Figures --------------------------------------------------------------
  // A table of one row has nothing to compare: its two to four short values
  // are the figures of the answer, each over its heading.
  function figures(table) {
    const head = headCells(table);
    const rows = bodyRows(table);
    const cells = rows.length === 1 ? Array.from(rows[0].cells) : [];
    if (head.length < 2 || head.length > 4 || cells.length !== head.length) return false;
    const short = cell => textOf(cell).length <= 18 && !cell.querySelector("br, img, a, code");
    if (!cells.every(cell => short(cell) && /\d/.test(cell.textContent))) return false;
    if (!head.every(cell => textOf(cell))) return false;

    const doc = docOf(table);
    const list = doc.createElement("dl");
    list.className = "md-figures";
    // Long values take a smaller size, so four of them still share a line.
    const longest = Math.max(...cells.map(cell => textOf(cell).length));
    if (longest > 10) list.classList.add("is-long");
    head.forEach((label, index) => {
      const group = doc.createElement("div");
      const term = doc.createElement("dt");
      const value = doc.createElement("dd");
      term.append(...label.childNodes);
      value.append(...cells[index].childNodes);
      group.append(term, value);
      list.append(group);
    });
    table.replaceWith(list);
    return true;
  }

  // --- Timeline -------------------------------------------------------------
  // A point in time, read from its digits: a year (1000 to 2199, also with a
  // short ending such as "1990s"), a full date in any of the common orders,
  // a day and month with their dots ("12.3."), a month and year ("3/2024")
  // or a time of day ("09:30"). Words around it ("since", a month's name in
  // any language) are allowed but never needed: no list of month names.
  const WHEN = /^(?:\d{4}\p{L}{0,3}|\d{1,2}\.\d{1,2}\.(?:\d{2}|\d{4})?|\d{4}-\d{1,2}(?:-\d{1,2})?|\d{1,2}\/\d{1,2}\/\d{2,4}|\d{1,2}\/\d{4}|\d{1,2}:\d{2}|\d{1,2}\.\s?\p{L}{2,12}\.?)$/u;
  const WORD = /^[\p{L}][\p{L}.']{0,11}$/u;

  function when(cell) {
    const text = textOf(cell);
    if (!text || text.length > 22 || cell.querySelector("img, a, code, br")) return null;
    // "12. März" is one point, "2020-2023" two years. No lookbehind: older
    // Safari cannot parse one, and this file shares its bundle with others.
    const tokens = text.replace(/(\d{1,2}\.)\s+(?=\p{L})/gu, "$1").replace(/(\d)-(\d{4})/g, "$1 $2")
      .split(/[\s,–—]+/u).filter(Boolean);
    if (tokens.length > 4) return null;
    let year = null, point = false, small = false;
    for (const token of tokens) {
      if (WHEN.test(token)) {
        point = true;
        const digits = token.match(/^\d{4}(?=\p{L}{0,3}$)/u);
        if (digits) {
          year = Number(digits[0]);
          if (year < 1000 || year > 2199) return null;
        }
      } else if (/^\d{1,2}\.?$/.test(token)) {
        small = true;
      } else if (!WORD.test(token) && !/^[-–]$/.test(token) && !/^Q[1-4]$/.test(token)) {
        return null;
      }
    }
    // A day on its own ("March 12, 2024") needs the year beside it.
    if (!point || (small && year === null)) return null;
    return { text, year, last: tokens[tokens.length - 1] };
  }

  // Two columns, three rows or more, the first only points in time and the
  // second words, not amounts: that is a sequence of events. A year that
  // carries the same word in every row ("1500 m", "2000 m") is a quantity
  // with its unit, and round hundreds alone ("1000", "1500", "2000") are
  // more often amounts than years: both stay a table.
  function timeline(table) {
    const head = headCells(table);
    const rows = bodyRows(table);
    if (head.length !== 2 || rows.length < 3 || rows.some(row => row.cells.length !== 2)) return false;
    const points = rows.map(row => when(row.cells[0]));
    if (points.some(point => !point)) return false;
    if (rows.some(row => !textOf(row.cells[1]) || parseAmount(textOf(row.cells[1])))) return false;
    const lasts = new Set(points.map(point => point.last));
    if (lasts.size === 1 && !WHEN.test(points[0].last) && points.every(point => point.year !== null)) return false;
    const years = points.map(point => point.year);
    if (years.every(year => year !== null && year % 100 === 0)) return false;
    if (points.every(point => /^\d{4}$/.test(point.text)) && years.every(year => year % 50 === 0)) return false;
    table.classList.add("md-timeline");
    // "Juli bis Dezember 2022" on one line took half a phone's width.
    if (Math.max(...points.map(point => point.text.length)) > 12) table.classList.add("has-long-dates");
    return true;
  }

  // --- Facing ---------------------------------------------------------------
  // A table of two text columns is one of two things. Its rows are pairs (a
  // label and what it means: "Noise" | "About 45 dB at five metres"), and
  // then it reads across and stays a table. Or each column is a list of its
  // own (for | against, buy | rent, option A | option B), and then a row
  // only puts unrelated points side by side: such a table is drawn as two
  // sides. The rule, from the structure alone:
  //  - a first column written in bold throughout, or asking only questions,
  //    is a column of labels: pairs;
  //  - the shorter column's typical cell (the median) must be at least half
  //    as long as the other's: labels are much shorter than their meaning;
  //  - and at least 16 characters, a statement rather than a word; 12 where a
  //    cell is empty, because an empty cell only happens when the two sides
  //    have a different number of points, which pairs never have.
  // Any amount in a cell makes it a table of figures, and anything beyond
  // words in a cell (a list, code, a picture) keeps the table. In doubt the
  // table stays.
  const median = values => {
    const sorted = values.slice().sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  };

  function isFacing(table) {
    const head = headCells(table);
    const rows = bodyRows(table);
    if (head.length !== 2 || rows.length < 2 || rows.some(row => row.cells.length !== 2)) return false;
    if (!head.every(cell => textOf(cell)) || rows.every(row => when(row.cells[0]))) return false;
    const columns = [0, 1].map(index => rows.map(row => row.cells[index]));
    if (columns.flat().some(cell => cell.querySelector("ul, ol, pre, table, img, .md-figures")
        || (textOf(cell) && parseAmount(textOf(cell))))) return false;
    const filled = columns.map(column => column.filter(cell => textOf(cell)));
    if (filled.some(column => !column.length)) return false;
    if (filled[0].every(wholeBold) || filled[0].every(cell => /[?？؟]$/u.test(textOf(cell)))) return false;
    const gaps = filled[0].length + filled[1].length < rows.length * 2;
    const [left, right] = filled.map(column => median(column.map(cell => textOf(cell).length)));
    const shorter = Math.min(left, right);
    return shorter >= (gaps ? 12 : 16) && shorter >= Math.max(left, right) * 0.5;
  }

  let facingCount = 0;
  function facing(table) {
    if (!isFacing(table)) return false;
    const doc = docOf(table);
    const rows = bodyRows(table);
    const box = doc.createElement("div");
    box.className = "md-facing";
    facingCount += 1;
    headCells(table).forEach((cell, index) => {
      const side = doc.createElement("div");
      side.className = "md-facing-side";
      const title = doc.createElement("p");
      title.className = "md-facing-head";
      title.id = `md-facing-${facingCount}-${index}`;
      title.append(...cell.childNodes);
      // Each side is a list named by its heading: a reader hears "for, list,
      // three items", as the table said with its column header.
      const list = doc.createElement("ul");
      list.setAttribute("aria-labelledby", title.id);
      rows.forEach(row => {
        const source = row.cells[index];
        if (!textOf(source) && !source.querySelector(".katex, math")) return;
        const item = doc.createElement("li");
        item.append(...source.childNodes);
        list.append(item);
      });
      side.append(title, list);
      box.append(side);
    });
    table.replaceWith(box);
    return true;
  }

  // --- Two sections side by side ---------------------------------------------
  // Models write for and against far more often as two sections, each a
  // heading and one bullet list, than as a table. Two such sections in a
  // row, their headings of the same level, the second ending where the next
  // heading of its level or above (or a rule, or the answer) begins, stand
  // side by side like the two sides of a table. A third such section next to
  // them makes a series rather than a pair, and long points would stand as
  // narrow walls of text: both keep the sections as they are. The headings
  // stay headings, for the outline a screen reader and a search engine read.
  const level = node => (/^H[1-6]$/.test(node?.tagName || "") ? Number(node.tagName[1]) : 0);
  const shortList = node => node?.tagName === "UL" && !node.classList.contains("md-task-list")
    && node.children.length >= 2 && node.children.length <= 8
    && Array.from(node.children).every(item => item.tagName === "LI" && textOf(item).length <= 360
      && !item.querySelector("ul, ol, pre, table, img, .md-diagram"));
  const isSection = (nodes, at) => level(nodes[at]) > 0 && textOf(nodes[at]).length <= 100 && shortList(nodes[at + 1]);

  function facingSections(root) {
    const nodes = Array.from(root?.children || []);
    let drawn = 0;
    for (let at = 0; at + 3 < nodes.length; at += 1) {
      const head = level(nodes[at]);
      if (!isSection(nodes, at) || !isSection(nodes, at + 2) || level(nodes[at + 2]) !== head) continue;
      const after = nodes[at + 4];
      if (after && !(level(after) && level(after) <= head) && after.tagName !== "HR") continue;
      if (at >= 2 && level(nodes[at - 2]) === head && isSection(nodes, at - 2)) continue;
      if (after && level(after) === head && isSection(nodes, at + 4)) continue;
      const doc = docOf(root);
      const box = doc.createElement("div");
      box.className = "md-facing";
      root.insertBefore(box, nodes[at]);
      [at, at + 2].forEach(index => {
        const side = doc.createElement("div");
        side.className = "md-facing-side";
        nodes[index].classList.add("md-facing-head");
        side.append(nodes[index], nodes[index + 1]);
        box.append(side);
      });
      drawn += 1;
      at += 3;
    }
    return drawn;
  }

  // --- Bars -----------------------------------------------------------------
  // A column of amounts that can be compared: one unit, nothing negative,
  // three rows or more. Years and running numbers are not amounts. Such a
  // column is set as numbers in any table; bars are drawn only where the
  // table is a label and that one column, each bar beside its amount. A
  // wider table does not say which way its numbers compare, down a column
  // or along a row (four benchmarks of one model beside other models'), so
  // a bar there measured the wrong thing as often as the right one, and
  // under a number in a narrow column it read as an underline.
  // A last row that sums the others would dwarf them, so it gets no bar.
  // Exactly one row whose label is bold throughout is the one the answer
  // points to: its bar takes the house green. Several bold rows or none say
  // nothing, and all stays grey.
  function bars(table) {
    const rows = bodyRows(table);
    const columnCount = Math.max(0, ...rows.map(row => row.cells.length));
    const doc = docOf(table);
    let barred = [];
    for (let column = 1; column < columnCount; column += 1) {
      let cells = rows.map(row => row.cells[column]);
      if (cells.length < 3 || cells.some(cell => !cell || cell.querySelector(".md-bar"))) continue;
      const amounts = cells.map(cell => parseAmount(cell.textContent));
      if (amounts.some(amount => !amount) || new Set(amounts.map(amount => amount.unit)).size > 1) continue;
      let values = amounts.map(amount => amount.value);
      const others = values.slice(0, -1).reduce((sum, value) => sum + value, 0);
      if (values.length >= 3 && others > 0 && Math.abs(values[values.length - 1] - others) <= others * 0.005) {
        cells = cells.slice(0, -1);
        values = values.slice(0, -1);
      }
      const plain = !amounts[0].unit && values.every(Number.isInteger);
      if (plain && values.every(value => value >= 1900 && value <= 2100)) continue;
      if (plain && values.every((value, index) => value === index + 1)) continue;
      const max = Math.max(...values);
      if (!(max > 0) || new Set(values).size < 2) continue;

      Array.from(table.rows).forEach(row => row.cells[column]?.classList.add("is-numeric"));
      if (columnCount !== 2) continue;
      cells.forEach((cell, index) => {
        const bar = doc.createElement("span");
        bar.className = "md-bar";
        bar.setAttribute("aria-hidden", "true");
        const fill = bar.appendChild(doc.createElement("i"));
        fill.style.width = `${Math.max(1, Math.round(values[index] / max * 1000) / 10)}%`;
        cell.classList.add("md-bar-cell");
        cell.append(bar);
      });
      barred = cells.map(cell => cell.parentElement);
    }
    if (!barred.length) return "";
    table.classList.add("md-bar-rows");
    const longest = Math.max(...Array.from(table.rows).map(row => textOf(row.cells[1]).length));
    table.style.setProperty("--md-bar-amount", `${longest}ch`);
    // Beside an amount this long a phone has room for a stub only.
    if (longest > 8) table.classList.add("has-long-amounts");
    const bold = rows.filter(row => row.cells[0] && wholeBold(row.cells[0]));
    if (bold.length === 1 && barred.includes(bold[0])) {
      bold[0].classList.add("md-pick");
      return "pick";
    }
    return "bars";
  }

  // --- Even weight ----------------------------------------------------------
  // Bold that every row of a column carries points to nothing: row labels
  // that each open in bold, values that are each bold throughout. Such cells
  // stand in their column's own weight (answer-shapes.css). The words stay
  // as the model wrote them, for copying and for the marks of a review. Bold
  // in some rows only (the best value, the row the answer points to) says
  // something and stays; so does a bold opening inside the cells of a text
  // column, which names what each cell goes on to say.
  function evenWeight(table) {
    const rows = bodyRows(table);
    const columnCount = Math.max(0, ...rows.map(row => row.cells.length));
    for (let column = 0; column < columnCount; column += 1) {
      const cells = rows.map(row => row.cells[column]).filter(cell => cell && textOf(cell));
      const bold = column === 0 ? cell => isBold(meaningful(cell)[0]) : wholeBold;
      if (cells.length >= 2 && cells.every(bold)) cells.forEach(cell => cell.classList.add("md-all-bold"));
    }
  }

  // --- Steps ----------------------------------------------------------------
  // A numbered list whose every item opens with its title in bold is a way
  // to go: the numbers stand on a rail, each title on a line of its own,
  // where the point, colon or dash that closed it in running text has no
  // work left. A bold opening whose sentence goes on ("**Sie hilft, KI zu
  // entwickeln**, etwa indem …") is no title: on a line of its own it cut
  // the sentence in two, its comma at the head of the next line. One such
  // item keeps the bold of every item in its line (md-steps-inline), so the
  // items of a list read alike.
  // While an answer streams, its last item may still be only its title (or
  // nothing yet): `growing` lets it count, so a list of steps stands on its
  // rail from its first words instead of jumping there once text follows.
  function titleOf(item) {
    const host = item.firstElementChild?.tagName === "P" ? item.firstElementChild : item;
    const first = meaningful(host)[0];
    return isBold(first) ? { host, first } : null;
  }

  // A title closes with a stop of its own ("**Ask.**", "**Why?**"), with a
  // point, colon or dash after it, a line break (also one in the source,
  // which marked keeps as "\n"), the end of its paragraph, or a new
  // sentence. A comma or a word in lower case goes on with it.
  const AFTER_TITLE = /^(?:[ \t]*\n|\s*(?:[.:](?!\.)|[\u2013\u2014]|-\s|\p{Lu}))/u;
  function closesTitle(title) {
    if (/[.:!?\u2026]$/.test(textOf(title.first))) return true;
    let next = title.first.nextSibling;
    while (next?.nodeType === 3 && !next.nodeValue.trim()) next = next.nextSibling;
    if (!next) return true;
    if (next.nodeType === 1) return /^(BR|P|UL|OL|DIV|PRE|TABLE|BLOCKQUOTE)$/.test(next.tagName);
    return AFTER_TITLE.test(next.nodeValue);
  }

  function steps(root, { growing = false } = {}) {
    let count = 0;
    root.querySelectorAll?.("ol").forEach(list => {
      if (list.classList.contains("md-task-list")) return;
      const items = Array.from(list.children).filter(child => child.tagName === "LI");
      // A title, not a sentence that happens to start bold or is bold
      // throughout: words follow it in its paragraph, or it is a paragraph
      // of its own and the item goes on below it (text, a list).
      const titled = item => {
        const title = titleOf(item);
        if (!title || textOf(title.first).length > 80) return false;
        if (textOf(title.host).length > textOf(title.first).length) return true;
        return title.host !== item && Boolean(title.host.nextElementSibling);
      };
      const last = items[items.length - 1];
      if (!last) return;
      // The last item may be a title alone ("3. **Done!**"): while it is
      // written it is one anyway, and the list would change its form with it.
      const titleAlone = titleOf(last) && textOf(titleOf(last).first).length <= 80;
      const open = growing ? !textOf(last) || titleAlone : titleAlone && items.length > 2;
      const body = open ? items.slice(0, -1) : items;
      if (!body.every(titled)) return;
      list.classList.add("md-steps");
      const start = Number(list.getAttribute("start"));
      if (start > 1) list.style.counterReset = `md-step ${start - 1}`;
      count += 1;
      if (!body.every(item => closesTitle(titleOf(item)))) {
        list.classList.add("md-steps-inline");
        return;
      }
      items.forEach(item => {
        const title = titleOf(item);
        dropTitleStop(title);
        dropTitleBreak(title);
      });
    });
    return count;
  }

  // "**Ask.** Three offers", "**Ask**: three offers" and "**Ask** – three
  // offers" all stand as "Ask". An ellipsis is part of the title and stays.
  function dropTitleStop(title) {
    if (!title) return;
    const walker = docOf(title.first).createTreeWalker(title.first, 4);
    let lastText = null;
    while (walker.nextNode()) if (walker.currentNode.nodeValue.trim()) lastText = walker.currentNode;
    if (lastText && /[^.][.:]\s*$/.test(lastText.nodeValue)) {
      lastText.nodeValue = lastText.nodeValue.replace(/[.:](\s*)$/, "$1");
      return;
    }
    const after = title.first.nextSibling;
    if (after?.nodeType !== 3) return;
    if (/^[.:](?!\.)/.test(after.nodeValue)) after.nodeValue = after.nodeValue.slice(1);
    else after.nodeValue = after.nodeValue.replace(/^\s*(?:[\u2013\u2014]\s*|-\s+)/, " ");
  }

  // The title already stands on a line of its own; a line break the model
  // wrote after it (two blanks after "**Title**", then the text) left an empty line.
  function dropTitleBreak(title) {
    if (!title) return;
    let next = title.first.nextSibling;
    while (next?.nodeType === 3 && !next.nodeValue.trim()) next = next.nextSibling;
    if (next?.nodeType === 1 && next.tagName === "BR") next.remove();
  }

  // --- Entry points ---------------------------------------------------------
  // A table that becomes something else: figures or two sides. Returns the
  // shape's name, or "" when it stays a table.
  function replaceTable(table) {
    if (figures(table)) return "figures";
    if (facing(table)) return "facing";
    return "";
  }

  // A table that stays one, with a form of its own: dates on a rail or bars.
  function decorateTable(table) {
    evenWeight(table);
    if (timeline(table)) return "timeline";
    return bars(table);
  }

  // A cell this short fits the narrowest column a table gives running text
  // (7rem, components-consensus.css). It stays on one line and needs no such
  // floor: with the floor on every cell, "Rang" and "93" each took the room of
  // a sentence, and six columns filled the answer before a word was set.
  const SHORT_TABLE_CELL = 12;
  const RTL_LETTER = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff]/;

  function markShortCells(table) {
    Array.from(table.rows || []).forEach(row => Array.from(row.cells).forEach(cell => {
      const length = Array.from(cell.textContent.replace(/\s+/g, " ").trim()).length;
      cell.classList.toggle("is-short", length <= SHORT_TABLE_CELL);
    }));
  }

  // Arabic, Hebrew and their kin run from the right: a block whose first letter
  // does stands there, with its full stop, its bullets and its columns. Set
  // only where it is needed, by the first letter alone, so a line that is
  // still arriving never turns round.
  const RTL_FIRST = /^[^\p{L}]*[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}]/u;
  function directions(root) {
    if (!RTL_LETTER.test(root?.textContent || "")) return;
    root.querySelectorAll("p, h1, h2, h3, h4, h5, h6, ul, ol, li, blockquote, table, th, td, summary").forEach(block => {
      if (block.closest("pre")) return;
      const own = RTL_FIRST.test(block.textContent);
      // Inside a block from the right, one from the left says so.
      if (own) block.setAttribute("dir", "rtl");
      else if (block.parentElement?.closest("[dir]") && /\p{L}/u.test(block.textContent)) block.setAttribute("dir", "ltr");
    });
  }

  // Everything in `root` at once (public pages: the server rendered the
  // answer, the page draws it). Returns the names of the shapes drawn.
  function draw(root) {
    const drawn = new Set();
    Array.from(root?.querySelectorAll?.("table") || []).forEach(table => {
      if (table.closest(".md-facing, .md-figures") || table.classList.contains("md-shaped")) return;
      const replaced = replaceTable(table);
      if (replaced) return void drawn.add(replaced);
      table.classList.add("md-shaped");
      markShortCells(table);
      const decorated = decorateTable(table);
      if (decorated) drawn.add(decorated);
    });
    if (steps(root)) drawn.add("steps");
    directions(root);
    if (facingSections(root)) drawn.add("facing");
    return [...drawn];
  }

  // The shapes standing in `root`, by their names (counting, agent-chat.js).
  function present(root) {
    const found = [];
    const has = selector => Boolean(root?.querySelector?.(selector));
    if (has(".md-figures")) found.push("figures");
    if (has(".md-facing")) found.push("facing");
    if (has("table.md-timeline")) found.push("timeline");
    if (has(".md-bar")) found.push("bars");
    if (has("tr.md-pick")) found.push("pick");
    if (has("ol.md-steps")) found.push("steps");
    return found;
  }

  window.AnswerShapes = { parseAmount, replaceTable, decorateTable, steps, facingSections, markShortCells, directions, draw, present, isFacing };

  // A public page names the answers it draws on its script tag
  // (partials/answer_blocks.html); in /app the renderer asks instead.
  const answers = document.currentScript?.dataset?.drawAnswers;
  if (answers) document.querySelectorAll(answers).forEach(draw);
})();
