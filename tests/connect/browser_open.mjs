/** What the browser*.test.mjs files share: a browser with one page on a small site, and an internet made of such sites. */
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";

import { Browser, findBrowser } from "../../connect/browser.mjs";
import { Page } from "../../connect/page.mjs";
import { site } from "./browser_site.mjs";
import { tempDir } from "./helpers.mjs";

const installed = findBrowser();
export const real = { skip: installed ? false : "no browser is installed here", timeout: 60_000 };
export const html = (body, head = "") => `<!doctype html><title>Test</title>${head}<body>${body}</body>`;

/** The internet as these tests know it: names of sites that run here, and nothing else. */
export const NOWHERE = { find: async () => [] };
export function internet(sites, more = {}) {
  const names = Object.keys(sites);
  return {
    find: async (name) => [{ address: more[name] || `203.0.113.${names.indexOf(name) + 1}` }].filter(({ address }) => !address.endsWith(".0")),
    allowed: (address) => address.startsWith("203.0.113."),
    dial: ({ host, port }) => net.connect(host.startsWith("203.0.113.") ? { host: "127.0.0.1", port: sites[names[Number(host.split(".")[3]) - 1]].port } : { host, port }),
  };
}

/** A browser with one page on `pages`. `outside` as in page.mjs, `gate` as in guard.mjs. */
export async function open(t, pages, { outside = async () => "", gate = {}, more = [], times = {}, browser: options = {} } = {}) {
  const tmp = tempDir(t);
  const browser = new Browser({ tmp: () => tmp, room: async () => true, ...options });
  const place = await site(t, pages);
  const projects = [place.project, ...more];
  const address = async (id) => projects.find((one) => one.id === id) || null;
  const page = new Page({ projects: () => projects, address, outside, gate: { ...NOWHERE, ...gate }, times });
  t.after(async () => {
    await page.close();
    await browser.close();
    assert.deepEqual(fs.readdirSync(tmp), [], "no profile stays behind");
  });
  await page.open(browser);
  const act = async (...steps) => page.act(steps);
  const look = () => page.look();
  const ref = async (words) => /\[(e\d+)\]/.exec((await look()).lines.find((line) => line.includes(words) && line.includes("[e")) || "")?.[1] || assert.fail(`${words} is not on the page`);
  assert.deepEqual(await act({ do: "open" }), { done: 1, error: "" });
  return { tmp, browser, page, place, projects, act, look, ref, notes: () => page.news().notes };
}
