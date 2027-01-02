/** The program itself: chats, provider programs and the line to consens, put together. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { Access, Refusal } from "./access.mjs";
import { Doctor } from "./repair.mjs";
import { Api } from "./api.mjs";
import { Awake } from "./awake.mjs";
import { Browser } from "./browser.mjs";
import { Checks } from "./checks.mjs";
import { Changes } from "./changes.mjs";
import { ChatTools } from "./chats_tool.mjs";
import { CheckFixer } from "./check_fixer.mjs";
import { Clock } from "./clock.mjs";
import { Coordination } from "./coordinate.mjs";
import { Balancer } from "./balancer.mjs";
import { Easy } from "./easy.mjs";
import { Fast } from "./fast.mjs";
import { Extras } from "./extras.mjs";
import { Gate } from "./gate.mjs";
import { FolderName } from "./folder_name.mjs";
import { Hosting } from "./hosting.mjs";
import { Link } from "./link.mjs";
import { loginThrough } from "./logins.mjs";
import { LiveRuns } from "./live.mjs";
import { Later } from "./later.mjs";
import { LimitsTool } from "./limits_tool.mjs";
import { Letters } from "./letters.mjs";
import { Looks } from "./looks.mjs";
import { Computer } from "./computer.mjs";
import { ComputerLeave } from "./computer_leave.mjs";
import { ComputerTools } from "./computer_tool.mjs";
import { Simulators } from "./simulator.mjs";
import { SimulatorTools } from "./simulator_tool.mjs";
import { Lookup } from "./lookup.mjs";
import { Handbook } from "./handbook.mjs";
import { ConsensChats } from "./consens_chats.mjs";
import { Memory } from "./memory.mjs";
import { Mender } from "./mend.mjs";
import { Naming } from "./naming.mjs";
import { Next } from "./next.mjs";
import { Cloud } from "./cloud.mjs";
import { Pictures } from "./pictures.mjs";
import { Planned } from "./planned.mjs";
import { FolderTool } from "./folder_tool.mjs";
import { AccessTool } from "./access_tool.mjs";
import { PlannedTool } from "./planned_tool.mjs";
import { besides, decideHere, shownHold } from "./person.mjs";
import { connectedAs } from "./pair.mjs";
import { dropTmp, freshTmp, leftTmp, locked, privateDir, sweepUnfinished, writeJson } from "./paths.mjs";
import { samePath } from "./places.mjs";
import { endStrays } from "./process.mjs";
import { Copies } from "./project.mjs";
import { ProjectTools } from "./projects_tool.mjs";
import { plainText } from "./proof.mjs";
import { PROVIDERS } from "./providers/catalog.mjs";
import { Providers } from "./providers/index.mjs";
import { Reviews } from "./review.mjs";
import { Gauges } from "./gauges.mjs";
import { Load } from "./load.mjs";
import { Relief } from "./relief.mjs";
import { mayStayWarm } from "./resources.mjs";
import { Running } from "./running.mjs";
import { Pulls } from "./pulls.mjs";
import { Repository } from "./repository.mjs";
import { Runs, UNLINKED_LIMIT } from "./runs.mjs";
import { Search } from "./search.mjs";
import { Setups } from "./setup.mjs";
import { ShowTool } from "./show_tool.mjs";
import { TellTool } from "./tell_tool.mjs";
import { Schedules } from "./schedules.mjs";
import { ChatStore } from "./store.mjs";
import { Spent, forgetHistory } from "./spent.mjs";
import { Growth } from "./growth.mjs";
import { Strain } from "./strain.mjs";
import { waits } from "./tasks.mjs";
import { VERSION } from "./version.mjs";
import { Views } from "./view.mjs";
import { Windows } from "./window.mjs";

const CLEAN_EVERY = 10 * 60_000;
/** Takes a thread each time, and what it clears away is a day old. */
const SWEEP_EVERY = 60 * 60_000;
/** Of what an update waits for, so many are named. */
const NAMED = 5;
const LAST_WAIT = 4000;
/** So much later than due, or before the last time, the computer slept or its clock was set. */
const SLEPT = 15_000;
export const PLATFORM = { darwin: "mac", win32: "windows" }[process.platform] || "linux";

