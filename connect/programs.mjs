/**
 * OpenAI's own Codex program, exactly as OpenAI publishes it on npm. The
 * versions and checksums stand here, so nothing else can ever be started,
 * whatever the registry or the way to it delivers.
 */
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

import { privateDir } from "./paths.mjs";
import { run } from "./process.mjs";

export const CODEX = {
  version: "0.179.0",
  packages: {
    "darwin-arm64": ["aarch64-apple-darwin", "JOzMa/uSwC1HH4qnyNtWF9Mr5cwjF1ZEyC+JlahIja13aBw8K1rEKdSJhYSUddG2aprUwlaIPHAtjs8QSQjnMg=="],
    "darwin-x64": ["x86_64-apple-darwin", "k0UcN5+YNcOD7MsRSP8mhhKRid82/rRrsIRgEmxRv2rm6pek7rOQVFe7uwWyCLpQPQt+H2xpKC+u1oYSHaNSkQ=="],
    "linux-arm64": ["aarch64-unknown-linux-musl", "lC8ru79BqsM45MgS5GD7oRYKucRp7KrKrSPkk9WMecOZPJ2M9HQc/RAHn7kujvevS5UDQG1d+eBAExAvL9jTzg=="],
    "linux-x64": ["x86_64-unknown-linux-musl", "4+3scHuHLyLkwveuIEifTvBeNJq+P66Y1S/e/b6DhJ07egobs0yjfLqDt4eLgrKHqGjjZOZGPC7D6ExlGWBMqA=="],
    "win32-arm64": ["aarch64-pc-windows-msvc", "qD1noukqopmXQG7PXztLkEGFQGVZGck+AsR5wOgyzHL3nmSHzTkD58IEh1eFwHCOuj4fYcTdLDno6lqc1d51hQ=="],
    "win32-x64": ["x86_64-pc-windows-msvc", "+5PWoSzczP4pq5IiBTSSyQme0kbpYBRYqKbpZ8lxkH3InEa93WlHhYEAJ/yWem1zE2/YboHeF4hgoSC8Aj+mdg=="],
  },
};

const PAUSES = [0, 1000, 4000];

export class CodexProgram {
  constructor(dir, { pins = CODEX, platform = `${process.platform}-${process.arch}`, registry = "https://registry.npmjs.org", fetch: request = globalThis.fetch, pauses = PAUSES } = {}) {
    Object.assign(this, { dir, pins, platform, registry, request, pauses });
    this.working = null;
  }

  get folder() {
    return path.join(this.dir, `codex-${this.pins.version}`);
  }

  get command() {
    const [triple] = this.pins.packages[this.platform] || [];
    const file = triple && path.join(this.folder, "package", "vendor", triple, "bin", process.platform === "win32" ? "codex.exe" : "codex");
    return file && fs.existsSync(file) ? file : null;
  }

  /** The program's path. The first call downloads it, about 150 MB. */
  ensure() {
    if (this.command) return Promise.resolve(this.command);
    this.working ||= this.install().finally(() => { this.working = null; });
    return this.working;
  }

  async install() {
    const [, checksum] = this.pins.packages[this.platform] || [];
    if (!checksum) throw Object.assign(new Error("platform"), { code: "provider_error" });
    privateDir(this.dir);
    const work = fs.mkdtempSync(path.join(this.dir, "new-"));
    try {
      const archive = path.join(work, "codex.tgz");
      await this.download(archive, checksum);
      const folder = privateDir(path.join(work, "content"));
      const { code } = await run("tar", ["-xzf", archive, "-C", folder], { timeout: 180_000 });
      if (code !== 0) throw Object.assign(new Error("unpack"), { code: "provider_error" });
      fs.rmSync(this.folder, { recursive: true, force: true });
      fs.renameSync(folder, this.folder);
      if (!this.command) throw Object.assign(new Error("content"), { code: "provider_error" });
      for (const name of fs.readdirSync(this.dir)) {
        if (name.startsWith("codex-") && path.join(this.dir, name) !== this.folder) fs.rmSync(path.join(this.dir, name), { recursive: true, force: true });
      }
      return this.command;
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }
  }

  async download(target, checksum) {
    const url = `${this.registry}/@openai/codex/-/codex-${this.pins.version}-${this.platform}.tgz`;
    let failure;
    for (const pause of this.pauses) {
      if (pause) await new Promise((resolve) => { setTimeout(resolve, pause); });
      try {
        const response = await this.request(url, { signal: AbortSignal.timeout(15 * 60_000) });
        if (!response.ok || !response.body) throw new Error(`status ${response.status}`);
        const hash = createHash("sha512");
        const measure = new Transform({
          transform(chunk, _encoding, done) {
            hash.update(chunk);
            done(null, chunk);
          },
        });
        await pipeline(response.body, measure, fs.createWriteStream(target, { mode: 0o600 }));
        if (hash.digest("base64") === checksum) return;
        failure = new Error("checksum");
      } catch (error) {
        failure = error;
      }
    }
    throw Object.assign(new Error("download", { cause: failure }), { code: failure.message === "checksum" ? "provider_error" : "provider_busy" });
  }
}
