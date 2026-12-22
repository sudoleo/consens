/**
 * Stands in for the program inside a copy of the app: the same Desktop, but
 * with fake plans, and "the browser" is a request that behaves like consens.
 * REHEARSAL is the repository.
 */
import path from "node:path";
import { pathToFileURL } from "node:url";

const from = (file) => import(pathToFileURL(path.join(process.env.REHEARSAL, file)).href);
const { desktop } = await from("connect/desktop.mjs");
const { locate } = await from("connect/paths.mjs");
const { FakeDriver } = await from("tests/connect/fake_driver.mjs");

const open = async (address) => {
  const url = new URL(address);
  const [port, state] = ["port", "state"].map((name) => url.searchParams.get(name));
  console.error(`open ${url.pathname}`);
  if (port) fetch(`http://127.0.0.1:${port}/pair?code=${process.env.REHEARSAL_CODE || "K7QXM-3PRTA"}&state=${state}`).catch(() => {});
};
process.exit(await desktop({
  paths: locate(), entry: process.argv[1], base: process.env.CONSENS_BASE, open,
  drivers: { claude: new FakeDriver("claude", { pace: 1000 }), chatgpt: new FakeDriver("chatgpt", { pace: 1000 }) },
  service: { ours: () => false },
}));
