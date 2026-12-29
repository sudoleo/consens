/** How cron and RRULE are told, and when they are due next. */
process.env.TZ = "Europe/Berlin";
const [{ default: assert }, { default: test }, { cron, describe, offsetOf, readCron, rrule }] = await Promise.all([
  import("node:assert/strict"), import("node:test"), import("../../connect/rhythm.mjs"),
]);

const NOW = Date.parse("2026-12-24T12:00:00+01:00");
const at = (value) => value && new Date(value).toISOString();
const told = (rhythm) => [rhythm.every, rhythm.n, rhythm.times.join(" "), rhythm.days.join(""), rhythm.dates.join(" ")].join("|");

test("cron is told as a person would, with its next run", () => {
  for (const [text, words, next] of [
    ["15 7 * * *", "day|1|07:15||", "2026-12-25T06:15:00.000Z"],
    ["0 9 */3 * *", "day|3|09:00||", "2026-12-25T08:00:00.000Z"],
    ["0 7 * * 5", "week|1|07:00|5|", "2026-12-25T06:00:00.000Z"],
    ["30 8 * * 1-5", "week|1|08:30|12345|", "2026-12-25T07:30:00.000Z"],
    ["0 9 * * 0", "week|1|09:00|7|", "2026-12-27T08:00:00.000Z"],
    ["0 9 * * 7", "week|1|09:00|7|", "2026-12-27T08:00:00.000Z"],
    ["0 9 * * MON,wed", "week|1|09:00|13|", "2026-12-28T08:00:00.000Z"],
    ["0 9,18 * * *", "day|1|09:00 18:00||", "2026-12-24T17:00:00.000Z"],
    ["5 * * * *", "hour|1|:05||", "2026-12-24T11:05:00.000Z"],
    ["0 */2 * * *", "hour|2|:00||", "2026-12-24T13:00:00.000Z"],
    ["*/15 * * * *", "minute|15|||", "2026-12-24T11:15:00.000Z"],
    ["0 8 1 * *", "month|1|08:00||1", "2027-01-01T07:00:00.000Z"],
    ["0 8 1 jan *", "other|1|||", "2027-01-01T07:00:00.000Z"],
    ["0 8 13 * 5", "other|1|||", "2026-12-25T07:00:00.000Z"],
    ["0 8 29 2 *", "other|1|||", "2028-02-29T07:00:00.000Z"],
    ["0 8 31 2 *", "other|1|||", null],
  ]) {
    const { rhythm, next: due } = cron(text, { now: NOW });
    assert.deepEqual([told(rhythm), at(due)], [words, next], text);
  }
});

test("what is no cron is none", () => {
  for (const text of ["", null, "0 9 * *", "60 9 * * *", "0 24 * * *", "0 9 * * 8", "0 9 5-1 * *", "a b c d e", "*/0 * * * *", "@daily"]) assert.deepEqual(cron(text, { now: NOW }), { rhythm: describe({ months: [] }), next: null, rule: null }, String(text));
  assert.equal(readCron("0 9 * * *").days.length, 0);
});

test("a cron of another time zone is told by this computer's clock", () => {
  assert.equal(offsetOf("Europe/Berlin", NOW), 60);
  assert.ok(Number.isNaN(offsetOf("Mars/Base", NOW)));
  const from = (text, zone) => { const { rhythm, next } = cron(text, { now: NOW, zone }); return `${told(rhythm)} ${at(next)}`; };
  assert.equal(from("0 7 * * *", "UTC"), "day|1|08:00|| 2026-12-25T07:00:00.000Z");
  assert.equal(from("30 23 * * 5", "UTC"), "week|1|00:30|6| 2026-12-25T23:30:00.000Z", "after midnight here it is the next day");
  assert.equal(from("CRON_TZ=America/New_York 0 9 * * 1-5", "UTC"), "week|1|15:00|12345| 2026-12-24T14:00:00.000Z");
  assert.equal(from("CRON_TZ=Europe/Berlin 0 9 1 * *", "UTC"), "month|1|09:00||1 2027-01-01T08:00:00.000Z");
  assert.equal(from("0 * * * *", "Asia/Kolkata"), "hour|1|:30|| 2026-12-24T11:30:00.000Z");
  assert.equal(from("30 23 1 * *", "UTC"), "other|1||| null", "the first of the month is not the first here");
  assert.equal(from("CRON_TZ=Mars/Base 0 9 * * *", "UTC"), "other|1||| null");
});