const openAccess = (paths, device, more = {}) => new Access({
  file: path.join(device.dir, "access.json"), device: device.id, own: [paths.home, paths.files], replaced: () => !connectedAs(paths, device), ...more,
});

/** What the chats of `device`'s account may do here. Takes the lock of the device, so never call it where that is held. */
export function accessOf(paths, device, more = {}) {
  const access = openAccess(paths, device, more);
  // Connected, and cut off before the file knew of it. Nothing of what the connection before was allowed counts, and nobody is locked out.
  try {
    if (!access.connected) whileConnected(paths, device, () => { if (!access.connected) access.begin("", null); });
  } catch { /* Then it grants nothing until the next start. */ }
  return access;
}

/** Does `work` only while `device` is the connection this computer has, and nobody can change that meanwhile. Returns whether it did. */
function whileConnected(paths, device, work) {
  return locked(paths.device, () => {
    if (!connectedAs(paths, device)) return false;
    work();
    return true;
  });
}

/** Pairing succeeds only with the choice for this connection, including the second confirmation for full access. */
export function beginAccess(paths, device, level, browser, consent = 0) {
  if (level === "all" && consent !== 2) return false;
  return whileConnected(paths, device, () => openAccess(paths, device).begin(level, browser, consent));
}

export class App {
  /**
   * `device` = {base, token, name, dir}: where consens is, what identifies
   * this computer there, and the folder of this account's chats. `naming`:
   * whether chats get a name from the plan (naming.mjs), `suggesting` whether
   * the plan is asked what the person may write next (next.mjs).
   */
  constructor({ paths, device, drivers, log = () => {}, awake = new Awake({ log }), onWelcome = () => {}, onBye = () => {}, onChange = () => {}, link = {}, unlinkedLimit = UNLINKED_LIMIT, terminal = true, windows = false, home, hosts = {}, later = {}, letters = {}, openPage = null, fixer = {}, strain = {}, relief = {}, naming = true, suggesting = true, ownName = null, balancing = {} }) {
    Object.assign(this, { paths, device, log, onWelcome, onBye, onChange, unlinkedLimit, copies: path.join(device.dir, "copies") });
    sweepUnfinished(paths.home, [paths.status, paths.usage, paths.spent, paths.spentOwn].map((file) => path.basename(file)));
    sweepUnfinished(device.dir);
    sweepUnfinished(path.join(device.dir, "backups"));
    let tmp;
    this.store = new ChatStore(privateDir(device.dir), { log });
    this.live = new LiveRuns();
    this.clock = new Clock({ file: path.join(device.dir, "clock.json"), log });
    this.access = accessOf(paths, device, { home, onChange: () => { this.windows?.look(); this.onChange(); }, onLess: () => this.enforce() });
    this.extras = new Extras({ access: this.access, paths, log, logins: {
      openPage,
      enter: loginThrough({ drivers, model: (id) => this.providers.states[id].models?.[0]?.id, tmp: () => { tmp ||= freshTmp(paths); return tmp; } }),
      ...hosts.logins,
    } });
    this.changes = new Changes({ dir: paths.changes, home: this.access.home, kept: (chat) => this.store.path(chat, "changes"), undo: (chat) => this.store.path(chat, "undo"), log });
    this.lookup = new Lookup({ home: this.access.home, log });
    this.providers = new Providers({ drivers, paths, scope: device.key, log,
      busy: () => this.chatGPTBusy(), switched: () => this.runs.closeWarm(),
      session: (id, owner) => this.runs.session(id, owner), onChange: () => this.changed() });
    this.runs = new Runs({
      store: this.store, live: this.live, drivers, files: paths.files, tmp: () => { tmp ||= freshTmp(paths); return tmp; }, log, awake: () => awake.hold(),
      access: this.access, extras: this.extras, changes: this.changes, profile: () => this.profile(), commands: (id, access) => this.providers.commands(id, access), refused: (id, model) => this.providers.refusal(id, model), freeAgain: (id, said) => this.providers.freeAgain(id, said),
      offers: () => this.providers.offers(), limited: (id, refusedAt, manual) => this.providers.helperLimited(id, refusedAt, manual), label: (id, model) => this.providers.label(id, model),
      onOutcome: (id, result, since) => this.providers.outcome(id, result, since), onLimits: (id, windows) => this.providers.report(id, windows), onChange: () => {
        this.onChange();
        const busy = this.chatGPTBusy();
        if (busy !== this.lastBusy) {
          this.lastBusy = busy;
          this.link?.announce();
        }
      },
      copies: (repository) => new Copies({ dir: this.copies, files: paths.files, repository, log }),
      send: (message) => this.link.send(message),
    });
    this.running = new Running({
      file: path.join(device.dir, "running.json"), tmp: () => { tmp ||= freshTmp(paths); return tmp; }, busy: (chat) => this.runs.of(chat).length > 0, log, home: this.access.home, ...hosts,
    });
    this.setups = this.runs.setups = this.runs.projects.setups = new Setups({
      file: path.join(device.dir, "setups.json"), tmp: () => { tmp ||= freshTmp(paths); return tmp; }, search: () => this.running.search(), connection: () => this.access.device, log, ...hosts.setups,
    });
    this.views = new Views({ running: this.running, url: `${device.base.replace(/^http/, "ws")}/connect/view`, token: device.token, awake: () => awake.hold(), log, ...hosts.views });
    this.hosting = new Hosting({ runs: this.runs, running: this.running, views: this.views, access: this.access });
    this.names = new FolderName({ runs: this.runs, running: this.running });
    const projects = new ProjectTools(this.runs, this.running);
    this.runs.toolbox.parts.push(projects);
    this.easy = this.runs.easy = new Easy({ file: path.join(device.dir, "easy.json"), log });
    this.fast = new Fast({ file: path.join(device.dir, "fast.json") });
    if (drivers.chatgpt) drivers.chatgpt.fast = () => this.fast.on;
    this.strain = new Strain({ busy: () => this.occupied, log, onLook: () => this.relief.look(), always: () => this.easy.on, ...strain });
    this.growth = new Growth({ copies: () => this.runs.projects.copies, tell: (saved) => this.runs.tasks.strained(this.runs.tasks.strain, saved), log });
    this.runs.onBegin = () => this.strain.wake();
    this.running.on("change", () => this.strain.wake());
    this.runs.mayWarm = async () => (!this.strain.level || this.strain.calm) && mayStayWarm();
    this.looks = this.runs.looks = new Looks(this.runs, this.running, new Browser({ tmp: () => { tmp ||= freshTmp(paths); return tmp; }, log, room: () => this.relief.air(), ...hosts.browser }), hosts.looks);
    const phones = path.join(paths.home, "simulator");
    this.simulators = new Simulators({ dir: phones, log, ...hosts.simulators });
    this.load = new Load({ runs: this.runs, running: this.running, looks: this.looks, ...relief });
    this.relief = this.runs.relief = new Relief({ strain: this.strain, easy: this.easy, runs: this.runs, running: this.running, looks: this.looks, simulators: this.simulators, load: this.load, total: os.totalmem(), log, ...relief });
    this.runs.toolbox.parts.push(this.looks);
    this.runs.simulator = new SimulatorTools(this.runs, this.simulators, projects, { dir: phones });
    this.runs.toolbox.parts.push(this.runs.simulator);
    // On the pages of consens the person answers what the AI may do.
    this.computer = new Computer({ dir: paths.computer, desktop: terminal ? 0 : process.ppid, closed: [new URL(device.base).hostname.toLowerCase()], log, ...hosts.computer });
    this.runs.computer = new ComputerTools(this.runs, this.computer, projects, { ownName, leave: new ComputerLeave({ file: path.join(device.dir, "computer.json") }) });
    this.runs.toolbox.parts.push(this.runs.computer);
    this.spent = new Spent({ paths, device, home, allowed: [], current: () => connectedAs(paths, device), strained: () => this.strain.level > 0, log, ...hosts.spent });
    for (const [id, driver] of Object.entries(drivers)) driver.onSpent = (model, parts) => this.spent.note(id, model, parts);
    this.pictures = new Pictures(this.runs, device);
    this.runs.toolbox.parts.push(this.pictures);
    this.cloud = this.runs.consens.cloud = new Cloud(this.runs, device);
    this.runs.toolbox.parts.push(this.cloud);
    this.memory = this.runs.memory = new Memory(this.runs, device);
    this.runs.toolbox.parts.push(this.memory);
    this.handbook = this.runs.handbook = new Handbook(this.runs, device);
    this.runs.toolbox.parts.push(this.handbook);
    this.planned = this.runs.plans = new Planned({
      file: path.join(device.dir, "planned.json"), clock: this.clock, access: this.access, store: this.store, runs: this.runs, providers: this.providers, online: () => this.link.up && !this.runs.shut, log, ...hosts.planned,
    });
    this.runs.projects.scheduled = (id) => [...this.planned.tasks.values()].some((task) => task.chat === id && task.enabled);
    this.runs.news.telling = (run) => this.planned.telling(run);
    this.runs.toolbox.parts.push(new AccessTool(this.runs), new FolderTool(this.runs), new ShowTool(this.runs), new TellTool(this.runs), this.runs.questions, new PlannedTool(this.runs, this.planned));
    const reviews = new Reviews(this.runs, new Mender(this.runs));
    this.checks = this.runs.after = new Checks({ runs: this.runs, reviews, providers: this.providers });
    this.runs.gate = new Gate({ runs: this.runs, providers: this.providers, allows: (wish) => this.checks.allows(wish) });
    if (naming) this.runs.naming = new Naming({ runs: this.runs, reviews, providers: this.providers, ...naming });
    if (suggesting) this.runs.suggesting = new Next({ runs: this.runs, reviews, providers: this.providers, ...suggesting });
    const schedules = new Schedules({
      home: this.access.home, log, claude: () => (["ready", "limited"].includes(this.providers.states.claude?.state) && drivers.claude?.program?.command) || "",
      here: ({ plan, model, cwd }) => {
        const entry = this.providers.entry(plan, model);
        return { model_id: entry && `plan:${plan}:${entry}`, folder_id: (cwd && this.access.places.find((place) => samePath(place.path, path.resolve(cwd)))?.id) || "" };
      },
    });
    this.later = this.runs.later = this.runs.tasks.later = new Later({
      file: path.join(device.dir, "later.json"), clock: this.clock, runs: this.runs, providers: this.providers, access: this.access, log, linked: () => (this.downSince ? 0 : this.upSince), go: (chat, body, right) => this.api.asLater(chat, body, right), ...later,
    });
    this.balancer = this.runs.balancer = new Balancer({ file: path.join(device.dir, "balance.json"), providers: this.providers, runs: this.runs, reviews, ended: () => this.later.unbalanced(), log, ...balancing });
    this.runs.toolbox.parts.push(new LimitsTool(this.runs, this.providers));
    const ours = () => { tmp ||= freshTmp(paths); return tmp; };
    const repository = this.runs.projects.repository = new Repository({
      home: this.access.home, tmp: ours, log,
      usable: (parent, child) => this.access.usable({ path: child }) || this.runs.made(parent),
    });
    const pulls = new Pulls({ tmp: ours, file: path.join(device.dir, "pull_choices.json"), ...hosts.pulls });
    this.fixer = this.runs.fixer = new CheckFixer({
      file: path.join(device.dir, "check_fixer.json"), clock: this.clock, runs: this.runs, access: this.access, providers: this.providers, repository, pulls, log, linked: () => (this.downSince ? 0 : this.upSince), go: (chat, body, right) => this.api.asLater(chat, body, right), ...fixer,
    });
    this.letters = this.runs.letters = new Letters({
      file: path.join(device.dir, "letters.json"), runs: this.runs, access: this.access, providers: this.providers, log, linked: () => (this.downSince ? 0 : this.upSince), go: (chat, body, right) => this.api.asLater(chat, body, right), ...letters,
    });
    // One for the page and the AI: it learns from the store what changed, which tells only one.
    const search = new Search({ store: this.store });
    this.consensChats = new ConsensChats(device);
    const chats = new ChatTools(this.runs, this.letters, search, this.consensChats);
    this.runs.toolbox.parts.push(chats);
    this.coordination = this.runs.coordination = new Coordination({
      runs: this.runs, access: this.access, providers: this.providers, letters: this.letters, log, go: (chat, body, right) => this.api.asLater(chat, body, right), tell: (turn, position, most) => chats.told(turn, position, most),
      file: (chat, of) => this.besides && this.link.send({ t: "beside", chat, of }), lived: (chat) => this.running.of(chat).some(({ state }) => state !== "ended"),
      vacate: async (chat) => { this.runs.closeWarm(chat); await this.running.forget(chat); await Promise.all([...this.runs.leaving]); },
    });
    this.runs.news.worth = (run) => this.coordination.worthTelling(run);
    this.runs.news.leaves = (chat) => this.coordination.leaves(chat);
    this.runs.standing.goesOn = (id) => this.coordination.goesOn(id);
    this.windows = typeof windows === "function" ? windows(this.access) : windows ? new Windows({ active: level => this.runs.usingMoreThan(level), access: this.access, dir: paths.computer, account: device.account, decide: (request) => this.person(request), log, ...windows }) : null;
    this.api = new Api({
      store: this.store, live: this.live, runs: this.runs, reviews, checks: this.checks, providers: this.providers, access: this.access, extras: this.extras, schedules, planned: this.planned, changes: this.changes, lookup: this.lookup, repository, pulls, hosting: this.hosting, load: this.load, gauges: new Gauges({ strain: this.strain }), growth: this.growth, fast: this.fast, easy: this.easy, goEasy: (on) => this.goEasy(on), holding: () => this.holding, balancer: this.balancer, spent: this.spent, later: this.later, fixer: this.fixer, letters: this.letters, coordination: this.coordination, search, install: (plan, action, accepted, target) => this.installProgram(plan, awake, action, accepted, target), signIn: (verify) => this.providers.drivers.gemini?.signIn?.serve(this.providers, verify), terminal, windows: this.windows, log,
      forgetSessions: (folder, sessions) => Object.values(drivers).forEach((driver) => driver.forget?.(folder, sessions)),
    });
    this.api.doctor = new Doctor(this, { terminal, service: ownName?.service });
    this.link = new Link({
      url: `${device.base.replace(/^http/, "ws")}/connect/ws`, token: device.token, name: device.name, platform: PLATFORM,
      api: this.api, providers: () => {
        this.lastBusy = this.chatGPTBusy();
        return Object.fromEntries(Object.entries(this.providers.shown()).map(([id, status]) =>
          [id, { ...status, host: terminal ? "terminal" : "desktop" }]));
      }, simulator: () => this.simulators.there, log, ...link,
      on: {
        welcome: (message) => this.welcome(message),
        down: () => { this.downSince = Date.now(); this.unreached = 0; this.note(this.farewell); },
        bye: (reason) => this.bye(reason),
        // A legacy tab cannot identify or withdraw a second sign-in.
        login: () => {
          if (!this.providers.signing && this.providers.states.chatgpt.state === "signed_out") this.providers.login();
        },
        logout: () => this.logout(),
        refresh: () => {
          // A title or suggestion can finish after the answer's last status change.
          if (this.chatGPTBusy() !== this.lastBusy) this.link.announce();
          return this.providers.seen();
        },
        memory: () => { this.runs.outdated(); this.runs.refreshProfile(); },
        helper: (message) => this.runs.consens.heard(message),
        beside: ({ chat }) => this.coordination.placed(chat),
      },
    });
    this.downSince = Date.now();
    /** So long nobody could reach it, as counted while it was awake. */
    this.unreached = 0;
  }

