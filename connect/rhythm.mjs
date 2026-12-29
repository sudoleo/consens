/**
 * When a scheduled task of Claude or ChatGPT runs (schedules.mjs), told the
 * same way for both: cron and RRULE become `{every, n, times, days, dates}` in
 * this computer's time, which the page puts into words. `every` is "other" for
 * whatever has no short name; its next run is still found.
 *
 * `days` are 1 (Monday) to 7, `times` are "HH:MM" and, with "hour", the minute
 * alone as ":MM".
 */
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const RRULE_DAYS = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"];
/** Four years and a bit: the 29th of February comes once in that time. */
const FAR = 1500;
const MOST_TIMES = 4;
const MINUTE = 60_000;
const DAY = 24 * 60;
const two = (value) => String(value).padStart(2, "0");
const range = (from, to, step = 1) => Array.from({ length: Math.floor((to - from) / step) + 1 }, (_, i) => from + i * step);
const sorted = (values) => [...new Set(values)].sort((a, b) => a - b);

const rhythm = (every, more = {}) => ({ every, n: 1, times: [], days: [], dates: [], ...more });
export const OTHER = Object.freeze(rhythm("other"));

/** One of the five parts, or null when it is not one. */
function part(text, from, to, names = []) {
  const found = [];
  for (const piece of text.toLowerCase().split(",")) {
    const [, all, start, end, step] = /^(?:(\*)|(\w+)(?:-(\w+))?)(?:\/(\d+))?$/.exec(piece) || [];
    if (!all && start === undefined) return null;
    const read = (word) => (names.includes(word.slice(0, 3)) ? names.indexOf(word.slice(0, 3)) + (names === MONTHS ? 1 : 0) : /^\d+$/.test(word) ? Number(word) : NaN);
    const first = all ? from : read(start);
    const last = all ? to : end !== undefined ? read(end) : step ? to : first;
    const by = step ? Number(step) : 1;
    if (!(first >= from && last <= to && first <= last && by > 0)) return null;
    found.push(...range(first, last, by));
  }
  return sorted(found);
}

/** The five parts as numbers; null for what is no cron. */
export function readCron(text) {
  const words = String(text || "").trim().split(/\s+/);
  if (words.length !== 5) return null;
  const minutes = part(words[0], 0, 59);
  const hours = part(words[1], 0, 23);
  const dates = part(words[2], 1, 31);
  const months = part(words[3], 1, 12, MONTHS);
  const days = part(words[4], 0, 7, DAYS);
  if (!minutes || !hours || !dates || !months || !days) return null;
  return {
    minutes, hours, months, dates: dates.length === 31 ? [] : dates,
    // Sunday is 0 and 7 there, and 7 here.
    days: (([...found]) => (found.length === 7 ? [] : found))(sorted(days.map((day) => day || 7))),
  };
}

/** One formatter per schedule, also for a rule with many possible times in a day. */
function offsetIn(zone) {
  if (zone === "UTC") return () => 0;
  try {
    const format = new Intl.DateTimeFormat("en-US", {
      timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric",
    });
    return at => {
      const parts = Object.fromEntries(format.formatToParts(new Date(at)).map(({ type, value }) => [type, Number(value)]));
      return Math.round((Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute) - Math.floor(at / MINUTE) * MINUTE) / MINUTE);
    };
  } catch {
    return () => NaN;
  }
}

export const offsetOf = (zone, at) => offsetIn(zone)(at);

/** The same rule by this computer's clock. null when it cannot be said with these parts any more. */
function moved(rule, by) {
  if (!by) return rule;
  const all = rule.hours.flatMap((hour) => rule.minutes.map((minute) => hour * 60 + minute + by));
  const minutes = sorted(all.map((time) => (((time % DAY) + DAY) % DAY) % 60));
  const hours = sorted(all.map((time) => Math.floor((((time % DAY) + DAY) % DAY) / 60)));
  if (minutes.length * hours.length !== all.length) return null;
  const shift = Math.floor(all[0] / DAY);
  const whole = rule.hours.length === 24;
  if ((rule.days.length || rule.dates.length || rule.months.length < 12) && (whole || all.some((time) => Math.floor(time / DAY) !== shift) || (shift && (rule.dates.length || rule.months.length < 12)))) return null;
  return { ...rule, minutes, hours, days: sorted(rule.days.map((day) => ((day - 1 + shift + 7) % 7) + 1)) };
}

