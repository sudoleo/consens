/** A computer with tasks at set times whose clock the test moves. */
import { randomBytes } from "node:crypto";

import { granted, until } from "./helpers.mjs";

export const HOUR = 3600_000;
export const MORNING = Date.parse("2026-03-02T08:00:00+01:00");
export const local = (text) => new Date(text).getTime();
export const OPUS = { model_id: "plan:claude:opus", reasoning_effort: "default" };
export const daily = { every: "daily", time: "08:00" };

/** The signatures go by the real one. */
export async function planner(t, options = {}) {
  const time = { now: MORNING - HOUR };
  const setup = await granted(t, { hosts: { planned: { now: () => time.now, again: 0 } }, ...options });
  const { app, server, browser } = setup;
  const { clock } = app;
  clock.now = () => time.now;
  clock.seen.at = time.now;
  const plan = (body = {}, how = {}) => {
    const { by = browser, id = randomBytes(16).toString("hex") } = how;
    return by.send(server, "POST /planned", { id, text: "hi there", when: daily, project: { id: "", access: "own" }, ...OPUS, ...body });
  };
  const list = async () => (await server.ask("GET", "/planned")).json.tasks;
  const only = async () => (await list())[0];
  const go = (at) => { time.now = typeof at === "number" ? at : local(at); clock.check(); };
  const change = (id, body, by = browser) => by.send(server, `PATCH /planned/${id}`, body);
  const settled = (state) => until(async () => { const task = await only(); return task.runs[0]?.state === state && task; });
  return { ...setup, time, plan, list, only, go, change, settled };
}
