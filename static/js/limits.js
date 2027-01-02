// App.limits: what is left of each of the user's own plans, as the page Limits
// shows it (quota-panel.js; the row in the sidebar: sidebar-quota.js). Numbers in,
// words out; nothing here touches the page or asks a computer.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const t = (text, vars) => App.t(text, vars);
  const MINUTE = 60000;
  const HOUR = 60 * MINUTE;
  // A state older than this is said with its time and drawn in grey.
  const OLD_MS = 15 * MINUTE;
  const LENGTH = { five_hour: 5 * HOUR, seven_day: 7 * 24 * HOUR };
  const NAME = { five_hour: "5 hours", seven_day: "Week" };

  const stateOf = share => (share <= 0 ? "out" : share <= 0.25 ? "low" : "ok");
  // So little that it is said once, unasked (low-limit.js).
  const scarce = share => share > 0 && share <= 0.1;

  // When a window runs empty if the use goes on as it did since it began, or
  // 0 when there is nothing to warn of. `left`: the share left at `at`.
  // Early in a window, or after little use, a pace says nothing yet; and an
  // end shortly before the refill is no news.
  function pace({ left, at, resetsAt, length }) {
    const start = resetsAt - length;
    const elapsed = at - start;
    const used = 1 - left;
    if (!(length > 0) || !(at < resetsAt) || !(left > 0) || elapsed < 0.15 * length || used < 0.15 - 1e-9) return 0;
    const empty = start + elapsed / used;
    return resetsAt - empty >= 0.1 * length ? empty : 0;
  }

  // The other half of it: whether the window lasts until it is refilled if
  // the use goes on like this. Nothing is said as early as pace() says nothing.
  function lasts({ left, at, resetsAt, length }) {
    const elapsed = at - (resetsAt - length);
    const used = 1 - left;
    return at < resetsAt && left > 0 && elapsed >= 0.15 * length && used >= 0.15 - 1e-9 && elapsed / used >= length;
  }

  // Said as roughly as it is known: the quarter of an hour for a window of
  // five hours, else the day.
  function paceWords(empty, length, now = Date.now()) {
    if (!empty || empty <= now) return "";
    const clock = () => App.format.time(Math.round(empty / (15 * MINUTE)) * 15 * MINUTE);
    if (length <= LENGTH.five_hour) return t("Runs out around {time}", { time: clock() });
    const day = new Date(empty);
    if (day.toDateString() !== new Date(now).toDateString()) return t("Runs out around {day}", { day: App.format.weekday(empty) });
    return day.getHours() >= 17 ? t("Runs out this evening") : t("Runs out around {time}", { time: clock() });
  }

  // The day alone where that is enough: not for today, tomorrow or a week
  // ahead, when the name of the day would be today's.
  function briefly(full, at, now) {
    const day = new Date(at).toDateString();
    const near = [now, now + 24 * HOUR].some(other => new Date(other).toDateString() === day);
    return near || at - now > 6 * 24 * HOUR ? full : t("Full again on {day}", { day: App.format.weekday(at) });
  }

  function asOf(at, now) {
    if (!at) return "";
    const day = new Date(at);
    return day.toDateString() === new Date(now).toDateString() ? t("as of {time}", { time: App.format.time(at) })
      : t("as of {time}", { time: App.format.dateTime(at) });
  }

  function rowsOf(device, plan, at, old, now) {
    return App.connect.usage(device, plan).map(item => {
      const length = LENGTH[item.window];
      const row = { id: item.window, name: NAME[item.window], full: item.full };
      // Refilled since the last state: the old number no longer holds. ChatGPT only says what there is with its next answer.
      if (item.over) return { ...row, full: "", ...(plan === "chatgpt" ? { state: "none", lapsed: true } : { over: true }) };
      const resetsAt = Date.parse(item.resetsAt);
      const window = { left: item.share, at: at || now, resetsAt, length };
      const empty = old ? 0 : pace(window);
      return { ...row, resetsAt, share: item.share, left: item.left, state: old ? "old" : stateOf(item.share), pace: paceWords(empty, length, now),
        brief: item.full && briefly(item.full, resetsAt, now), ...(!old && lasts(window) ? { lasts: true } : {}) };
    });
  }

  function stateTime(device, plan) {
    return Date.parse(device.providers[plan]?.usageAt || device.lastSeen) || 0;
  }

  // Masked addresses can coincide. A computer without a tag can only speak for itself.
  const keyOf = (device, plan) => device.providers[plan]?.subscription || `device:${device.id}`;

  // One entry per account: the same account on two computers has one state,
  // the newest measured one. A heartbeat with no usage is not a reading.
  function measurements(plan) {
    const found = new Map();
    for (const device of App.connect.devices()) {
      const provider = device.providers[plan];
      if (!provider || !["ready", "limited"].includes(provider.state)) continue;
      const at = stateTime(device, plan);
      const key = keyOf(device, plan);
      const known = found.get(key);
      const measured = provider.usage.length > 0;
      if (known && known.measured !== measured) {
        if (!measured) continue;
      } else if (known && (at < known.at || (at === known.at && (!device.online || known.device.online)))) continue;
      const limited = provider.state === "limited" && (plan !== "chatgpt" || (App.connect.resetOf(provider) || Infinity) > Date.now());
      found.set(key, { device, provider, at, measured, limited });
    }
    return found;
  }

  function accounts(plan, now) {
    const list = [...measurements(plan).values()];
    return list.map(({ device, provider, at, limited }) => {
      const old = !device.online || !at || now - at > OLD_MS;
      // Only an answer brings ChatGPT's state: it always says from when it is.
      const dated = rows => rows.length && (old || (plan === "chatgpt" && provider.usageAt));
      const tariff = provider.plan.replace(/^\w/, letter => letter.toUpperCase());
      const rows = rowsOf(device, plan, at, old, now);
      // ChatGPT supplies a new reading only after another answer.
      if (plan === "chatgpt" && rows.every(item => item.lapsed)) rows.length = 0;
      return { id: `${plan}:${device.id}`, plan, device: device.id, name: App.connect.PROVIDERS[plan].name,
        about: [tariff, list.length > 1 ? device.name : "", dated(rows) ? asOf(at, now) : ""].filter(Boolean).join(" · "),
        where: list.length > 1 ? device.name : "", old: old && rows.length ? asOf(at, now) : "", stale: old, at: rows.length ? at : 0, dated: Boolean(dated(rows)),
        computer: device.name, away: !device.online, silent: plan === "chatgpt",
        manage: App.connect.PROVIDERS[plan].usage, limited, rows };
    });
  }

  // { sources, joins }: the connected plans, then those still to connect.
  function plans(now = Date.now()) {
    const { connect } = App;
    const allowed = connect?.allowed?.() || [];
    const sources = [], joins = [];
    // ChatGPT first: the order the window keeps, whatever is connected.
    for (const plan of [...allowed].sort((a, b) => (b === "chatgpt") - (a === "chatgpt"))) {
      const own = accounts(plan, now);
      sources.push(...own);
      if (!own.length && ["ready", "failed"].includes(connect.status())) joins.push({ plan, label: connect.PROVIDERS[plan].join });
    }
    return { sources, joins };
  }

  // The limit that ends first; one that is full again says nothing.
  const tightest = rows => rows.filter(row => row.share >= 0).sort((a, b) => a.share - b.share)[0] || null;

  // What stands for a plan that answers the next message: its window that
  // ends first. `share` is null as long as nobody knows.
  function ring(plan, device, now = Date.now()) {
    // A choice across plans has no single quota.
    if (plan === "auto") return { share: null, state: "old", label: t("Limits") };
    const provider = App.connect.PROVIDERS[plan].name;
    const selected = device && App.connect.devices().find(item => item.id === device);
    const key = selected && keyOf(selected, plan);
    const reading = key && measurements(plan).get(key);
    const found = reading?.device;
    const at = found ? stateTime(found, plan) : 0;
    const old = !found?.online || !at || now - at > OLD_MS;
    const row = tightest(found ? rowsOf(found, plan, at, old, now) : []);
    if (!row) return { share: null, state: "old", label: reading?.limited ? t("Usage limit reached") : t("Nothing is known yet about the limits of your {provider} plan.", { provider }) };
    const vars = { provider, share: row.left };
    return { share: row.share, state: row.state, plan, provider, left: row.left, window: row.id, pot: `${plan}:${key}:${row.id}`, until: row.resetsAt, full: row.full, label: row.id === "five_hour" ? t("Your {provider} plan has {share} of its five-hour limit left.", vars)
      : t("Your {provider} plan has {share} of its weekly limit left.", vars) };
  }

  App.limits = Object.freeze({ pace, lasts, paceWords, stateOf, scarce, asOf, tightest, plans, ring, LENGTH });
})();
