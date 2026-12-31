import { Refusal } from "./access.mjs";
import { tell } from "./control.mjs";
import { diagnose, serviceProblem } from "./doctor.mjs";
import { connectedAs } from "./pair.mjs";
import { PROVIDERS } from "./providers/catalog.mjs";
import { VERSION } from "./version.mjs";

const parts = { install: "program", update: "version", login: "login", switch: "login", refresh: "login", models: "models" };
const invalid = () => { throw new Refusal(422, "invalid_request"); };

/** No path, command, package name or account comes from the page. A slow installer or sign-in outlives its request. */
export class Doctor {
  constructor(app, { service, terminal, status = () => tell(app.paths, "status", { timeout: 2000 }), ...measure }) {
    Object.assign(this, { app, service, terminal, status, measure });
    this.pending = new Map();
    this.failures = new Map();
  }

  async read(only = "", key = "") {
    const { app, terminal, service } = this;
    const { paths, device, providers } = app;
    const status = !only || ["service", "version"].includes(only) ? await this.status() : null;
    const live = { host: terminal ? "terminal" : "desktop", autostart: status?.autostart, version: VERSION, update: status?.update,
      online: true, allowed: providers.allowed, providers: providers.shown() };
    const { checks } = await diagnose({ ...this.measure, paths, expected: device, only, key, service, live });
    for (const row of checks) {
      const plan = row.id.split(".")[0];
      if (row.id === plan + ".login" && providers.looked[plan]) row.values.checked_at = providers.looked[plan];
      if (this.pending.get(plan) === row.id) {
        row.state = "info";
        if (!["doctor.installing", "doctor.signing_in"].includes(row.key)) row.key = "doctor.working";
        delete row.repair;
      } else if (this.failures.has(row.id)) {
        const { key: before, reason } = this.failures.get(row.id);
        if (row.key === before) Object.assign(row, { key: reason, state: "fail" });
        else this.failures.delete(row.id);
      }
    }
    return { checks };
  }

  async repair(id, target) {
    if (typeof id !== "string") invalid();
    const [plan, action] = id.split(".");
    const service = id === "service";
    if (!service && (!PROVIDERS.includes(plan) || !Object.hasOwn(parts, action) || id !== `${plan}.${action}`)) invalid();
    if (this.pending.has(plan)) throw new Refusal(409, "busy");
    const part = service ? id : `${plan}.${parts[action]}`;
    const { app } = this, { providers } = app;
    if (!service && !providers.allowed.includes(plan)) throw new Refusal(403, "not_eligible");
    const row = (await this.read(part)).checks[0];
    if (!row || row.id !== part) throw new Refusal(409, "device_offline");
    if (id === "claude.update" && (!target || target !== row.target)) throw new Refusal(409, "program_changed");
    // A repeat that has already succeeded does nothing. An install can never turn into an update.
    if (row.repair !== id && ["install", "update"].includes(action) && plan === "claude") throw new Refusal(409, "program_changed");
    if (row.repair !== id && !(action === "refresh" && ["claude", "gemini"].includes(plan))) return row;
    if (plan === "chatgpt" && ["login", "switch"].includes(action) && providers.busy()) {
      providers.failedLogin(providers.states.chatgpt, "provider_busy");
      return (await this.read(part)).checks[0];
    }
    if (this.pending.has(plan) || !app.idle || app.running.active.length || app.runs.shut) throw new Refusal(409, "busy");
    if (!connectedAs(app.paths, app.device)) throw new Refusal(409, "device_offline");
    if (!service && !providers.allowed.includes(plan)) throw new Refusal(403, "not_eligible");
    this.pending.set(plan, part);
    this.failures.delete(part);
    try {
      if (service) {
        if (!this.terminal || !this.service?.repair) return serviceProblem("missing");
        const result = await this.service.repair();
        if (!result.ok) return serviceProblem(result.reason);
      } else {
        const driver = providers.drivers[plan];
        const approval = id === "claude.update" && Promise.withResolvers();
        const run = async () => {
          if (action === "models" || action === "refresh") return providers.refresh(plan);
          if (action === "install" && driver.installer) return app.api.install(plan, action);
          if (plan === "claude" && action === "update" && driver.program?.outdated && driver.installer?.updateFor) {
            // Only the installer can tell a package manager from a native installation. It verifies the path again before changing it.
            if (!driver.installer.updateFor(driver.program.command)) {
              if (driver.program.installation) throw new Refusal(409, "program_changed");
              return "doctor.update_manual";
            }
            return app.api.install(plan, action, approval.resolve, target);
          }
          if (action === "update" && driver.keeper && driver.program?.outdated) {
            // The keeper checks ownership, the provider's opt-out and administrator rights.
            if (!driver.keeper.own(driver.program.command) || driver.keeper.off()) return "doctor.update_manual";
            driver.keeper.due = 0;
            await driver.keeper.keep(driver.program);
            if (providers.allowed.includes(plan)) await providers.refresh(plan);
            if (driver.program?.outdated) return "doctor.update_failed";
            return;
          }
          if (plan === "chatgpt" && action === "install" && ["ready", "limited"].includes(providers.states.chatgpt.state)) {
            await driver.program.ensure();
            return;
          }
          if (plan === "chatgpt" && ["install", "login", "switch"].includes(action)) return providers.login();
          if (plan === "gemini" && action === "login") return app.api.signIn(false);
          invalid();
        };
        // Polls and duplicate clicks must not start another installer, even after the tab closes.
        const done = run().catch(error => {
          if (error instanceof Refusal) throw error;
          return "doctor.repair_failed";
        }).then(reason => {
          if (typeof reason === "string") this.failures.set(part, { key: row.key, reason });
        }).finally(() => this.pending.delete(plan));
        // Discovery itself can take longer than the first poll. Return any change of target to the original click.
        if (approval) await Promise.race([done, approval.promise]);
        await Promise.race([done, new Promise(resolve => setTimeout(resolve, 500).unref())]);
      }
    } finally {
      if (service) this.pending.delete(plan);
    }
    const result = (await this.read(part)).checks[0];
    if (!result || result.id !== part) throw new Refusal(409, "device_offline");
    return result;
  }
}
