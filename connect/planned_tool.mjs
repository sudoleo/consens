/**
 * The tool with which the AI of a chat prepares a task that runs at set times
 * (planned.mjs), when the person asks for one. It writes a proposal into the
 * turn and nothing else: the page shows it as a card, and the task exists once
 * the person confirms that with a signed click.
 *
 * Only an answer to the person's own message has it, in a chat that stays and
 * on a page that can show the card (`schedules` with the message).
 */
import { MOST_PLANNED, TASK_CHARS, nextTime, readWhen } from "./planned.mjs";
import { zoneNow } from "./clock.mjs";

export const NAME = "prepare_schedule";
const QUIET = "nothing_new";
const DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
const LONGEST_IN = 366 * 24 * 60;
const refused = (reason) => ({ parts: [reason], failed: true });
/** A model knows the day and not the time, so what it is told of one names both. */
const told = (at) => new Date(at).toLocaleString("en-GB", { timeZone: zoneNow(), weekday: "long", day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" });

/** The words of the tool in the form planned.mjs keeps, or null. */
function whenOf({ repeat, time, day, in_minutes: minutes }) {
  if (repeat === "once" && minutes !== undefined) {
    return Number.isInteger(minutes) && minutes > 0 && minutes <= LONGEST_IN ? readWhen({ every: "once", at: new Date(Date.now() + minutes * 60_000).toISOString() }) : null;
  }
  if (repeat === "once") {
    const [, year, month, date] = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day || "") || [];
    const [, hour, minute] = /^(\d{2}):(\d{2})$/.exec(time || "") || [];
    if (!year || !hour) return null;
    const at = new Date(Number(year), Number(month) - 1, Number(date), Number(hour), Number(minute));
    return at.getDate() === Number(date) ? readWhen({ every: "once", at: at.toISOString() }) : null;
  }
  return readWhen({ every: repeat, time, day: repeat === "weekly" ? DAYS.indexOf(String(day).toLowerCase()) + 1 : Number(day) });
}

export class PlannedTool {
  constructor(runs, planned) {
    Object.assign(this, { runs, planned });
  }

  runOf(entry) {
    return [...this.runs.running.values()].find((one) => one.entry === entry);
  }

  /** The program behind an answer keeps the list it began with, so the tool is there in every chat it could be used in and says no itself. */
  tools(entry) {
    const chat = this.runs.store.get(entry.chat);
    if (!chat || chat.temporary || chat.side_of) return [];
    // Its program begins with the run (planned.mjs `begin`), so nothing stays here for a later message.
    const quiet = this.runs.running.get(entry.chat)?.planned?.quiet ? [{
      name: QUIET,
      description: "Says that this run brought nothing new compared with the runs before, as the answer tells it. The person is then not notified. They can still read the answer in the chat. When you are not sure, do not call it.",
      inputSchema: { type: "object", additionalProperties: false, properties: {} },
      annotations: { title: "Nothing new", readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    }] : [];
    return [...quiet, {
      name: NAME,
      description: `Prepares a task that this computer runs by itself at set times with the model of this chat, as a new message in this chat. For when the person asks for that. It creates nothing: they see a card under your answer with the text and the times and start it there, or not. Times are in this computer's time zone (${zoneNow()}). A run starts only while the computer is on and awake. A run has the access of this chat; what needs the person's yes then waits for it.`,
      inputSchema: {
        type: "object", additionalProperties: false, required: ["task", "repeat"],
        properties: {
          task: { type: "string", description: "The message that is sent each time, complete in itself. It stands in the chat as the person's own words to you." },
          repeat: { type: "string", enum: ["once", "hourly", "every_6_hours", "daily", "weekdays", "weekly", "monthly"] },
          time: { type: "string", description: "HH:MM, 24 hours. The time the person named, to the minute: this computer runs it alone, so there are no others to avoid. Not for hourly and every_6_hours." },
          day: { type: "string", description: "once: the date as YYYY-MM-DD. weekly: the weekday in English. monthly: the day of the month, 1 to 31." },
          in_minutes: { type: "integer", minimum: 1, maximum: LONGEST_IN, description: "once: so many minutes from now, in place of day and time." },
        },
      },
      annotations: { title: "Prepare a schedule", readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    }];
  }

  call(entry, name, { task, ...said } = {}, gone) {
    const run = this.runOf(entry);
    if (!run || run.over || run.stopping || gone.aborted) return refused("No answer is running in this chat.");
    this.runs.underWay(run);
    run.came = true;
    if (name === QUIET) {
      if (!run.planned?.quiet) return refused("The person hears of this answer in any case.");
      run.nothing = true;
      return { parts: ["Noted. The person is not notified of this run."] };
    }
    if (run.planned) return refused("This answer was itself begun by a schedule. The person can change it on the page Scheduled.");
    if (!run.schedules) return refused("The person's page cannot show this here. They can set it up on the page Scheduled.");
    const text = typeof task === "string" ? task.trim() : "";
    const when = whenOf(said);
    if (!text || text.length > TASK_CHARS) return refused(`task has to have 1 to ${TASK_CHARS} characters.`);
    if (!when) return refused("These times cannot be read. See the description of repeat, time, day and in_minutes.");
    const now = Date.now();
    const next = nextTime(when, now);
    if (next === null) return refused(`This time is over. It is ${told(now)} here now.`);
    if (this.planned.tasks.size >= MOST_PLANNED) return refused(`There are ${MOST_PLANNED} tasks already, which is the most. One has to be deleted first.`);
    const { model_id, reasoning_effort } = run.turn.agent_settings;
    run.turn.agent_schedule = { text, when, model_id, reasoning_effort, zone: zoneNow() };
    run.writer.prepared();
    return { parts: [`The card is prepared and stands under your answer when it ends. Nothing runs yet: the person decides. ${when.every === "once" ? "It would run" : "The first run would be"} on ${told(next)}; it is ${told(now)} now.`] };
  }
}