/** A rule in words of the page. */
export function describe({ minutes, hours, dates, months, days }) {
  if (months.length < 12 || (dates.length && days.length)) return OTHER;
  const step = (values, size) => (values.length > 1 && size % values.length === 0 && values.every((value, i) => value === values[0] + i * (size / values.length)) ? size / values.length : 0);
  const often = step(minutes, 60);
  if (often && hours.length === 24) return dates.length ? OTHER : rhythm("minute", { n: often, days });
  if (minutes.length === 1) {
    const by = hours.length === 24 ? 1 : hours.length > MOST_TIMES ? step(hours, 24) : 0;
    if (by) return dates.length ? OTHER : rhythm("hour", { n: by, times: [`:${two(minutes[0])}`], days });
  }
  if (hours.length * minutes.length > MOST_TIMES) return OTHER;
  const times = hours.flatMap((hour) => minutes.map((minute) => `${two(hour)}:${two(minute)}`));
  if (days.length) return rhythm("week", { times, days });
  if (!dates.length) return rhythm("day", { times });
  // "Every third day" begins anew with each month, which is what everybody means by it.
  const every = dates.length > 3 && dates[0] === 1 ? dates[1] - dates[0] : 0;
  if (every && dates.length === range(1, 31, every).length && dates.every((date, i) => date === 1 + i * every)) return rhythm("day", { n: every, times });
  return dates.length <= 3 ? rhythm("month", { times, dates }) : OTHER;
}

/** The calendar belongs to the source of the rule. Only its next occurrence is shown in local time. */
export function nextOf({ minutes, hours, dates, months, days }, after, offsetAt = null) {
  const offset = offsetAt ? offsetAt(after) : -new Date(after).getTimezoneOffset();
  const day = new Date(after + offset * MINUTE);
  day.setUTCHours(0, 0, 0, 0);
  for (let i = 0; i < FAR; i += 1, day.setUTCDate(day.getUTCDate() + 1)) {
    if (!months.includes(day.getUTCMonth() + 1)) continue;
    const date = dates.includes(day.getUTCDate());
    const weekday = days.includes(day.getUTCDay() || 7);
    // Cron takes either where both are given.
    if (dates.length && days.length ? !date && !weekday : (dates.length && !date) || (days.length && !weekday)) continue;
    // Start before a possible clock change so a repeated hour is counted only once.
    const before = offsetAt?.(day.getTime() - DAY * MINUTE);
    for (const hour of hours) {
      for (const minute of minutes) {
        const wall = day.getTime() + (hour * 60 + minute) * MINUTE;
        if (offsetAt && wall - offset * MINUTE <= after) continue;
        const source = offsetAt?.(wall - before * MINUTE);
        const at = offsetAt ? wall - source * MINUTE
          : new Date(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), hour, minute).getTime();
        // A missing hour has no matching instant in the source zone.
        if (offsetAt && source !== before && offsetAt(at) !== source) continue;
        if (at > after) return at;
      }
    }
  }
  return null;
}

