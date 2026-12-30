/**
 * The tool with which the AI of a chat sees what the person's own plans have
 * left, so that it can plan work and say what is possible. It only reads. What
 * a provider has not told is called unknown, and no account is named: the AI
 * needs neither an address nor who pays.
 */
import { GOALS, clockOf } from "./balance.mjs";

export const NAME = "plan_limits";
/** A provider that does not answer in time leaves the last known state. */
const PATIENCE = 4000;

export class LimitsTool {
  constructor(runs, providers, { patience = PATIENCE, now = Date.now } = {}) {
    Object.assign(this, { runs, providers, patience, now });
  }

  tools() {
    return [{
      name: NAME,
      description: "Shows what is left of the person's own plans on this computer: for each plan the share left in its window of 5 hours and in its week, when each is refilled, how old that value is, how many answers are at work with it, and its models with the levels of thinking they offer. Look here before you hand out several tasks or long work, or when the person asks what their plans still have. It changes nothing and uses nothing up.",
      inputSchema: { type: "object", additionalProperties: false, required: [], properties: {} },
      annotations: { title: "What the plans have left", readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    }];
  }

  async call(entry, _name, _input, gone) {
    const run = [...this.runs.running.values()].find((one) => one.entry === entry);
    if (!run || run.over || run.stopping || gone.aborted) return { parts: ["No answer is running in this chat."], failed: true };
    this.runs.underWay(run);
    run.came = true;
    let timer;
    await Promise.race([this.providers.askUsage(), new Promise((resolve) => { timer = setTimeout(resolve, this.patience); })]);
    clearTimeout(timer);
    if (this.runs.balancer.on) this.runs.balancer.informed(run);
    return { parts: [this.told(run)] };
  }

  told(run) {
    const { place, timezone, turn } = run, { balancer } = this.runs, now = this.now();
    return [
      `It is ${clockOf(now, timezone)} for the person. This chat works with ${turn.agent_settings.selection.model_id}.`, balancer.facts(place.access, timezone, this.runs.freeIn(run)),
      balancer.on && !balancer.pledge(run.provider)
        ? "The person balances their plans, but left the account of this chat out: its work stays with its own plan, unless they name a model with @."
        : balancer.on
        ? `The person wants you to balance these plans when you hand over work: choose \`model\` for each task and say why in \`reason\`. A model they named themselves holds.\n\n${GOALS}`
        : "Work goes to the plan of the model you name, without one to the plan of this chat. Moving work to another plan is for the person to want.",
    ].join("\n\n");
  }
}
