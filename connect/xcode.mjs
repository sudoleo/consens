/**
 * What this Mac has for apps: its Xcode, the simulators in it, and the small
 * helper that shows one of them (simulator.swift). There is nothing to download
 * for it: the helper is compiled here with the person's own Xcode, once for
 * each version of the two.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";

import { privateDir } from "./paths.mjs";
import { childEnv } from "./policy.mjs";
import { run } from "./process.mjs";
import { SOURCE } from "./simulator_source.mjs";

const SELECTED = "/var/db/xcode_select_link";
const USUAL = ["/Applications/Xcode.app", "/Applications/Xcode-beta.app"].map((app) => `${app}/Contents/Developer`);
const TYPES = "/Library/Developer/CoreSimulator/Profiles/DeviceTypes";
const LIST = 30_000;
const COMPILE = 180_000;
/** The first start of a device moves its data to the system it has. */
export const BOOT = 240_000;
const FRESH = 3000;

/** Why there is no simulator to show, for the page and for the AI. */
export const WHY = {
  no_xcode: "There is no Xcode on this computer.",
  no_devices: "Xcode has no iOS simulator yet. The person adds one in Xcode under Settings, Components.",
  setup: "Xcode is not set up yet. The person opens it once and finishes its setup.",
  no_boot: "The simulator did not start.",
  all_taken: "Every simulator is in use already. Name one with `device` to use it all the same.",
  no_device: "There is no such simulator on this computer.",
  unknown_xcode: "This version of Xcode does not show its simulators the way this program knows.",
  no_helper: "The part that shows the simulator could not be built with this Xcode.",
  shut_down: "The simulator was shut down.",
};
export class NoSimulator extends Error {
  constructor(code, detail = "") {
    super(WHY[code] || code);
    Object.assign(this, { code, detail });
  }
}

/** The folder of the Xcode that counts, or "". The command line tools alone have no simulators. */
export function developerDir({ platform = process.platform, env = process.env, home = os.homedir() } = {}) {
  if (platform !== "darwin") return "";
  let selected = "";
  try {
    selected = fs.realpathSync(SELECTED);
  } catch { /* nobody chose one */ }
  return [env.DEVELOPER_DIR, selected, ...USUAL, `${home}${USUAL[0]}`].find((dir) => dir && fs.existsSync(path.join(dir, "Platforms", "iPhoneSimulator.platform"))) || "";
}

const versionOf = (runtime) => (/iOS-([\d-]+)$/.exec(runtime)?.[1] || "").replace(/-/g, ".");
const rank = (version) => version.split(".").reduce((sum, part) => sum * 1000 + Number(part), 0);

export class Xcode {
  /** `dir`: where the compiled helper stays. */
  constructor({ dir, find = developerDir, execute = run, log = () => {} }) {
    Object.assign(this, { dir, find, execute, log, listed: null });
    this.looks = new Map();
  }

  /** Whether this computer can have simulators at all. */
  get there() { return Boolean(this.find()); }

  get env() { return childEnv(process.env, { DEVELOPER_DIR: this.find() }); }

  async tool(args, timeout = LIST, more = {}) {
    if (!this.there) throw new NoSimulator("no_xcode");
    return this.execute("/usr/bin/xcrun", args, { env: { ...this.env, ...more.env }, timeout, input: more.input });
  }

  async simctl(args, timeout, more) { return this.tool(["simctl", ...args], timeout, more); }

  /** The iPhones and iPads that can be started, the newest system first and those that run before the others. */
  async devices({ fresh = false } = {}) {
    if (!fresh && this.listed && Date.now() - this.listed.at < FRESH) return this.listed.devices;
    const { code, stdout, stderr } = await this.simctl(["list", "-j", "devices", "available"]);
    if (code !== 0) throw new NoSimulator(/license|first launch|runFirstLaunch/i.test(stderr) ? "setup" : "unknown_xcode", stderr.slice(-600));
    const devices = Object.entries(JSON.parse(stdout).devices).filter(([runtime]) => versionOf(runtime)).flatMap(([runtime, all]) => all.map(({ udid, name, state, dataPath: data = "", deviceTypeIdentifier: type = "" }) => ({
      id: udid, name, on: state === "Booted", system: versionOf(runtime), type, family: type.includes(".iPad") ? "iPad" : type.includes(".iPhone") || type.includes(".iPod") ? "iPhone" : "", data,
    }))).filter(({ family }) => family).sort((a, b) => Number(b.on) - Number(a.on) || rank(b.system) - rank(a.system));
    this.listed = { at: Date.now(), devices };
    return devices;
  }

