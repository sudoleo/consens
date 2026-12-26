import { describe, expect, it } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";

// The list as a browser would lay it out: 30px a row, one under the other.
const ROW = 30;

function boot({ reduced = false } = {}) {
  const { window, document } = loadScripts(["static/js/sidebar-glide.js"], { body: `<div class="sidebar"><div class="sidebar-content"><div id="bookmarksContainer">
    <div class="chat-project" id="head"></div>
    <div class="bookmark in-project" id="one"></div><div class="bookmark in-project" id="two" style="color: red"></div>
    <button class="chat-project-empty" id="more"></button>
    <div class="bookmark" id="below"></div></div></div></div>` });
  const list = document.getElementById("bookmarksContainer"), $ = id => document.getElementById(id) || more;
  const more = document.getElementById("more");
  const made = [];
  let at = 1;
  const flows = node => !node.hidden && !node.classList.contains("is-folding") && !node.classList.contains("is-folded");
  window.Element.prototype.getBoundingClientRect = function () {
    const box = (top, height) => ({ top, bottom: top + height, height, left: 0, width: 200 });
    if (!list.contains(this) || this === list) return box(0, this === list ? 0 : 600);
    if (!flows(this) && !this.classList.contains("is-folding")) return box(0, 0);
    const top = this.classList.contains("is-folding") ? parseFloat(this.style.top)
      : [...list.children].filter(flows).indexOf(this) * ROW;
    // Where a glide on its way shows it.
    const glide = made.findLast(item => item.node === this && item.live && item.frames[0].transform);
    return box(top + (glide ? parseFloat(glide.frames[0].transform.slice(11)) * (1 - at) : 0), ROW);
  };
  window.Element.prototype.getClientRects = function () { return this.getBoundingClientRect().height ? [1] : []; };
  window.Element.prototype.animate = function (frames, options) {
    const item = { node: this, frames, options, live: true, cancel() { item.live = false; }, effect: { getComputedTiming: () => ({ progress: at }) } };
    item.finished = new Promise(resolve => { item.finish = resolve; });
    made.push(item);
    return item;
  };
  window.App.motion = { ms: name => name === "state" ? 200 : 320, ease: name => name, reduced: () => reduced };
  const rows = [$("one"), $("two")];
  const fold = closed => () => {
    rows.forEach(row => row.classList.toggle("is-folded", closed));
    if (closed) more.remove(); else list.insertBefore(more, $("below"));
  };
  const run = closed => window.App.sidebarGlide.run(fold(closed), { head: $("head") });
  const live = () => made.filter(item => item.live);
  const of = (node, name) => live().find(item => item.node === node && item.frames[0][name])?.frames.map(frame => frame[name]);
  return { $, list, live, of, rows, run, more, to: value => { at = value; }, end: async () => { live().forEach(item => item.finish()); await new Promise(resolve => setTimeout(resolve)); } };
}

describe("App.sidebarGlide", () => {
  it("has the list as it stays at once, and only shows the way there, all for the same time", async () => {
    const { $, list, live, of, rows, run, more, end } = boot();
    run(true);
    expect(rows.every(row => row.matches(".is-folded.is-folding") && row.inert)).toBe(true);
    expect(of($("below"), "transform")).toEqual(["translateY(90px)", "translateY(0px)"]);
    // The edge starts at the group's end and stops at its head's, on every row.
    expect(of(rows[1], "clipPath")).toEqual(["inset(-24px 0px -30.00px 0px)", "inset(-24px 0px 60.00px 0px)"]);
    expect([rows[1].style.top, more.style.top, more.parentNode]).toEqual(["60px", "90px", list]);
    expect(new Set(live().map(item => `${item.options.duration} ${item.options.easing}`))).toEqual(new Set(["200 glide"]));
    await end();
    expect([list.querySelectorAll(".is-folding, [inert]").length, live().length, more.isConnected]).toEqual([0, 0, false]);
    expect([rows[0].getAttribute("style"), rows[1].getAttribute("style")]).toEqual([null, "color: red"]);
  });

  it("turns around from where the list is seen to stand", async () => {
    const { $, list, of, rows, run, more, to, end } = boot();
    run(true);
    to(0.5);
    run(false);
    // Half of 90px was gone.
    expect(of($("below"), "transform")).toEqual(["translateY(-45px)", "translateY(0px)"]);
    expect(of(rows[1], "clipPath")).toEqual(["inset(-24px 0px 15.00px 0px)", "inset(-24px 0px -30.00px 0px)"]);
    expect([list.querySelectorAll(".is-folding").length, more.isConnected, more.inert]).toEqual([0, true, false]);
    to(1);
    await end();
    expect([...list.children].map(node => node.id)).toEqual(["head", "one", "two", "more", "below"]);
  });

  it("does not measure rows or start animations behind the chat", () => {
    const { list, live, rows, run } = boot();
    list.closest(".sidebar").classList.add("collapsed");
    for (const row of rows) row.getBoundingClientRect = () => { throw new Error("measured hidden row"); };
    run(true);
    expect(rows.every(row => row.classList.contains("is-folded"))).toBe(true);
    expect(live()).toHaveLength(0);
  });

  it("moves nothing where motion is reduced", () => {
    const { list, live, rows, run } = boot({ reduced: true });
    run(true);
    expect(rows.every(row => row.classList.contains("is-folded"))).toBe(true);
    expect([live().length, list.querySelectorAll(".is-folding").length]).toEqual([0, 0]);
  });
});