  /** Whether this program can end now without cutting anything off: no answer, nobody who just looks whether one can begin, nobody at work in the browser or the simulator beside a chat, and no program on its way here or waiting for a sign-in. */
  get idle() {
    if (Object.values(this.providers.drivers).some(({ installer, signIn }) => installer?.running || signIn?.ending)) return false;
    return this.runs.idle && !this.setups.busy && !this.coordination.bringing.size && !this.clock.busy && !this.looks.watched && !this.simulators.watched;
  }

  /** What a restart waits for, for the person: the chats with an answer, the programs that go on after one, whether they look at a browser or simulator beside a chat, and whether it is something else. */
  get holding() {
    const chats = new Map([...this.runs.running.values()].map((run) => this.runs.owner(run.chat)).filter(Boolean).map(({ id, title, temporary }) => [id, temporary ? "" : title || ""]));
    const chatsShown = [...chats].slice(0, NAMED).map(([id, title]) => ({ id, title }));
    const projects = this.running.active.map(({ title }) => title);
    const viewing = Boolean(this.looks.watched || this.simulators.watched);
    return { answers: chats.size, chats: chatsShown, projects: projects.slice(0, NAMED), more: Math.max(0, projects.length - NAMED), viewing, other: !this.idle && !chats.size && !viewing };
  }

