// The page Usage (/app/usage, docs/connect.md "Nutzung"): what is left of the
// limits, and what the user's own plans used on their computers, by day,
// model and kind. The limits are those of the Limits window (App.limits,
// App.tokenBudget), the use comes from each computer in sums
// (connect/spent.mjs) and is added up in usage-sums.js.
//
// Money stands only beside the user's own plans, as an estimate in list
// prices. For the models of consens the page has requests and tokens, and of
// the daily allowance a share.
//
// A computer reads its records only while it is asked, so the page asks often
// while one still reads, rarely after that, and not at all in the background.
// Only a live answer can vouch for the current selection on a computer.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const sums = App.usageSums;
  const t = (text, vars) => App.t(text, vars);
  const SVG = "http://www.w3.org/2000/svg";
  const CHOICE = "consensio.usagePage.v1";
  const EVERY = { reading: 1200, paused: 10000, done: 60000, failed: 15000 };
  const SERVER_MS = 300000;
  const FEW = 8;
  const SAMPLES = 220;
  const KIND = { output: "Output", input: "New input", written: "Written to the cache", read: "Read from the cache" };

  const page = () => document.getElementById("usagePage");
  const body = () => document.getElementById("usagePageBody");
  const isOpen = () => Boolean(page() && !page().hidden);

  let choice = { range: 30, view: "tokens", table: "models", computer: "" };
  try {
    const kept = JSON.parse(localStorage.getItem(CHOICE) || "{}");
    if (sums.RANGES.includes(kept.range)) choice.range = kept.range;
    if (["tokens", "value"].includes(kept.view)) choice.view = kept.view;
  } catch (_) { /* no storage */ }
  function choose(change) {
    choice = { ...choice, ...change };
    try { localStorage.setItem(CHOICE, JSON.stringify({ range: choice.range, view: choice.view })); } catch (_) { /* no storage */ }
    draw();
  }

  // --- What is known ----------------------------------------------------------

  // Replacing the entry invalidates any pending answer, even after a return to the same account.
  const told = new Map();
  let server = { next: 0, prices: null, consens: null };
  let owner = "";
  let timer = 0;
  const store = App.deviceStore?.area("usage", { most: 12, days: 120 });
  const signedIn = () => window.auth?.currentUser || null;

  function forget() {
    clearTimeout(timer);
    choice.computer = "";
    told.clear();
    server = { next: 0, prices: null, consens: null };
    owner = signedIn()?.uid || "";
  }

  async function recall() {
    const uid = owner;
    store?.remove(key => key !== "prices");
    const prices = await store?.get("prices");
    if (uid === owner && prices && !server.prices) server.prices = prices.list;
    schedule();
  }

  async function askServer() {
    const now = Date.now();
    if (server.asking || now < server.next) return;
    const day = 24 * sums.HOUR;
    const midnight = (Math.floor(now / day) + 1) * day;
    const mine = server;
    server.asking = true;
    try {
      const data = await App.connect.request("GET", "/api/my/usage");
      if (mine !== server) return;
      server = { next: Math.min(now + SERVER_MS, midnight), prices: data.prices, consens: data.consens };
      store?.put("prices", { list: data.prices });
      schedule();
    } catch (_) {
      // The page has everything about the plans without it. The next look tries again.
      if (mine === server) server = { ...server, asking: false, next: Date.now() + EVERY.failed };
    }
  }

  let changes;
  try { changes = new BroadcastChannel("consensio.usageHistory"); } catch (_) { /* no channel */ }
  if (changes) changes.onmessage = ({ data }) => {
    if (!told.has(data) || told.get(data).changing) return;
    told.delete(data);
    draw();
    look();
  };

  // Permission can shrink before a running computer has received its new welcome.
  function history(answer) {
    const allowed = App.connect.allowed();
    const plans = sums.PLANS.filter(plan => answer.plans.includes(plan) || answer.suspended?.includes(plan));
    const active = plans.filter(plan => allowed.includes(plan) && answer.plans.includes(plan) && !answer.suspended?.includes(plan));
    const suspended = plans.filter(plan => !active.includes(plan));
    const rows = list => (list || []).filter(row => active.includes(sums.PLANS[row[1]]));
    const visible = active.length ? { ...answer, plans: active, hours: rows(answer.hours), days: rows(answer.days), sessions: rows(answer.sessions), skipped: rows(answer.skipped) } : null;
    return { plans, suspended, answer: visible };
  }

  async function askComputer(device, change = null) {
    const id = device.id;
    const previous = told.get(id);
    const mine = { asking: true, changing: Boolean(change), revision: previous?.revision, plans: previous?.plans, suspended: previous?.suspended, answer: change ? null : previous?.answer };
    told.set(id, mine);
    const current = () => told.get(id) === mine && signedIn()?.uid === owner;
    if (change) {
      mine.plans = sums.PLANS.filter(plan => plan === change.plan ? change.on : previous.plans.includes(plan));
      draw();
    }
    try {
      if (change?.on && !await App.connectAccess.ready(id)) {
        if (current()) told.set(id, { next: 0 });
        return;
      }
      if (!current()) return;
      const answer = await App.connect.ask(id, "POST", "/usage/history", {
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "", ...change,
      }, { sign: Boolean(change?.on) });
      if (change) {
        changes?.postMessage(id);
        if (!current() && !told.get(id)?.changing) told.delete(id);
      }
      if (!current()) return;
      if (!Array.isArray(answer.plans) || !answer.revision) throw new Error("history");
      const state = answer.reading ? "reading" : answer.paused ? "paused" : "done";
      Object.assign(mine, { revision: answer.revision, ...history(answer), next: Date.now() + EVERY[state] });
    } catch (error) {
      if (!current()) return;
      Object.assign(mine, { plans: previous?.plans, answer: null, failed: true, next: Date.now() + EVERY.failed });
      if (change) mine.error = App.connectAccess.unproven(id, error?.code) || t("Couldn’t confirm the change on {computer}. Check the selection and try again.", { computer: device.name });
    } finally {
      mine.asking = mine.changing = false;
      schedule();
      look();
    }
  }

  // Whose use the computers write down.
  const countedPlans = () => App.connect.allowed().filter(plan => sums.PLANS.includes(plan));
  const tells = device => device.online && device.spends && countedPlans().length > 0;
  function look() {
    clearTimeout(timer);
    // Authentication can precede /user_status. Connect rejects requests during
    // that gap, which would postpone the prices until the next polling cycle.
    if (!isOpen() || document.hidden || !owner || signedIn()?.uid !== owner || App.connect.user() !== owner) return;
    askServer();
    const devices = App.connect.devices().filter(tells);
    for (const id of told.keys()) if (!devices.some(device => device.id === id)) told.delete(id);
    for (const device of devices) {
      const mine = told.get(device.id);
      if (!mine?.asking && !(mine?.next > Date.now())) askComputer(device);
    }
    const next = Math.min(...devices.map(({ id }) => (told.get(id)?.asking ? Infinity : told.get(id)?.next || Infinity)));
    timer = setTimeout(look, Math.min(EVERY.done, Math.max(300, next - Date.now())));
  }

  // --- Words and numbers --------------------------------------------------------

  const format = App.format.figure;
  // "11.7B", "11,7 Mrd."; below a million the number itself.
  const tokens = value => (value < 1e6 && App.format.LOCALE.startsWith("de") ? App.format.number(Math.round(value)) : format(value, { notation: "compact", maximumSignificantDigits: 3 }));
  const money = value => (value > 0 && value < 0.01 ? t("under {sum}", { sum: money(0.01) })
    : format(value, { style: "currency", currency: "USD", currencyDisplay: "narrowSymbol", maximumFractionDigits: value >= 100 ? 0 : 2, minimumFractionDigits: value >= 100 ? 0 : 2 }));
  const percent = (part, all) => (!(all > 0) ? "" : part > 0 && part / all < 0.005 ? `<${format(0.01, { style: "percent" })}` : format(part / all, { style: "percent", maximumFractionDigits: 0 }));
  const amount = sum => (choice.view === "tokens" ? sum.tokens : sum.value);
  // Nothing of it has a price: no value, instead of zero.
  const shown = (sum, view = choice.view) => (view === "tokens" ? tokens(sum.tokens) : sum.unpriced >= sum.tokens && sum.tokens > 0 ? "–" : money(sum.value));
  const axis = value => (choice.view === "tokens" ? tokens(value) : format(value, { style: "currency", currency: "USD", currencyDisplay: "narrowSymbol", maximumFractionDigits: value < 10 && value % 1 ? 2 : 0 }));
  const counted = (value, one, many) => (value === 1 ? t(one) : t(many, { count: App.format.number(value) }));
  const sessions = value => counted(value, "1 session", "{count} sessions");
  const requests = value => counted(value, "1 request", "{count} requests");
  const nameOf = plan => (plan === "consens" ? plan : App.connect.PROVIDERS[plan].name);

  function when(point, index, all, { long = false } = {}) {
    if (choice.range === 1) return index === all - 1 ? t(long ? "This hour so far" : "Now") : long ? t("{from} to {to}", { from: App.format.time(point.at), to: App.format.time(point.at + sums.HOUR) }) : App.format.time(point.at);
    if (index === all - 1) return t(long ? "Today so far" : "Today");
    return !long && choice.range === 7 ? App.format.weekday(point.at, { style: "short" }) : App.format.date(point.at, { weekday: long });
  }

  // --- Elements -------------------------------------------------------------------

  function element(tag, className = "", text = "") {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }
  function drawn(tag, attributes = {}) {
    const node = document.createElementNS(SVG, tag);
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
    return node;
  }
  function say(node, words) {
    if (node.textContent !== words) node.textContent = words;
  }
  function mark(plan) {
    const holder = element("span", `limits-mark${plan === "consens" ? " is-consens" : ""}`);
    holder.setAttribute("aria-hidden", "true");
    if (plan !== "consens") holder.append(App.createModelMark(App.connect.PROVIDERS[plan].family));
    return holder;
  }

  // Rows that stay what they are while their numbers change, so a bar glides
  // and nothing the reader points at is replaced.
  function rowsIn(list, items, keyOf, make, write) {
    const known = list._rows ||= new Map();
    const wanted = new Set();
    items.forEach((item, index) => {
      const key = keyOf(item);
      wanted.add(key);
      const row = known.get(key) || known.set(key, make(item)).get(key);
      write(row, item);
      if (list.children[index] !== row.node) list.insertBefore(row.node, list.children[index] || null);
    });
    for (const [key, row] of known) if (!wanted.has(key)) { row.node.remove(); known.delete(key); }
  }

  // One of a few: words in a row, the chosen one on a soft ground that glides.
  function switcher(label, options, name) {
    const group = element("div", "usage-switch");
    group.setAttribute("role", "radiogroup");
    group.setAttribute("aria-label", label);
    const thumb = element("span", "usage-switch-thumb");
    thumb.setAttribute("aria-hidden", "true");
    group.append(thumb);
    const buttons = options.map(([value, words]) => {
      const button = element("button", "", words);
      button.type = "button";
      button.setAttribute("role", "radio");
      button.dataset.value = value;
      button.addEventListener("click", () => choose({ [name]: value }));
      group.append(button);
      return button;
    });
    group.addEventListener("keydown", event => {
      const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
      if (!step) return;
      event.preventDefault();
      const next = buttons[(buttons.indexOf(document.activeElement) + step + buttons.length) % buttons.length];
      next.click();
      next.focus();
    });
    let placed = "";
    const sync = () => {
      const chosen = buttons.find(button => button.dataset.value === String(choice[name]));
      for (const button of buttons) {
        button.setAttribute("aria-checked", String(button === chosen));
        button.tabIndex = button === chosen ? 0 : -1;
      }
      const place = `${chosen.offsetLeft} ${chosen.offsetWidth}`;
      if (place === placed) return;
      // Where it stands first is no movement.
      thumb.classList.toggle("is-set", Boolean(placed) && chosen.offsetWidth > 0);
      placed = chosen.offsetWidth ? place : "";
      Object.assign(thumb.style, { width: `${chosen.offsetWidth}px`, transform: `translateX(${chosen.offsetLeft}px)` });
    };
    return { node: group, sync };
  }

  // --- The limits -----------------------------------------------------------------

  // The quota and its complement appear on the same page. Round both
  // to the same precision, including small fractions of a weekly limit.
  const quotaPercent = share => format(share, { style: "percent", maximumFractionDigits: 2 });

  function gauge(row, plan) {
    const box = element("div", "usage-gauge limit");
    box.dataset.state = row.over ? "over" : row.state;
    box.append(element("span", "usage-gauge-name", t(row.name)));
    if (row.over || row.lapsed) {
      box.append(element("span", "usage-gauge-left", t(row.over ? "Full again" : "Usage unknown")));
      return box;
    }
    const left = plan === "gemini" ? quotaPercent(row.share) : row.left;
    const words = t("{share} left", { share: left });
    const value = element("span", "usage-gauge-left limit-left");
    const place = words.indexOf(left);
    value.append(words.slice(0, place), element("b", "", left), words.slice(place + left.length));
    const bar = element("div", "limit-bar");
    for (const [name, said] of Object.entries({ role: "meter", "aria-label": t(row.name), "aria-valuemin": 0, "aria-valuemax": 100, "aria-valuenow": Math.round(row.share * 100), "aria-valuetext": words })) bar.setAttribute(name, said);
    const fill = element("i");
    fill.style.setProperty("--p", `${(row.share * 100).toFixed(1)}%`);
    bar.append(fill);
    box.append(value, bar, element("span", "usage-gauge-sub", row.brief || row.full || ""));
    const pace = row.pace || (row.lasts ? t("Lasts until then") : "");
    if (pace) box.append(element("span", `usage-gauge-sub${row.pace ? " limit-pace" : ""}`, pace));
    return box;
  }

  function drawLimits(host, { sources, joins }) {
    const budget = App.tokenBudget?.view();
    const order = Object.keys(App.connect.PROVIDERS);
    const shownSources = [...sources].sort((a, b) => order.indexOf(a.plan) - order.indexOf(b.plan));
    if (budget) {
      const full = t("Full again at {time}", { time: budget.reset.clock });
      shownSources.push({ id: "consens", plan: "consens", name: "consens", about: "", old: budget.stale ? t("Not up to date") : "",
        rows: [{ id: "today", name: "Today", share: budget.share, left: budget.percent, state: budget.stale ? "old" : budget.state, full }] });
    }
    const key = JSON.stringify([shownSources, joins]);
    if (host.dataset.key === key) return;
    host.dataset.key = key;
    host.replaceChildren(...shownSources.map(source => {
      const group = element("section", "usage-limit");
      group.dataset.many = String(Math.max(1, source.rows.length));
      const head = element("h3", "usage-limit-head");
      head.append(mark(source.plan), element("b", "", source.name));
      const about = [source.about, source.old && !source.about.includes(source.old) ? source.old : ""].filter(Boolean).join(" · ");
      if (about) head.append(element("span", "", about));
      const gauges = element("div", "usage-gauges");
      gauges.append(...source.rows.map(row => gauge(row, source.plan)));
      if (!source.rows.length) gauges.append(element("p", "usage-quiet", t(source.limited ? "Usage limit reached" : "No details yet")));
      group.append(head, gauges);
      return group;
    }));
  }

  // --- The curve --------------------------------------------------------------------

  function chart() {
    const node = element("div", "usage-chart");
    const svg = drawn("svg", { "aria-hidden": "true", focusable: "false" });
    const defs = drawn("defs");
    const grid = drawn("g", { class: "usage-grid" });
    const areas = drawn("g");
    const lines = drawn("g");
    const pointer = drawn("g", { class: "usage-pointer" });
    const hair = drawn("line", { class: "usage-hair", y1: 0 });
    pointer.append(hair);
    svg.append(defs, grid, areas, lines, pointer);
    const readout = element("div", "usage-readout");
    readout.hidden = true;
    readout.setAttribute("aria-hidden", "true");
    const none = element("p", "usage-none usage-quiet");
    none.hidden = true;
    node.append(svg, readout, none);

    const series = new Map(sums.PLANS.map(plan => {
      const id = `usageFill-${plan}`;
      const fill = drawn("linearGradient", { id, x1: 0, y1: 0, x2: 0, y2: 1 });
      fill.append(drawn("stop", { offset: 0, class: "is-top" }), drawn("stop", { offset: 1, class: "is-end" }));
      fill.dataset.plan = plan;
      defs.append(fill);
      const area = drawn("path", { class: "usage-area", fill: `url(#${id})` });
      const line = drawn("path", { class: "usage-line" });
      const dot = drawn("circle", { class: "usage-dot", r: 4.5 });
      for (const item of [area, line, dot]) item.dataset.plan = plan;
      // Claude over ChatGPT: the coloured one stays whole where they cross.
      areas.prepend(area); lines.prepend(line); pointer.append(dot);
      return [plan, { area, line, dot, now: null }];
    }));

    const GUTTER = 56, TOP = 10, FOOT = 26;
    let size = { width: 0, height: 0 };
    let state = null;
    let running = 0;
    let picked = null;

    const plot = () => ({ right: size.width - GUTTER, bottom: size.height - FOOT });
    const xOf = (index, many) => (many < 2 ? 0 : index / (many - 1) * plot().right);

    function paint(plan, ys) {
      const { area, line } = series.get(plan);
      const { right, bottom } = plot();
      const path = ys.map((y, index) => `${index ? "L" : "M"}${(index / (ys.length - 1) * right).toFixed(2)} ${y.toFixed(2)}`).join("");
      line.setAttribute("d", path);
      area.setAttribute("d", `${path}L${right} ${bottom}L0 ${bottom}Z`);
    }
    // At rest the curve itself instead of its samples.
    function rest(plan, values, top) {
      const { area, line } = series.get(plan);
      const { right, bottom } = plot();
      const y = value => bottom - value / top * (bottom - TOP);
      const slopes = sums.tangents(values);
      const step = right / Math.max(1, values.length - 1);
      const path = values.map((value, index) => {
        const x = index * step;
        if (!index) return `M0 ${y(value).toFixed(2)}`;
        const before = values[index - 1];
        return `C${(x - step * 2 / 3).toFixed(2)} ${y(before + slopes[index - 1] / 3).toFixed(2)} ${(x - step / 3).toFixed(2)} ${y(value - slopes[index] / 3).toFixed(2)} ${x.toFixed(2)} ${y(value).toFixed(2)}`;
      }).join("");
      line.setAttribute("d", path);
      area.setAttribute("d", `${path}L${right} ${bottom}L0 ${bottom}Z`);
    }

    function drawGrid({ top, steps, points }) {
      const { right, bottom } = plot();
      const items = [];
      for (const value of [0, ...steps]) {
        const y = Math.round(bottom - value / top * (bottom - TOP)) + 0.5;
        items.push(drawn("line", { x1: 0, x2: right, y1: y, y2: y, ...(value ? {} : { class: "is-ground" }) }));
        if (value) {
          const label = drawn("text", { x: size.width, y: y + 4, "text-anchor": "end" });
          label.textContent = axis(value);
          items.push(label);
        }
      }
      const many = points.length;
      // Counted back from now, so the same days stand under each other from week to week.
      const step = { 1: 6, 7: 1, 30: 7, 90: 14 }[choice.range] * (right < 420 && choice.range !== 1 ? 2 : 1);
      for (let index = many - 1; index >= 0; index -= step) {
        const x = xOf(index, many);
        const label = drawn("text", { x, y: size.height - 4, "text-anchor": index === many - 1 ? "end" : x < 24 ? "start" : "middle" });
        label.textContent = when(points[index], index, many);
        items.push(label);
      }
      grid.replaceChildren(...items);
    }

    function draw(next, { still = false } = {}) {
      const before = state;
      state = next;
      // The hidden chart has no width. Drop the old values before returning,
      // or they become the starting point of the next account’s animation.
      if (!next.values.size && before?.values.size) {
        cancelAnimationFrame(running);
        pick(null);
        readout.replaceChildren();
        node.removeAttribute("aria-valuetext");
        grid.replaceChildren();
        for (const item of series.values()) {
          item.now = null;
          item.area.removeAttribute("d");
          item.line.removeAttribute("d");
        }
      }
      const { bottom } = plot();
      if (!size.width || bottom <= 0) return;
      const most = Math.max(0, ...[...next.values.values()].flat());
      const { top, lines: steps } = sums.scale(most);
      Object.assign(next, { top, steps });
      svg.setAttribute("viewBox", `0 0 ${size.width} ${size.height}`);
      drawGrid(next);
      cancelAnimationFrame(running);
      const goals = new Map();
      for (const plan of sums.PLANS) {
        const values = next.values.get(plan) || next.points.map(() => 0);
        const at = sums.curve(values);
        goals.set(plan, { values, ys: Array.from({ length: SAMPLES }, (_, index) => bottom - at(index / (SAMPLES - 1) * (values.length - 1)) / top * (bottom - TOP)) });
        const present = values.some(Boolean);
        for (const item of [series.get(plan).line, series.get(plan).area]) item.classList.toggle("is-gone", !present);
      }
      const end = () => { for (const [plan, { values, ys }] of goals) { series.get(plan).now = ys; rest(plan, values, top); } };
      const calm = still || App.motion?.reduced?.() || document.hidden || !most;
      if (calm) end();
      else {
        const from = new Map(sums.PLANS.map(plan => [plan, series.get(plan).now || goals.get(plan).ys.map(() => bottom)]));
        const time = App.motion?.ms?.(before?.top ? "layer" : "light") ?? 400;
        let began = 0;
        const step = stamp => {
          began ||= stamp;
          const part = Math.min(1, (stamp - began) / time);
          if (part >= 1) return end();
          const eased = 1 - (1 - part) ** 3;
          for (const [plan, { ys }] of goals) {
            const now = ys.map((y, index) => from.get(plan)[index] + (y - from.get(plan)[index]) * eased);
            series.get(plan).now = now;
            paint(plan, now);
          }
          running = requestAnimationFrame(step);
        };
        running = requestAnimationFrame(step);
      }
      none.hidden = most > 0 || !next.empty;
      if (next.empty) say(none, next.empty);
      if (most > 0) { node.setAttribute("role", "slider"); node.tabIndex = 0; } else { node.removeAttribute("role"); node.removeAttribute("tabindex"); }
      node.setAttribute("aria-label", next.label);
      node.setAttribute("aria-valuemin", "0");
      node.setAttribute("aria-valuemax", String(next.points.length - 1));
      if (picked !== null) pick(Math.min(picked, next.points.length - 1));
      else speak(next.points.length - 1);
    }

    function speak(index) {
      const day = state.days[index];
      if (!day) return;
      node.setAttribute("aria-valuenow", String(index));
      node.setAttribute("aria-valuetext", [when(day, index, state.days.length, { long: true }), ...day.plans.map(plan => `${nameOf(plan.plan)} ${shown(plan)}`)].join(", "));
    }

    function pick(index) {
      picked = index;
      const day = index === null ? null : state?.days[index];
      pointer.classList.toggle("is-shown", Boolean(day));
      readout.hidden = !day;
      if (!day) return;
      speak(index);
      const { right, bottom } = plot();
      const x = xOf(index, state.days.length);
      for (const [name, value] of [["x1", x], ["x2", x], ["y2", bottom]]) hair.setAttribute(name, value);
      for (const [plan, { dot }] of series) {
        const values = state.values.get(plan);
        dot.classList.toggle("is-gone", !values?.some(Boolean));
        if (!values) continue;
        dot.setAttribute("cx", x);
        dot.setAttribute("cy", bottom - values[index] / state.top * (bottom - TOP));
      }
      const rows = day.plans.map(plan => {
        const row = element("div", "usage-readout-row");
        row.append(mark(plan.plan), element("span", "", nameOf(plan.plan)), element("b", "", shown(plan)));
        return row;
      });
      if (day.plans.length > 1) {
        const row = element("div", "usage-readout-row is-sum");
        row.append(element("span", "", t("Together")), element("b", "", shown(day)));
        rows.push(row);
      }
      readout.replaceChildren(element("div", "usage-readout-day", when(day, index, state.days.length, { long: true })), ...rows);
      const width = readout.offsetWidth;
      const left = x + 14 + width <= right ? x + 14 : x - 14 - width;
      readout.style.transform = `translate(${Math.round(Math.max(0, left))}px, 0)`;
    }

    const nearest = event => {
      const box = svg.getBoundingClientRect();
      return Math.max(0, Math.min(state.days.length - 1, Math.round((event.clientX - box.left) / plot().right * (state.days.length - 1))));
    };
    const live = () => Boolean(state?.values.size);
    node.addEventListener("pointermove", event => { if (live()) pick(nearest(event)); });
    node.addEventListener("pointerdown", event => { if (live()) pick(nearest(event)); });
    for (const name of ["pointerleave", "pointercancel"]) node.addEventListener(name, () => { if (!node.matches(":focus-visible")) pick(null); });
    node.addEventListener("focus", () => { if (live() && node.matches(":focus-visible")) pick(picked ?? state.days.length - 1); });
    node.addEventListener("blur", () => pick(null));
    node.addEventListener("keydown", event => {
      if (!live() || event.altKey || event.ctrlKey || event.metaKey) return;
      const last = state.days.length - 1;
      const from = picked ?? last;
      const to = { ArrowLeft: from - 1, ArrowDown: from - 1, ArrowRight: from + 1, ArrowUp: from + 1, PageDown: from - 7, PageUp: from + 7, Home: 0, End: last }[event.key];
      if (event.key === "Escape" && picked !== null) { event.stopPropagation(); pick(null); return; }
      if (to === undefined) return;
      event.preventDefault();
      pick(Math.max(0, Math.min(last, to)));
    });
    const measure = () => {
      const box = { width: Math.round(svg.clientWidth || svg.getBoundingClientRect().width), height: Math.round(svg.clientHeight || svg.getBoundingClientRect().height) };
      if (box.width === size.width && box.height === size.height) return;
      const first = !size.width;
      size = box;
      if (state) draw(state, { still: !first });
    };
    if (window.ResizeObserver) new ResizeObserver(measure).observe(svg);
    return { node, draw, measure };
  }

  // --- The frame ----------------------------------------------------------------------

  let made = null;
  function build() {
    if (made && body().contains(made.limits)) return made;
    const section = (name, heading) => {
      const node = element("section", `usage-section ${name}`);
      const title = element("h2", "usage-heading", heading);
      title.id = `${name}-title`;
      node.setAttribute("aria-labelledby", title.id);
      node.append(title);
      return { node, title };
    };
    const limitsPart = section("usage-limits-part", t("Limits"));
    const limits = element("div", "usage-limits");
    limitsPart.node.append(limits);

    const usePart = section("usage-use", t("What your plans used"));
    const range = switcher(t("Time range"), [[1, t("24 hours")], [7, t("7 days")], [30, t("30 days")], [90, t("90 days")]], "range");
    const view = switcher(t("Shown as"), [["tokens", t("Tokens")], ["value", t("API value")]], "view");
    const computer = element("select", "usage-computer");
    computer.setAttribute("aria-label", t("Computer"));
    computer.addEventListener("change", () => choose({ computer: computer.value }));
    const history = element("div", "usage-history");
    const computers = element("div", "usage-sources");
    history.append(element("p", "usage-quiet", t("Choose which local logs Connect may read for the last 90 days, including activity outside consens. Only totals leave the computer. Turning a source off deletes its saved totals.")), computers,
      element("p", "usage-quiet", t("Connect checks your current limits with each provider separately, even when history is off.")));
    const quotaOnly = element("div", "usage-live");
    const quotas = element("div");
    const quotaNote = element("p", "usage-quiet");
    quotaOnly.append(quotas, quotaNote);
    const bar = element("div", "usage-bar");
    bar.append(range.node, computer, view.node);

    const main = element("div", "usage-main");
    const sum = element("div", "usage-sum");
    const label = element("p", "usage-sum-label");
    const big = element("p", "usage-big");
    const small = element("p", "usage-sum-small");
    const plans = element("ul", "usage-plans");
    const missing = element("p", "usage-quiet usage-missing");
    const incomplete = element("p", "usage-quiet usage-incomplete");
    incomplete.setAttribute("role", "status");
    sum.append(label, big, small, incomplete, plans, missing);
    const curve = chart();
    main.append(sum, curve.node);

    const halves = element("div", "usage-halves");
    const kindPart = section("usage-kinds", t("By kind"));
    const kindBar = element("div", "usage-kind-bar");
    kindBar.setAttribute("aria-hidden", "true");
    const kinds = element("ul", "usage-parts");
    kindPart.node.append(kindBar, kinds);
    const placePart = section("usage-places", t("By place"));
    const placeBar = element("div", "usage-kind-bar");
    placeBar.setAttribute("aria-hidden", "true");
    const places = element("ul", "usage-parts");
    placePart.node.append(placeBar, places);
    halves.append(kindPart.node, placePart.node);

    const tablePart = element("section", "usage-section usage-table-part");
    const table = switcher(t("Breakdown"), [["models", t("Models")], ["days", t("Days")]], "table");
    tablePart.setAttribute("aria-label", t("Breakdown"));
    const grid = element("table", "usage-table");
    const headRow = element("thead");
    const rows = element("tbody");
    grid.append(headRow, rows);
    const more = element("button", "usage-more");
    more.type = "button";
    more.addEventListener("click", () => { all = !all; draw(); });
    tablePart.append(table.node, grid, more);

    const card = element("div", "usage-invite");
    const inviteWords = element("p");
    const connect = element("button", "connect-btn is-small", t("Connect"));
    connect.type = "button";
    connect.addEventListener("click", () => {
      if (!signedIn()) App.openAuthModal?.("login", connect);
      else App.connectSetup.open({ plan: countedPlans()[0], opener: connect });
    });
    card.append(inviteWords, connect);

    usePart.node.append(history, quotaOnly, bar, main, card);
    const ownPart = section("usage-own", t("Models of consens"));
    const own = element("p", "usage-own-line");
    const ownWords = element("p", "usage-quiet", t("Answers, reviewers and helpers in Agent chats. They use your daily allowance, not your plans."));
    ownPart.node.append(own, ownWords);
    const note = element("p", "usage-note usage-quiet");
    body().replaceChildren(limitsPart.node, usePart.node, halves, tablePart, ownPart.node, note);
    made = { history, computers, quotaOnly, quotas, quotaNote, limitsPart: limitsPart.node, limits, use: usePart.node, bar, range, view, computer, main, label, big, small, incomplete, plans, missing, curve, halves, kindBar, kinds, placeBar, places, tablePart, table, grid, headRow, rows, more, card, inviteWords, connect, ownPart: ownPart.node, own, note };
    return made;
  }
  let all = false;

  // --- Drawing ---------------------------------------------------------------------------

  function part(item) {
    const node = element("li", "usage-part");
    const swatch = element("i");
    if (item.kind) swatch.dataset.kind = item.kind;
    const name = element("span", "usage-part-name");
    const value = element("b");
    const share = element("span", "usage-part-share");
    node.append(swatch, name, value, share);
    return { node, name, value, share };
  }
  function drawParts(bar, list, items, whole) {
    rowsIn(bar, items.filter(item => amount(item) > 0), item => item.kind, item => { const node = element("i"); node.dataset.kind = item.kind; return { node }; },
      (row, item) => row.node.style.setProperty("flex-grow", String(Math.max(0.0001, amount(item) / (whole || 1)))));
    rowsIn(list, items, item => item.kind, part, (row, item) => {
      say(row.name, item.name);
      say(row.value, shown(item));
      say(row.share, percent(amount(item), whole));
    });
  }

  function drawPlans(list, found) {
    const whole = amount(found.total);
    rowsIn(list, found.plans, item => item.plan, item => {
      const node = element("li", "usage-plan");
      const value = element("b");
      const small = element("span", "usage-plan-small");
      node.append(mark(item.plan), element("span", "usage-plan-name", nameOf(item.plan)), value, small);
      return { node, value, small };
    }, (row, item) => {
      say(row.value, shown(item));
      say(row.small, [percent(amount(item), whole), item.sessions ? sessions(item.sessions) : ""].filter(Boolean).join(" · "));
    });
  }

  function cell(tag, words, className) {
    const node = element(tag, className, words);
    if (tag === "th") node.scope = "col";
    return node;
  }
  function headOf(names) {
    if (made.headRow.dataset.key === names.join("|")) return;
    made.headRow.dataset.key = names.join("|");
    const row = element("tr");
    row.append(...names.map((name, index) => cell("th", name, index ? "" : "is-name")));
    made.headRow.replaceChildren(row);
  }

  function drawTable(found) {
    const { rows, grid, more } = made;
    const models = choice.table === "models";
    if (rows.dataset.table !== choice.table) {
      rows.dataset.table = choice.table;
      rows._rows = null;
      rows.replaceChildren();
    }
    grid.dataset.table = choice.table;
    grid.dataset.view = choice.view;
    const columns = models ? [] : found.plans.map(({ plan }) => plan);
    headOf(models ? [t("Model"), t("Requests"), t("Tokens"), t("API value")] : [t(choice.range === 1 ? "Hour" : "Day"), ...columns.map(nameOf), ...(columns.length > 1 ? [t("Together")] : [])]);
    const items = models ? [...found.models].sort((a, b) => amount(b) - amount(a) || b.tokens - a.tokens)
      : found.days.map((day, index) => ({ ...day, index })).filter(day => day.tokens > 0).reverse();
    const most = Math.max(0, ...items.map(amount));
    const visible = all ? items : items.slice(0, FEW);
    rowsIn(rows, visible, item => (models ? `${item.plan} ${item.model}` : `${item.key} ${columns.join()}`), item => {
      const node = element("tr");
      const name = element("th", "is-name");
      name.scope = "row";
      const words = element("span", "usage-row-name");
      const bar = element("span", "usage-row-bar");
      bar.setAttribute("aria-hidden", "true");
      const fills = (models ? [item.plan] : columns).map(plan => { const fill = element("i"); fill.dataset.plan = plan; bar.append(fill); return fill; });
      const text = element("span");
      if (models) words.append(mark(item.plan));
      words.append(text);
      name.append(words, bar);
      const cells = Array.from({ length: models ? 3 : columns.length + (columns.length > 1 ? 1 : 0) }, () => element("td"));
      node.append(name, ...cells);
      return { node, text, fills, cells };
    }, (row, item) => {
      say(row.text, models ? item.name : when(item, item.index, found.days.length, { long: true }));
      const parts = models ? [item] : columns.map(plan => item.plans.find(one => one.plan === plan));
      row.fills.forEach((fill, index) => { fill.style.width = `${most ? (amount(parts[index]) / most * 100).toFixed(2) : 0}%`; });
      const words = models ? [App.format.number(item.requests), shown(item, "tokens"), server.prices ? shown(item, "value") : "–"]
        : [...parts.map(one => (one.tokens ? shown(one) : "–")), ...(columns.length > 1 ? [shown(item)] : [])];
      row.cells.forEach((node, index) => say(node, words[index]));
    });
    more.hidden = items.length <= FEW;
    say(more, all ? t("Show less") : t("Show all {count}", { count: App.format.number(items.length) }));
  }

  // A plan's quota belongs to its account. The selected computer and date
  // range apply only to the local logs, never to these live readings.
  function drawQuotaOnly(sources) {
    const plans = sources.filter(source => source.plan === "gemini");
    made.quotaOnly.hidden = !plans.length;
    say(made.quotaNote, plans.length ? t("Google reports current limits only. Gemini is excluded from token totals and estimated API value.") : "");
    rowsIn(made.quotas, plans, source => source.id, source => {
      const node = element("div", "usage-live-plan");
      const name = element("b");
      const used = element("span");
      node.append(mark(source.plan), name, used);
      return { node, name, used };
    }, (row, source) => {
      say(row.name, [source.name, source.where].filter(Boolean).join(" · "));
      const windows = source.rows.filter(item => !item.over && Number.isFinite(item.share) && ["five_hour", "seven_day"].includes(item.id)).map(item => {
        const share = quotaPercent(1 - item.share);
        return item.id === "seven_day" ? t("{share} of weekly limit used", { share }) : t("{share} of five-hour limit used", { share });
      });
      const fallback = source.limited ? t("Usage limit reached") : t("No details yet");
      const dated = source.old || (source.rows.some(item => item.state === "old") ? t("Not up to date") : "");
      say(row.used, [windows.join(" · ") || fallback, dated].filter(Boolean).join(" · "));
    });
  }

  function drawHistory(devices) {
    const online = devices.filter(tells);
    made.history.hidden = !online.length;
    rowsIn(made.computers, online, device => device.id, device => {
      const node = element("fieldset", "usage-source");
      const legend = element("legend");
      node.append(legend);
      const inputs = sums.PLANS.map(plan => {
        const label = element("label");
        const input = element("input");
        input.type = "checkbox";
        input.value = plan;
        input.addEventListener("change", () => {
          const mine = told.get(device.id);
          if (!mine?.revision || mine.changing) return;
          askComputer(device, { plan, on: input.checked, revision: mine.revision });
        });
        label.append(input, t(plan === "claude" ? "Claude Code" : "Codex (ChatGPT)"));
        node.append(label);
        return input;
      });
      const status = element("span", "usage-quiet");
      status.setAttribute("role", "status");
      node.append(status);
      return { node, legend, inputs, status };
    }, (row, device) => {
      const mine = told.get(device.id);
      say(row.legend, device.name);
      for (const input of row.inputs) {
        input.checked = Boolean(mine?.plans?.includes(input.value));
        input.parentElement.hidden = !input.checked && !App.connect.allowed().includes(input.value);
        input.disabled = !mine?.revision || mine.changing;
      }
      const paused = mine?.suspended?.map(plan => t("History for {provider} is paused. You can still turn it off.", { provider: nameOf(plan) })).join(" ");
      say(row.status, mine?.error || (mine?.failed ? t("{computer} didn’t answer. Trying again.", { computer: device.name }) : paused || ""));
    });
  }

  // What is said beside the title: only what the numbers lack.
  function stateWords(devices) {
    const online = devices.filter(tells);
    const reading = online.map(({ id }) => told.get(id)?.answer?.reading).filter(Boolean);
    if (online.some(({ id }) => told.get(id)?.answer?.paused)) return t("Your computer is busy, counting goes on later");
    if (reading.length) {
      const [done, total] = reading.reduce(([a, b], one) => [a + one.done, b + one.total], [0, 0]);
      return total ? t("Still counting, {share}", { share: format(Math.min(0.99, done / total), { style: "percent" }) }) : "";
    }
    const old = devices.find(device => device.online && !device.spends);
    if (old) return t("What {computer} used appears once the consens program there has updated itself.", { computer: old.name });
    const away = devices.find(device => !device.online);
    return away ? t("{computer} is offline. Its usage is excluded.", { computer: away.name }) : "";
  }

  // Why there is nothing to see of the plans, or "".
  function inviteWords(devices) {
    if (!signedIn()) return window.__consensioAuthState?.known === true ? t("Log in to see what you have used.") : "";
    const [plan, more] = countedPlans();
    if (!plan || App.connect.status() !== "ready") return "";
    if (!devices.length && !more) return t("Connect {provider}, and this page shows what your plan uses on your computer.", { provider: nameOf(plan) });
    if (!devices.length) return t("Connect Claude or ChatGPT, and this page shows what your plans use on your computer.");
    if (devices.some(({ id }) => told.get(id)?.answer)) return "";
    if (devices.some(tells)) return "";
    if (devices.some(device => device.online)) return t("What your plans used appears once the consens program on your computer has updated itself.");
    return t("Your computer is off. Your usage appears here once it is back.");
  }

  function draw() {
    if (!isOpen() || !body()) return;
    const known = window.__consensioAuthState?.known === true;
    if ((signedIn()?.uid || "") !== owner) {
      forget();
      if (owner) recall();
    }
    build();
    const devices = signedIn() && countedPlans().length ? App.connect.devices() : [];
    made.limitsPart.hidden = known && !signedIn();
    const limits = signedIn() ? App.limits.plans() : null;
    if (limits) drawLimits(made.limits, limits);
    else {
      delete made.limits.dataset.key;
      made.limits.replaceChildren();
    }

    drawHistory(devices);
    drawQuotaOnly(limits?.sources || []);
    const answered = devices.filter(device => tells(device) && told.get(device.id)?.answer);
    // A tab returning to the foreground has no answers yet. Another computer
    // may answer first, but only removal from the list ends the selection.
    if (App.connect.status() === "ready" && !devices.some(device => device.id === choice.computer)) choice.computer = "";
    const listed = devices.filter(device => device.id === choice.computer || answered.includes(device));
    const options = listed.length > 1 ? [["", t("All computers")], ...listed.map(({ id, name }) => [id, name])] : [];
    made.computer.hidden = !options.length;
    if (made.computer.dataset.key !== JSON.stringify(options)) {
      made.computer.dataset.key = JSON.stringify(options);
      made.computer.replaceChildren(...options.map(([value, name]) => Object.assign(element("option", "", name), { value })));
    }
    if (options.length) made.computer.value = choice.computer;

    const answers = answered.filter(({ id }) => !choice.computer || id === choice.computer).map(({ id }) => told.get(id).answer);
    const words = inviteWords(devices);
    // Until the computers are known: whether there was one on the last visit (tasks-button.js).
    const expected = App.connect.status() !== "ready" && document.documentElement.classList.contains("has-tasks");
    const about = !words && (answered.length > 0 || expected && !devices.length);
    made.card.hidden = !words;
    made.connect.hidden = Boolean(devices.length);
    say(made.connect, t(signedIn() ? "Connect" : "Log in"));
    say(made.inviteWords, words);
    for (const node of [made.bar, made.main]) node.hidden = !about;
    made.use.hidden = !about && !words && made.history.hidden && made.quotaOnly.hidden;
    say(document.getElementById("usagePageState"), about ? stateWords(devices) : "");

    const found = sums.overview(answers, { range: choice.range, prices: server.prices });
    const { inRange, undated } = found.skipped;
    const any = found.total.tokens > 0;
    const unknown = !any && (inRange > 0 || undated > 0);
    const priced = choice.view === "tokens" || Boolean(server.prices);
    // Nothing came yet, or nothing was used: the first is no number.
    const waiting = !answers.length || (!any && answers.some(answer => answer.reading)) || (!priced && any);
    made.main.classList.toggle("is-waiting", waiting);
    say(made.label, choice.view === "tokens" ? t("Tokens") : t("API value, estimated"));
    say(made.big, waiting || unknown ? "–" : shown(found.total));
    say(made.small, waiting || unknown ? "" : [found.total.sessions ? sessions(found.total.sessions) : "", requests(found.total.requests)].filter(Boolean).join(" · "));
    say(made.incomplete, [
      inRange && counted(inRange, "Totals are incomplete. Connect skipped 1 entry in this period.", "Totals are incomplete. Connect skipped {count} entries in this period."),
      undated && counted(undated, "Connect skipped 1 entry with no readable date.", "Connect skipped {count} entries with no readable date."),
    ].filter(Boolean).join(" "));
    drawPlans(made.plans, waiting ? { ...found, plans: [] } : found);
    const missing = choice.view === "value" && server.prices ? found.unpriced : [];
    say(made.missing, !missing.length ? "" : t("Without {models}: no list price is known.", { models: missing.length > 3 ? `${missing.slice(0, 3).join(", ")} …` : missing.join(", ") }));
    made.curve.measure();
    const names = { tokens: "Tokens over time", value: "API value over time" };
    made.curve.draw({ points: found.points, days: found.days, values: new Map(waiting ? [] : found.plans.map(({ plan, points }) => [plan, points.map(amount)])),
      label: t(names[choice.view]), empty: waiting ? "" : unknown ? t("No usage could be counted for this period.") : t("Nothing was used in this time.") });

    const details = about && any && !waiting;
    for (const node of [made.halves, made.tablePart]) node.hidden = !details;
    if (details) {
      const whole = amount(found.total);
      drawParts(made.kindBar, made.kinds, sums.KINDS.map(kind => ({ kind, name: t(KIND[kind]), ...found.kinds[kind] })), whole);
      drawParts(made.placeBar, made.places, [{ kind: "ours", name: t("In consens"), ...found.places.ours },
        { kind: "elsewhere", name: t("Outside consens"), ...found.places.elsewhere }], whole);
      drawTable(found);
    } else {
      for (const list of [made.kindBar, made.kinds, made.placeBar, made.places, made.rows]) {
        list.replaceChildren();
        list._rows = null;
      }
    }
    // Without a plan there is nothing to choose a time for.
    const own = signedIn() ? sums.consens(server.consens, about ? choice.range : 30) : null;
    made.ownPart.hidden = !own?.requests;
    const measured = own?.tokens == null ? t("Tokens unavailable")
      : own.incomplete ? t("{total} measured tokens · usage incomplete", { total: tokens(own.tokens) })
      : t("{count} tokens", { count: tokens(own.tokens) });
    // The computer can show rolling hours. The account only has UTC days.
    const period = !about ? t("In the last 30 days") : choice.range === 1 ? t("Today so far") + " (UTC)" : "";
    say(made.own, own?.requests ? [period, requests(own.requests), measured].filter(Boolean).join(" · ") : "");
    made.note.hidden = !details;
    if (details) {
      say(made.note, [server.prices ? t("API value is an estimate: what the same use would cost at the providers’ list prices (as of {date}). You pay only for your plans.", { date: App.format.date(sums.dateOf(server.prices.as_of), { year: true }) }) : "",
        t("Counted from what the programs of your plans record on your computer. Only the sums leave it.")].filter(Boolean).join(" "));
    }
    for (const item of [made.range, made.view, made.table]) item.sync();
  }

  let frame = 0;
  function schedule() {
    if (!frame && isOpen()) frame = requestAnimationFrame(() => { frame = 0; draw(); });
  }
  function render() {
    draw();
    if (!isOpen()) return;
    if (App.connect.allowed?.().length) App.connect.load?.();
    App.connect.askUsage?.();
    look();
  }

  window.addEventListener("consensio:auth-state", () => {
    if (owner !== (signedIn()?.uid || "")) {
      forget();
      if (owner) recall();
    }
    if (isOpen()) render();
  });
  function leave() {
    clearTimeout(timer);
    told.clear();
    draw();
  }
  window.addEventListener("consensio:view-changed", () => { if (!isOpen()) leave(); });
  window.addEventListener("consensio:token-budget", schedule);
  document.addEventListener("visibilitychange", () => { if (document.hidden) leave(); else if (isOpen()) render(); });
  let access = App.connect.allowed().join();
  App.connect.subscribe?.(change => {
    const next = App.connect.allowed().join();
    if (change?.account || access !== next) {
      access = next;
      told.clear();
      draw();
    } else schedule();
    look();
  });
  App.usagePage = Object.freeze({ render });
  render();
})();
