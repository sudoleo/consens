// App.usageSums: the arithmetic of the page Usage (docs/connect.md "Nutzung").
// The computers send sums per hour, day and model (connect/spent.mjs); here
// they become what the page shows. Numbers in, numbers out.
//
// API value: what the same requests would cost at the providers' list prices.
// The prices come from the server (app/services/api_prices.json). A model
// without one has no value (null), never a guess, and the page says so.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const HOUR = 3600000;
  const PLANS = ["claude", "chatgpt"];
  const RANGES = [1, 7, 30, 90];
  // The parts of a request as the computer says them, and what the page calls them.
  const PARTS = ["input", "read", "written", "written", "output"];
  const KINDS = ["output", "input", "written", "read"];

  const capital = word => word.slice(0, 1).toUpperCase() + word.slice(1);
  // As the app writes a model: "Opus 5.6", "GPT-6.3 Astra" (connect/frames.mjs modelName, without "Claude").
  function modelName(id) {
    if (typeof id === "string" && id.endsWith("[1m]")) return modelName(id.slice(0, -4)) + " 1M";
    const [family, ...words] = String(id || "").split("-");
    if (family !== "claude") return [`${family.length > 3 ? capital(family) : family.toUpperCase()}${/^\d/.test(words[0] || "") ? `-${words.shift()}` : ""}`, ...words.map(capital)].join(" ");
    const version = words.filter(word => /^\d+$/.test(word)).join(".");
    return [...words.filter(word => !/^\d+$/.test(word)).map(capital), version].filter(Boolean).join(" ") || "Claude";
  }

  const pad = value => String(value).padStart(2, "0");
  const dayName = date => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  // Noon: a day added stays that day when the clocks change.
  const dateOf = day => new Date(`${day}T12:00:00`);

  // The points of the curve, the oldest first: `key` is what a row is found by.
  function points(range, now = Date.now()) {
    if (range === 1) {
      const last = Math.floor(now / HOUR) * HOUR;
      return Array.from({ length: 24 }, (_, index) => ({ key: last - (23 - index) * HOUR, at: last - (23 - index) * HOUR }));
    }
    return Array.from({ length: range }, (_, index) => {
      const date = dateOf(dayName(new Date(now)));
      date.setDate(date.getDate() - (range - 1 - index));
      return { key: dayName(date), at: date.getTime() };
    });
  }

  // What one row would cost in dollars, or null. `long`: 1 for more than
  // 100,000 tokens in, 2 for more than 272,000 (connect/spent.mjs LONG).
  function worth({ model, long, fast, parts }, prices) {
    const known = prices?.models?.[model];
    if (!known) return null;
    const over = known.long && long >= (known.long.over > 100000 ? 2 : 1);
    if (fast && !known.fast) return null;
    let sum = 0;
    for (const [index, price] of (over ? known.long : known).price.entries()) {
      if (!parts[index]) continue;
      if (typeof price !== "number") return null;
      sum += parts[index] * price;
    }
    return sum * (fast ? known.fast : 1) / 1e6;
  }

  const whole = value => (Number.isFinite(value) && value > 0 ? Math.floor(value) : 0);
  function readRow(raw) {
    if (!Array.isArray(raw) || raw.length < 12 || !PLANS[raw[1]] || typeof raw[2] !== "string") return null;
    const parts = raw.slice(6, 11).map(whole);
    return { key: raw[0], plan: PLANS[raw[1]], model: raw[2].slice(0, 80), ours: raw[3] === 1, long: whole(raw[4]), fast: raw[5] === 1, parts,
      tokens: parts.reduce((sum, value) => sum + value, 0), requests: whole(raw[11]) };
  }

  const empty = () => ({ tokens: 0, value: 0, requests: 0, unpriced: 0 });
  function put(sum, row, value) {
    sum.tokens += row.tokens;
    sum.requests += row.requests;
    if (value === null) sum.unpriced += row.tokens;
    else sum.value += value;
  }
  const at = (map, key, make) => map.get(key) || map.set(key, make()).get(key);

  // Everything the page shows of these answers in this range. A computer's
  // records are its own, so several simply add up.
  function overview(answers, { range, prices, now = Date.now() }) {
    const line = points(range, now);
    const place = new Map(line.map(({ key }, index) => [key, index]));
    const total = { ...empty(), sessions: 0 };
    const plans = new Map(PLANS.map(plan => [plan, { plan, ...empty(), sessions: 0, points: line.map(empty) }]));
    const models = new Map();
    const kinds = Object.fromEntries(KINDS.map(kind => [kind, empty()]));
    const places = { ours: { ...empty(), sessions: 0 }, elsewhere: { ...empty(), sessions: 0 } };
    const unpriced = new Set();
    const skipped = { inRange: 0, undated: 0 };
    for (const answer of answers) {
      const used = new Set();
      for (const [hour, plan, many] of answer.skipped || []) {
        if (!PLANS[plan]) continue;
        if (hour === null) skipped.undated += whole(many);
        else if (Number.isFinite(hour) && place.has(range === 1 ? hour : dayName(new Date(hour)))) skipped.inRange += whole(many);
      }
      for (const raw of (range === 1 ? answer.hours : answer.days) || []) {
        const row = readRow(raw);
        const index = row ? place.get(row.key) : undefined;
        if (index === undefined) continue;
        used.add(`${row.plan} ${row.ours}`);
        const value = worth(row, prices);
        const model = row.model + (row.plan === "claude" && raw[12] === 1 ? "[1m]" : "");
        if (value === null && prices) unpriced.add(model);
        const plan = plans.get(row.plan);
        for (const sum of [total, plan, plan.points[index], places[row.ours ? "ours" : "elsewhere"],
          at(models, `${row.plan} ${model}`, () => ({ plan: row.plan, model, name: modelName(model), ...empty() }))]) put(sum, row, value);
        PARTS.forEach((kind, part) => {
          if (!row.parts[part]) return;
          const parts = row.parts.map((amount, other) => (other === part ? amount : 0));
          put(kinds[kind], { tokens: row.parts[part], requests: 0 }, value === null ? null : worth({ ...row, parts }, prices));
        });
      }
      for (const [days, plan, ours, many] of answer.sessions || []) {
        // Counted back from the answer: of a computer that has been off since, its last days may be out of the range.
        if (days !== range || !PLANS[plan] || !used.has(`${PLANS[plan]} ${ours === 1}`)) continue;
        for (const sum of [total, plans.get(PLANS[plan]), places[ours === 1 ? "ours" : "elsewhere"]]) sum.sessions += whole(many);
      }
    }
    const shown = [...plans.values()].filter(plan => plan.tokens > 0);
    return {
      points: line, total, kinds, places, skipped, unpriced: [...unpriced].sort().map(modelName),
      plans: shown, models: [...models.values()].sort((a, b) => b.tokens - a.tokens),
      days: line.map((point, index) => ({ ...point, plans: shown.map(plan => ({ plan: plan.plan, ...plan.points[index] })),
        tokens: shown.reduce((sum, plan) => sum + plan.points[index].tokens, 0), value: shown.reduce((sum, plan) => sum + plan.points[index].value, 0),
        requests: shown.reduce((sum, plan) => sum + plan.points[index].requests, 0), unpriced: shown.reduce((sum, plan) => sum + plan.points[index].unpriced, 0) })),
    };
  }

  // The models of consens: requests and tokens. There is no price here on
  // purpose: what they cost is no business of the page. The server counts
  // them by day of the allowance, which begins at midnight UTC.
  function consens(days, range, now = Date.now()) {
    if (!Array.isArray(days)) return null;
    const first = new Date(now - (range - 1) * 24 * HOUR).toISOString().slice(0, 10);
    const sum = { requests: 0, tokens: null };
    for (const day of days) {
      if (day.day < first) continue;
      sum.requests += whole(day.requests);
      if (day.incomplete || !Array.isArray(day.tokens)) sum.incomplete = true;
      if (Array.isArray(day.tokens)) sum.tokens = day.tokens.reduce((all, value) => all + whole(value), sum.tokens ?? 0);
    }
    return sum;
  }

  // --- The curve --------------------------------------------------------------

  // Tangents after Fritsch and Carlson: between two points the curve never
  // leaves what lies between them, so it neither dips under zero nor rises
  // over a peak that was measured.
  function tangents(values) {
    const steps = values.slice(1).map((value, index) => value - values[index]);
    if (!steps.length) return [0];
    const slopes = values.map((_, index) => {
      const before = steps[index - 1], after = steps[index];
      if (before === undefined || after === undefined) return before ?? after;
      return before * after <= 0 ? 0 : 2 * before * after / (before + after);
    });
    // An end leans no further than its neighbour allows.
    for (const [end, step] of [[0, 0], [values.length - 1, steps.length - 1]]) if (Math.abs(slopes[end]) > 3 * Math.abs(steps[step])) slopes[end] = 3 * steps[step];
    return slopes;
  }

  // The curve at `x`, counted in points (2.5 lies between the third and fourth).
  function curve(values) {
    const slopes = tangents(values);
    return x => {
      const index = Math.min(values.length - 2, Math.max(0, Math.floor(x)));
      if (values.length < 2) return values[0] || 0;
      const t = Math.min(1, Math.max(0, x - index));
      const [a, b] = [values[index], values[index + 1]];
      const y = (2 * t ** 3 - 3 * t ** 2 + 1) * a + (t ** 3 - 2 * t ** 2 + t) * slopes[index] + (3 * t ** 2 - 2 * t ** 3) * b + (t ** 3 - t ** 2) * slopes[index + 1];
      return Math.min(Math.max(a, b), Math.max(Math.min(a, b), y));
    };
  }

  // Round steps, four lines at most, and the top just over the highest point:
  // a scale that ends at a round number leaves up to a third of the room empty.
  function scale(most) {
    if (!(most > 0)) return { top: 1, lines: [] };
    const size = 10 ** Math.floor(Math.log10(most / 4));
    const step = [1, 2, 2.5, 5, 10].map(factor => factor * size).find(one => most / one < 4.6);
    return { top: most * 1.04, lines: Array.from({ length: Math.floor(most / step + 1e-9) }, (_, index) => (index + 1) * step) };
  }

  App.usageSums = Object.freeze({ HOUR, PLANS, RANGES, KINDS, modelName, points, dateOf, worth, overview, consens, tangents, curve, scale });
})();
