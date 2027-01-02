/** Inputs for the archived service. Its status, updater and supervisor stay intact. */
import fs from "node:fs";
import path from "node:path";
import { FakeDriver } from "../../tests/connect/fake_driver.mjs";

function after(name, action) {
  const timer = setInterval(() => {
    if (fs.existsSync(path.join(process.env.CONSENS_HOME, name))) {
      clearInterval(timer);
      action();
    }
  }, 100);
  timer.unref();
}

class Delayed extends FakeDriver {
  async open(options) {
    const session = await super.open(options);
    after("finish-answer", () => { session.hurried = true; });
    return session;
  }
}
export const drivers = { claude: new Delayed("claude"), chatgpt: new FakeDriver("chatgpt") };

export function project(app, paths) {
  const { id } = app.running.start({ chat: "demo", title: "Preview", folder: paths.home, command: JSON.stringify(process.execPath) + " server.cjs" });
  after("finish-project", () => app.running.stop(id, "stopped"));
}
