import { yes } from "./pair.mjs";
import { say } from "./text.mjs";

/** Only a failure before a window became visible can hand its question to the terminal. */
export class PairQuestions {
  constructor({ open, lang, ask, print, signal, decline }) {
    Object.assign(this, { open, lang, ask, print, signal, decline });
  }

  words(key, values) { return say("pair." + key, this.lang, values); }

  question(step) {
    const button = (id, label = id, detail) => ({ id, label: this.words(label), ...(detail && { detail: this.words(detail) }) });
    const cancel = button("cancel");
    if (step === "all") return {
      title: this.words("full"), text: this.words("full_text"),
      hint: this.words(process.platform === "win32" ? "full_windows" : "full_help"),
      buttons: [{ id: "allow", label: say("window.confirm_all", this.lang) }, cancel],
    };
    if (step === "access") return {
      title: this.words("limit"), text: this.words("later"),
      buttons: ["own", "folder", "all"].map(id => button(id, id, id + "_detail")).concat(cancel),
    };
    const { account, previous, name, number } = this;
    const label = previous ? (number ? "replace_match" : "replace") : (number ? "match" : "connect");
    return {
      title: this.words(previous ? "change" : number ? "check" : "mine"),
      account, previous: previous && this.words("from", { previous }),
      text: this.words(previous ? "warning" : "plans"),
      name: name && this.words("for_browser", { name }), number, compare: number && this.words("compare"),
      buttons: [button("connect", label), ...(number ? [button("mismatch")] : []), cancel],
    };
  }

  async show(step) {
    if (!this.open || this.signal.aborted) return null;
    const answer = await this.open(this.question(step), { signal: this.signal, ready: () => {
      if (!this.shown) this.print(this.words("next"));
      this.shown = true;
      return this.report(step ? step + "_window" : "window");
    } });
    if (this.signal.aborted) return "cancel";
    if (answer === null) {
      this.open = null;
      this.print(this.words("here"));
    }
    return answer;
  }

  async prompt(step, key, values) {
    await this.report(step);
    return this.signal.aborted ? null : this.ask(say(key, this.lang, values));
  }

  async confirm(account, name, { previous, number, report, seconds }) {
    Object.assign(this, { account, name, previous, number, report });
    this.timeout = AbortSignal.timeout(Math.ceil(1000 * (Number.isFinite(seconds) ? Math.min(600, Math.max(0, seconds)) : 600)));
    this.signal = AbortSignal.any([this.signal, this.timeout]);
    const answer = await this.show("");
    if (answer === "connect") return true;
    if (answer === null) {
      const own = await this.prompt("terminal", previous ? "pair.switch" : "pair.confirm", { account, previous });
      if (!yes(own)) return this.decline("pair.declined");
      if (!number || yes(await this.prompt("number", "pair.browser", { name, number }))) return true;
      return this.decline("pair.browser_no");
    }
    return this.decline(answer === "mismatch" ? "pair.browser_no" : "pair.cancelled");
  }

  async choose() {
    const level = await this.show("access");
    if (level === null) {
      const answer = await this.prompt("access_terminal", "access.first");
      if (answer === null) return "";
      if (answer.trim() !== "1") return answer.trim() === "2" ? "folder" : "own";
    } else if (level !== "all") return ["folder", "own"].includes(level) ? level : "";
    const confirmation = await this.show("all");
    const allowed = confirmation === null ? yes(await this.prompt("all_terminal", "access.confirm_all")) : confirmation === "allow";
    return allowed ? "all" : "";
  }
}