  /** What this program has going on, for how often it looks at the computer (strain.mjs). */
  get occupied() {
    if ([...this.runs.running.values()].some((run) => !run.holds?.open)) return 2;
    return this.runs.ready.size || this.running.active.length || this.looks.pid || this.simulators.ours.size || !this.runs.idle ? 1 : 0;
  }

  /** The person wants this computer spared, or no more (easy.mjs). Throws where that cannot be kept. */
  goEasy(on) {
    this.easy.set(on);
    this.relief.look().catch((error) => this.log("spare_failed", { error: error.code || error.name }));
  }

  async start() {
    // Provider programs outlive a hard end of this one and finish what they were at. The person must not let an answer go on while the one before still works.
    const left = leftTmp(this.paths);
    this.clearing = left ? endStrays({ tmp: left }) : null;
    await this.clearing;
    // Only now, or a second crash in between would lose their track. A new one is made for the first question.
    dropTmp(this.paths);
    if (this.runs.shut) return;
    this.runs.recover();
    if (fs.existsSync(this.copies)) this.runs.cutSetups();
    // Before anything is asked: a folder that already has its new name would count as gone.
    this.names.all({ begun: true });
    if (fs.existsSync(this.copies)) this.runs.projects.tidy().then(() => this.api.finishDeleting()).catch((error) => this.log("clean_failed", { error: error.code || error.name }));
    this.api.branches.tidy();
    this.running.recover((chat) => !this.store.gone(chat)).then(() => this.names.projects()).catch((error) => this.log("project_recover_failed", { error: error.code || error.name }));
    this.runs.proveAll().catch((error) => this.log("prove_failed", { error: error.code || error.name }));
    this.clean();
    this.changes.clean();
    this.extras.tidy();
    // A browser that asked before a restart still waits for its yes.
    this.windows?.look();
    this.sweeper = setInterval(() => this.changes.clean(), SWEEP_EVERY);
    this.cleaner = setInterval(() => { this.clean(); this.keepPrograms(); if (!this.runs.shut && this.strain.level < 2) void this.coordination.tidy(); }, CLEAN_EVERY);
    this.guarded = Math.min(30_000, this.unlinkedLimit);
    this.checked = Date.now();
    this.guard = setInterval(() => { this.checkLink(); this.enforce(); this.store.flush(); this.runs.recover(); this.names.all(); }, this.guarded);
    this.link.start();
    this.strain.start();
    this.growth.start();
    await this.providers.start();
    // What rings needs the providers.
    if (this.runs.shut) return;
    this.planned.recover();
    this.fixer.recover();
    this.letters.recover();
    this.coordination.recover();
    this.clock.start();
  }

