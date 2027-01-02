import { yes } from "./pair.mjs";
import { visible } from "./proof.mjs";
import { say } from "./text.mjs";

/** Only a failure before a window became visible can hand its question to the terminal. */
export class PairQuestions {
  constructor(options) {
    Object.assign(this, options);
  }

  words(key, values) { return say("pair." + key, this.lang, values); }

  /** What the switch ends besides answers, as the worker reported it. */
  get ends() {
    const { projects = [], more = 0, viewing } = this.ending || {};
    const names = projects.slice(0, 3).map(name => visible([...name].slice(0, 40).join("")).replace(/\s+/g, " "));
    const rest = more + projects.length - names.length;
    const what = [names.length && say("status.waits.projects", this.lang, { names: names.join(", ") + (rest ? ` +${rest}` : "") }),
      viewing && say("status.waits.viewing", this.lang)].filter(Boolean);
    return what.length ? this.words("ends", { what: what.join(", ") }) : "";
  }

  question(step, level) {
    const button = (id, label = id, detail) => ({ id, label: this.words(label), ...(detail && { detail: this.words(detail) }) });
    const cancel = button("cancel");
    if (step === "restrict") return {
      title: this.words("restrict_title", { level: say("level." + level, this.lang) }),
      account: this.account, text: this.words("restrict_text"), buttons: [button("restrict"), cancel],
    };
    const hint = this.changing ? (step === "access" && this.running ? this.words("interrupt") : "") : this.words("later");
    if (step === "all" || step === "auto") return {
      title: this.words(step === "auto" ? "auto_title" : "full"),
      text: this.words(step === "auto" ? "auto_text" : "full_text"),
      account: this.account, hint: [this.words("settings"), hint].filter(Boolean).join(" "),
      buttons: [{ id: "allow", label: step === "auto" ? this.words("turn_on") : say("window.confirm_all", this.lang) }, cancel],
    };
    const levels = ["own", "folder", ...(this.changing && this.most === "folder" && !this.auto ? ["auto"] : []), "all"];
    if (step === "access") return {
      title: this.words("limit"), account: this.account, hint, current: this.changing && this.most
        ? this.words("current", { level: say("level." + this.most, this.lang) }) + (this.auto ? " · " + this.words("auto_name") : "") : "",
      ...(this.folders?.length && { text: this.words("folders"), folders: this.folders }),
      buttons: levels.map(id => id === "folder" && this.auto && this.most === "folder"
        ? button("folder", "turn_off", "turn_off_detail") : button(id, id, id + "_detail")).concat(cancel),
    };
    const { account, previous, name, number } = this;
    const label = previous ? (number ? "replace_match" : "replace") : (number ? "match" : "connect");
    return {
      title: this.words(previous ? "change" : number ? "check" : "mine"),
      account: previous ? this.words("new_account", { account }) : account, previous: previous && this.words("from", { previous }),
      text: previous ? [this.words("warning"), this.ends].filter(Boolean).join(" ") : this.words("plans"),
      name: name && this.words("for_browser", { name }), number, compare: number && this.words("compare"),
      buttons: [button("connect", label), cancel],
    };
  }

  async show(step, level) {
    if (this.signal.aborted) return "cancel";
    if (!this.open) return this.changing ? "cancel" : null;
    const answer = await this.open(this.question(step, level), { dir: this.dir, changing: this.changing, signal: this.signal, ready: () => {
      if (!this.shown) this.print(this.words("next"));
      this.shown = true;
      return this.report(step ? step + "_window" : "window");
    } });
    if (this.signal.aborted) return "cancel";
    if (this.changing && (answer === null || answer === "away" || answer === "failed")) {
      this.failure = answer || "failed";
      return "cancel";
    }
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
      if (previous && this.ends) this.print(this.ends);
      const own = await this.prompt("terminal", previous ? "pair.switch" : "pair.confirm", { account, previous });
      if (!yes(own)) return this.decline("pair.declined");
      if (!number || yes(await this.prompt("number", "pair.browser", { name, number }))) return true;
      return this.decline("pair.browser_no");
    }
    return this.decline(answer === "mismatch" ? "pair.browser_no" : "pair.cancelled");
  }

  async choose(folders = []) {
    this.folders = folders.map(path => visible(path).replaceAll("\n", "\\n").replaceAll("\t", "\\t"));
    const level = await this.show("access");
    if (level === null) {
      this.print(this.account);
      if (this.folders.length) this.print([this.words("folders"), ...this.folders].join("\n"));
      const answer = await this.prompt("access_terminal", "access.first");
      if (answer === null) return "";
      if (answer.trim() !== "1") return answer.trim() === "2" ? "folder" : "own";
    } else if (level === "auto" && this.changing && this.most === "folder") {
      return await this.show("auto") === "allow" ? "auto" : "";
    } else if (level !== "all") return ["folder", "own"].includes(level) ? level : "";
    const confirmation = await this.show("all");
    if (confirmation === null) this.print(this.account);
    const allowed = confirmation === null ? yes(await this.prompt("all_terminal", "access.confirm_all")) : confirmation === "allow";
    return allowed ? "all" : "";
  }
}