/** `{rhythm, next, rule}` of a cron in `zone`, "" for this computer's own. Claude's cloud puts the zone in front of it. `rule`: the parts by this computer's clock, null where they do not say it all. */
export function cron(text, { now, zone = "" }) {
  const [, named, plain] = /^\s*(?:CRON_TZ|TZ)=(\S+)\s+(.*)$/s.exec(String(text || "")) || [null, zone, text];
  const rule = readCron(plain);
  if (!rule) return { rhythm: OTHER, next: null, rule: null };
  if (!named || named === Intl.DateTimeFormat().resolvedOptions().timeZone) return { rhythm: describe(rule), next: nextOf(rule, now), rule };
  const offset = offsetIn(named);
  const difference = at => -new Date(at).getTimezoneOffset() - offset(at);
  if (!Number.isFinite(difference(now))) return { rhythm: OTHER, next: null, rule: null };
  const next = nextOf(rule, now, offset);
  const by = difference(next ?? now);
  const here = moved(rule, by);
  if (!here) return { rhythm: OTHER, next: null, rule: null };
  // Two clocks can agree today and diverge for part of the year. A local copy cannot express that.
  const stable = range(0, 53).every(week => difference(now + week * 7 * DAY * MINUTE) === by);
  return { rhythm: describe(here), next, rule: stable ? here : null };
}

export const once = (at) => rhythm("once", { times: Number.isFinite(at) ? [new Date(at).toISOString()] : [] });

/** The same of an RRULE as Codex writes it. Without a next run where the rule alone does not say when it began. */
export function rrule(text, { now }) {
  const none = { rhythm: OTHER, next: null, rule: null };
  const line = String(text || "").split(/\r?\n/).find((one) => /FREQ=/i.test(one));
  if (!line) return none;
  const rule = Object.fromEntries(line.replace(/^RRULE:/i, "").split(";").map((one) => one.toUpperCase().split("=")).filter(([, value]) => value));
  const list = (name, from, to) => {
    if (!rule[name]) return [];
    const values = rule[name].split(",").map(Number);
    return values.every((value) => Number.isInteger(value) && value >= from && value <= to) ? sorted(values) : null;
  };
  const n = Number(rule.INTERVAL || 1);
  const [minutes, hours, dates, months] = [list("BYMINUTE", 0, 59), list("BYHOUR", 0, 23), list("BYMONTHDAY", 1, 31), list("BYMONTH", 1, 12)];
  const days = (rule.BYDAY || "").split(",").filter(Boolean).map((day) => RRULE_DAYS.indexOf(day) + 1);
  if (!Number.isInteger(n) || n < 1 || !minutes || !hours || !dates || !months || days.includes(0) || rule.BYSETPOS) return none;
  if (rule.COUNT === "1") return { rhythm: once(NaN), next: null, rule: null };
  const week = days.length === 7 ? [] : sorted(days);
  if (rule.FREQ === "MINUTELY" || rule.FREQ === "HOURLY") {
    if (hours.length || dates.length || months.length || minutes.length > 1) return none;
    return { rhythm: rhythm(rule.FREQ === "HOURLY" ? "hour" : "minute", { n, days: week, times: rule.FREQ === "HOURLY" && minutes.length ? [`:${two(minutes[0])}`] : [] }), next: null, rule: null };
  }
  if (!["DAILY", "WEEKLY", "MONTHLY"].includes(rule.FREQ) || (rule.FREQ === "MONTHLY" && week.length)) return none;
  const whole = { minutes: minutes.length ? minutes : [0], hours, dates, months: months.length ? months : range(1, 12), days: week };
  const told = hours.length ? describe(whole) : rhythm({ DAILY: "day", WEEKLY: "week", MONTHLY: "month" }[rule.FREQ], { days: week, dates });
  // A week without a day, or a month without a date, takes the one it began on, which only Codex knows.
  const open = !hours.length || (rule.FREQ === "WEEKLY" && !days.length) || (rule.FREQ === "MONTHLY" && !dates.length);
  const every = { DAILY: "day", WEEKLY: "week", MONTHLY: "month" }[rule.FREQ];
  return {
    rhythm: told.every === "other" ? OTHER : { ...told, ...(open || n > 1 ? { every, n } : {}) },
    next: open || n > 1 ? null : nextOf(whole, now),
    rule: open || n > 1 ? null : whole,
  };
}