  /** What lost its right ends: answers, projects that go on after them, and whoever looks at one. */
  enforce() {
    this.runs.enforce();
    this.hosting.enforce();
    this.planned.enforce();
    this.extras.enforce();
  }

  welcome({ providers, checks, check_depths: depths, version, minimum_version: minimum, consens_helpers: able, consens_images: pictures, consens_memory: memory, consens_chats: chats, consens_handbook: handbook, consens_cloud: cloud, news, accounts, planned_news: planned, live, browser, beside }) {
    if (this.providers.stopped) return;
    this.runs.rest(accounts !== true);
    const allowed = (Array.isArray(providers) ? providers : []).filter((id) => PROVIDERS.includes(id));
    this.providers.restrict(allowed);
    this.spent.restrict(allowed);
    this.checks.welcome(checks, depths);
    allowed.forEach((id) => this.providers.first(id));
    for (const run of [...this.runs.running.values()]) if (!run.apart && !allowed.includes(run.provider)) this.runs.stop(run.chat, run.request, "not_eligible");
    this.runs.consens.linked(able === true);
    this.pictures.able = pictures === true;
    this.cloud.able = cloud === true;
    this.memory.able = memory === true;
    this.handbook.able = handbook === true;
    this.consensChats.able = chats === true;
    this.looks.beside = browser === true;
    /** Whether consens puts a chat beside the one that began it. */
    this.besides = beside === true;
    this.runs.news.linked(news === true, planned === true);
    this.runs.standing.linked(live === true);
    this.downSince = 0;
    this.upSince = Date.now();
    this.farewell = "";
    this.link.announce();
    this.note();
    this.log("connected", { version });
    // While the line was away nobody could say that the memory changed.
    if (this.memory.able) this.runs.outdated();
    this.runs.refreshProfile();
    this.planned.linked();
    if (this.besides) this.coordination.linked();
    this.onWelcome({ version, minimum });
  }