test("a foreign schedule previews the next occurrence across clock changes without offering a shifted copy", () => {
  for (const [after, next, display] of [
    ["2027-03-27", "2027-03-28T07:00:00.000Z", "09:00"],
    ["2027-10-30", "2027-10-31T07:00:00.000Z", "08:00"],
  ]) {
    const { rule, rhythm, next: due } = cron("0 7 * * *", { now: Date.parse(`${after}T12:00Z`), zone: "UTC" });
    assert.deepEqual([at(due), rhythm.times[0], rule], [next, display, null]);
  }
  assert.equal(cron("0 7 * * *", { now: NOW, zone: "UTC" }).rule, null);
  assert.deepEqual(cron("0 7 * * *", { now: NOW, zone: "Europe/Berlin" }).rule, readCron("0 7 * * *"));
});

test("a foreign clock shows only real times and counts a repeated hour once", () => {
  const due = (text, after) => at(cron(text, { now: Date.parse(after), zone: "America/New_York" }).next);
  assert.equal(due("30 2 * * *", "2026-03-07T22:00Z"), "2026-03-09T06:30:00.000Z");
  assert.equal(due("30 2,3 * * *", "2026-03-07T22:00Z"), "2026-03-08T07:30:00.000Z");
  assert.equal(due("30 1 * * *", "2026-11-01T04:30Z"), "2026-11-01T05:30:00.000Z");
  assert.equal(due("30 1 * * *", "2026-11-01T06:15Z"), "2026-11-02T06:30:00.000Z");
});

test("an RRULE is told the same way", () => {
  for (const [text, words, next] of [
    ["RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=9;BYMINUTE=0", "week|1|09:00|12345|", "2026-12-25T08:00:00.000Z"],
    ["FREQ=DAILY;BYHOUR=18;BYMINUTE=30", "day|1|18:30||", "2026-12-24T17:30:00.000Z"],
    ["DTSTART:20261201T090000\nRRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO;BYHOUR=9;BYMINUTE=0", "week|2|09:00|1|", null],
    ["FREQ=HOURLY;INTERVAL=6;BYMINUTE=0", "hour|6|:00||", null],
    ["FREQ=MINUTELY;INTERVAL=30", "minute|30|||", null],
    ["FREQ=MONTHLY;BYMONTHDAY=1;BYHOUR=8;BYMINUTE=0", "month|1|08:00||1", "2027-01-01T07:00:00.000Z"],
    ["FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR,SA,SU;BYHOUR=7", "day|1|07:00||", "2026-12-25T06:00:00.000Z"],
    ["FREQ=DAILY", "day|1|||", null],
    ["FREQ=DAILY;COUNT=1;BYHOUR=8", "once|1|||", null],
    ["FREQ=YEARLY", "other|1|||", null], ["FREQ=MONTHLY;BYDAY=1MO", "other|1|||", null], ["nonsense", "other|1|||", null], [undefined, "other|1|||", null],
  ]) {
    const { rhythm, next: due } = rrule(text, { now: NOW });
    assert.deepEqual([told(rhythm), at(due)], [words, next], String(text));
  }
});

test("the clock change moves no run", () => {
  // The last Sunday of March 2027: 02:00 becomes 03:00.
  assert.equal(at(cron("0 7 * * *", { now: Date.parse("2027-03-27T12:00:00+01:00") }).next), "2027-03-28T05:00:00.000Z");
});
