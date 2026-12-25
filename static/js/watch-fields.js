// The one way a Watch's schedule is written: the sheet
// (watch-sheet.js), the card under an answer (agent-watch.js) and the
// Watches page (watch-dashboard.js) all say it the same way. Classic script;
// exports window.App.watchFields. Loads before all three.
(function () {
  "use strict";
  const App = window.App = window.App || {};
  const WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];

  function capitalize(text) {
    const value = String(text || "");
    return value.charAt(0).toUpperCase() + value.slice(1);
  }

  function browserTimezone() {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    } catch (_) {
      return "UTC";
    }
  }

  // What the clocks of a zone show now, in winter and in summer. Vienna's are Berlin's.
  function clocks(timeZone) {
    const year = new Date().getUTCFullYear();
    return [Date.now(), Date.UTC(year, 0, 1), Date.UTC(year, 6, 1)].map(moment => App.format.dateTime(moment, { timeZone })).join();
  }

  // A watch's time zone is named only when its clocks differ from the
  // reader's, and as a place ("New York time"), never as "America/New_York".
  function timezoneCity(timezone, own = browserTimezone()) {
    const zone = String(timezone || "");
    if (!zone || zone === own || clocks(zone) === clocks(own)) return "";
    if (/^(Etc\/)?(UTC|GMT|Universal|Zulu)$/i.test(zone)) return "UTC";
    return zone.split("/").pop().replace(/_/g, " ");
  }

  // "Weekly on Tuesday at 09:00 (New York time)", already in the reader's
  // language (App.t): one whole sentence per shape, since German says
  // "Jeden Dienstag um 09:00" (docs/i18n.md). The single words go by
  // "watch schedule": the plain "Daily" is the preset.
  const SCHEDULES = {
    daily: { alone: "Daily", at: "Daily at {time}" },
    weekly: { alone: "Weekly", at: "Weekly at {time}", on: "Weekly on {weekday}", onAt: "Weekly on {weekday} at {time}" },
    weekdays: { alone: "Weekdays", at: "Weekdays at {time}" },
    monthly: { alone: "Monthly", at: "Monthly at {time}", on: "Monthly on day {date}", onAt: "Monthly on day {date} at {time}" }
  };

  // The day of a one-time task, which is a date and no moment: noon keeps it
  // out of every time zone's way.
  function runDay(value) {
    const [year, month, day] = String(value || "").split("-").map(Number);
    return year && month && day ? App.format.date(new Date(year, month - 1, day, 12), { weekday: true }) : "";
  }

  function scheduleLabel(watch, { own } = {}) {
    if (watch?.interval === "once") {
      return named(App.t("{day} at {time}", { day: runDay(watch.run_date), time: watch.run_time || "" }, "watch schedule"), watch, own);
    }
    // Only the user's own plan has this one (plan-tasks.js).
    if (watch?.interval === "days") return named(App.t("Every {n} days at {time}", { n: watch.run_every, time: watch.run_time || "" }), watch, own);
    const interval = ["daily", "weekdays", "monthly"].includes(watch?.interval) ? watch.interval : "weekly";
    const words = SCHEDULES[interval];
    const weekday = interval === "weekly" && WEEKDAYS.includes(watch?.run_weekday) ? App.t(capitalize(watch.run_weekday)) : "";
    const date = interval === "monthly" ? watch?.run_day || 0 : 0;
    const time = watch?.run_time || "";
    const key = weekday || date ? (time ? words.onAt : words.on) : (time ? words.at : words.alone);
    return named(App.t(key, { weekday, date, time }, "watch schedule"), watch, own);
  }

  function named(text, watch, own) {
    const city = timezoneCity(watch?.timezone, own);
    if (!city) return text;
    return city === "UTC" ? text + " (UTC)" : App.t("{schedule} ({city} time)", { schedule: text, city }, "watch schedule");
  }

  // The short word for each interval (one "watch schedule" context: German
  // "Täglich", not the preset's "Alltag").
  const INTERVALS = { once: "Once", hourly: "Hourly", every_6_hours: "6 hours", daily: "Daily", days: "{n} days", weekdays: "Weekdays", weekly: "Weekly", monthly: "Monthly" };
  const intervalLabel = (value, n = 2) => (INTERVALS[value] ? App.t(INTERVALS[value], { n }, "watch schedule") : "");
  const weekdayToday = (now = new Date()) => WEEKDAYS[(now.getDay() + 6) % 7];

  // Why a one-time task has no result, by its `ended` (agent_watches.py).
  const UNRUN = { failed: "It started but did not finish.", allowance: "It did not finish: the day’s allowance was used up.", google_data: "Its chat now holds Google information, so it no longer runs on a schedule." };
  const unrunLine = ended => App.t(UNRUN[ended] || "It could not start at its time.");

  App.watchFields = { scheduleLabel, unrunLine, intervalLabel, weekdayToday };
})();