  chatGPTBusy() {
    const { runs } = this;
    return Boolean(runs.naming?.open.size || runs.suggesting?.open.size || this.extras.logins.current?.provider === "chatgpt"
      || [...runs.running.values()].some(run => run.provider === "chatgpt"
        || (run.check?.provider === "chatgpt" && (!run.watch?.stopped || run.watch.session))));
  }

  /** A program that is still open would keep using the sign-in it has. Resolves to whether OpenAI confirmed the end. */
  async logout() {
    for (const run of [...this.runs.running.values()]) {
      if (!run.apart && run.provider === "chatgpt") this.runs.stop(run.chat, run.request);
      // One that reads along with an answer of the other plan.
      else if (run.check?.provider === "chatgpt") run.watch?.close();
    }
    this.runs.naming?.close();
    this.runs.suggesting?.close();
    this.runs.closeWarm();
    try {
      return await this.providers.logout();
    } catch (error) {
      this.log("logout_failed", { code: error.code || error.name });
      return false;
    }
  }

  /** Only while nothing is going on, and never awaited by anything. */
  async keepPrograms() {
    for (const id of this.providers.allowed) {
      const { keeper, program } = this.providers.drivers[id] || {};
      if (this.idle && this.providers.allowed.includes(id) && keeper && await keeper.keep(program) && !this.runs.shut) await this.providers.refresh(id);
    }
  }