  /**
   * The one for a chat that has chosen none: `last`, else the plainest new
   * iPhone. One that is `taken` is used by another chat, by Xcode or by a test,
   * and an app that comes in there would push away what somebody else is doing.
   */
  best(devices, { last = "", taken = () => false } = {}) {
    const free = devices.filter((one) => !taken(one));
    const phones = free.filter(({ family }) => family === "iPhone");
    return free.find(({ id }) => id === last) || phones.find(({ name }) => /^iPhone \d+$/.test(name)) || phones[0] || free[0];
  }

  /** The shape of a device: how round its screen is, in its own points, and how many pixels one of them has. */
  async shape({ type, family }) {
    if (!this.looks.has(type)) this.looks.set(type, this.measure(type, family));
    return this.looks.get(type);
  }

  async measure(type, family) {
    const plain = { radius: family === "iPad" ? 18 : 0, scale: family === "iPad" ? 2 : 3, button: false };
    try {
      const { stdout } = await this.simctl(["list", "-j", "devicetypes"]);
      const { bundlePath } = JSON.parse(stdout).devicetypes.find(({ identifier }) => identifier === type);
      if (!bundlePath.startsWith(TYPES)) return plain;
      const read = async (name) => JSON.parse((await this.execute("/usr/bin/plutil", ["-convert", "json", "-o", "-", path.join(bundlePath, "Contents/Resources", name)], { env: this.env })).stdout);
      const { capabilities } = await read("capabilities.plist");
      const radius = Number(capabilities.DeviceCornerRadius) || 0;
      const scale = Number(capabilities.ArtworkTraits?.ArtworkDeviceScaleFactor ?? capabilities.ArtworkDeviceScaleFactor ?? capabilities["main-screen-scale"]) || plain.scale;
      // Only devices with a home button have a screen with corners.
      return { radius, scale, button: radius === 0 };
    } catch {
      return plain;
    }
  }

  /** Starts it if it does not run. Resolves to whether that was needed. */
  async boot(id) {
    const { code, stderr } = await this.simctl(["boot", id], BOOT);
    const ran = code !== 0 && /current state: Booted/i.test(stderr);
    if (code !== 0 && !ran) throw new NoSimulator(/Invalid device|not found/i.test(stderr) ? "no_device" : "no_boot", stderr.slice(-600));
    // `boot` returns long before the home screen stands.
    const { code: up } = await this.simctl(["bootstatus", id], BOOT);
    this.listed = null;
    if (up !== 0) throw new NoSimulator("no_boot");
    return !ran;
  }

  async shutDown(id) {
    this.listed = null;
    await this.simctl(["shutdown", id], 60_000).catch(() => {});
  }

  buildCommand(command) { return ["/bin/sh", "-c", command]; }

  /** Chats share the compilation, but each starts the helper for its own device. */
  async helper(id) {
    this.making ||= this.make().finally(() => { this.making = null; });
    return [await this.making, id, this.find()];
  }

  async make() {
    const dir = this.find();
    if (!dir) throw new NoSimulator("no_xcode");
    const about = await this.tool(["swiftc", "--version"]);
    if (about.code !== 0) throw new NoSimulator("setup", about.stderr.slice(-600));
    const name = `simulator-${createHash("sha256").update(`${SOURCE}\0${dir}\0${about.stdout}${about.stderr}`).digest("hex").slice(0, 16)}`;
    privateDir(this.dir);
    const file = path.join(this.dir, name);
    if (fs.existsSync(file)) return file;
    const source = path.join(this.dir, `${name}.swift`);
    const made = `${file}.new`;
    fs.writeFileSync(source, SOURCE, { mode: 0o600 });
    const { code, stderr } = await this.tool(["--sdk", "macosx", "swiftc", "-swift-version", "5", "-O", source, "-o", made], COMPILE);
    fs.rmSync(source, { force: true });
    if (code !== 0) {
      this.log("simulator_build_failed", { error: stderr.slice(0, 400) });
      throw new NoSimulator(/license|first launch/i.test(stderr) ? "setup" : "no_helper", stderr.slice(-600));
    }
    // Those of earlier versions are of no use any more.
    for (const old of fs.readdirSync(this.dir)) if (old.startsWith("simulator-") && old !== path.basename(made)) fs.rmSync(path.join(this.dir, old), { force: true });
    fs.renameSync(made, file);
    return file;
  }
}
