/** A real second disk, for a rename to fail on as it does for the person. null where this computer has none to offer. */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after } from "node:test";

const other = (dir) => { try { return fs.statSync(dir).dev !== fs.statSync(os.tmpdir()).dev; } catch { return false; } };

function attach() {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "image-")));
  const image = path.join(dir, "disk.sparseimage"), mount = path.join(dir, "disk");
  fs.mkdirSync(mount);
  const run = (...args) => spawnSync("/usr/bin/hdiutil", args, { stdio: "ignore", timeout: 60_000 }).status === 0;
  after(() => {
    run("detach", mount, "-force");
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return run("create", "-size", "100m", "-fs", "APFS", "-volname", "Second", "-type", "SPARSE", image) && run("attach", image, "-nobrowse", "-mountpoint", mount) ? mount : "";
}

// One for all tests of a file, and let go after the last of them.
const offered = [process.env.TEST_OTHER_VOLUME, process.platform === "linux" ? "/dev/shm" : ""].find((dir) => dir && other(dir));
const disk = offered || (process.platform === "darwin" ? attach() : "");

export function volume(t) {
  const made = (base) => {
    const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(base, "second-")));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
    return dir;
  };
  return disk ? made(disk) : null;
}