  async installProgram(id, awake, action, accepted, target) {
    const installer = this.providers.drivers[id]?.installer;
    if (!installer || !this.providers.allowed.includes(id)) throw new Refusal(409, "program_changed");
    const free = awake.hold();
    try {
      await installer.serve(this.providers, action, accepted, target);
    } catch (error) {
      if (error.code === "program_changed") throw new Refusal(409, error.code);
      throw error;
    } finally { free(); }
  }

  bye(reason) {
    this.log("goodbye", { reason });
    if (reason === "revoked" || reason === "disabled") {
      this.providers.restrict([]);
      if (reason === "revoked") {
        this.spent.stop();
        forgetHistory(this.paths, this.device, this.log);
      } else this.spent.restrict([]);
      this.runs.stopAll("device_offline");
      this.later.dropAll();
      this.letters.dropAll();
      this.fixer.drop();
      for (const { id } of this.running.active) this.running.stop(id, "access");
      this.looks.quit().catch(() => {});
      this.simulators.quit().catch(() => {});
    }
    this.farewell = reason;
    this.note(reason);
    this.onBye(reason);
  }

  changed() {
    this.link?.announce();
    this.note();
  }

  /** For `consens-connect status`, which is another process. A full disk must not end the program over it. */
  note(reason = "") {
    const providers = Object.fromEntries(Object.entries(this.providers?.shown() || {}).map(([id, { state, detail, account, plan }]) => [id, { state, detail, account, plan }]));
    try {
      writeJson(this.paths.status, { pid: process.pid, version: VERSION, online: Boolean(this.link?.up), reason, at: new Date().toISOString(), providers });
    } catch (error) {
      this.log("save_failed", { error: error.code || error.name });
    }
    this.onChange();
  }

  /** Nobody can press Stop while the line is down, so an answer nobody can reach ends after an hour. An hour asleep is none: the answer slept as well, and the line comes back in a moment. */
  checkLink() {
    const now = Date.now();
    const passed = now - this.checked;
    this.checked = now;
    if (!this.downSince) return;
    this.unreached += passed < 0 || passed > this.guarded + SLEPT ? this.guarded : passed;
    for (const run of [...this.runs.running.values()]) {
      // One that waits for the person can be answered at the computer as well, and it uses nothing.
      if (!waits(run) && Math.min(this.unreached, now - (run.decidedAt || 0)) >= this.unlinkedLimit) this.runs.stop(run.chat, run.request, "device_offline");
    }
  }

  /** What a person at this computer can decide, for its window and its terminal. */
  local() {
    // A yes to the cloud computer has to reach consens, so it is said on the page alone (cloud.mjs). So is the choice about this computer itself: a window here is what the AI would click on.
    const holds = [...this.runs.running.values()].filter((run) => run.holds?.open && !run.holds.hold.reviewer && !["cloud", "computer"].includes(run.holds.hold.access?.kind)).map(({ chat, request, provider, holds: { hold, folder } }) => {
      const { title, temporary } = this.store.get(chat) || {};
      return { chat, request, provider, title: temporary ? "" : plainText(title, 120), hold: shownHold(hold, folder) };
    });
    return { ...this.access.local(), holds };
  }

  /** `request` as in person.mjs. Resolves to how things stand after it, with `error` when it did not work. */
  async person(request) {
    const error = await decideHere(this, request);
    return { ...this.local(), ...besides(this, request), error };
  }

  clean() {
    for (const chat of this.store.expired()) if (!this.runs.of(chat.id).length) this.api.deleteChat(chat.id).catch((error) => this.log("clean_failed", { error: error.code || error.name }));
  }

  async profile() {
    const response = await fetch(`${this.device.base}/connect/profile`, {
      headers: { authorization: `Bearer ${this.device.token}` }, redirect: "error", signal: AbortSignal.timeout(5000),
    });
    return response.ok ? response.json() : null;
  }

  /** Resolves when the provider programs are gone, or a moment later if one will not go. */
  stop() {
    clearInterval(this.cleaner);
    clearInterval(this.sweeper);
    clearInterval(this.guard);
    this.clock.stop();
    this.strain.stop();
    this.growth.stop();
    this.windows?.close();
    this.spent.stop();
    this.providers.stop();
    // Half a program would stay behind, if this one were gone before it is taken away.
    const installs = Object.values(this.providers.drivers).map(({ installer }) => installer?.end());
    this.views.stop();
    this.extras.logins.end();
    this.simulators.close();
    this.computer.quit();
    const gone = Promise.all([this.runs.shutdown(), this.running.shutdown(), this.looks.close(), this.clearing, ...installs]);
    this.link.stop();
    this.lookup.stop();
    this.note("stopped");
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(() => resolve("late"), LAST_WAIT); });
    return Promise.race([gone, late]).then((ended) => {
      clearTimeout(timer);
      // Whatever would not go is ended by the next start, which finds it by this folder.
      if (ended !== "late") dropTmp(this.paths);
    });
  }
}
