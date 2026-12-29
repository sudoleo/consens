import { describe, expect, it } from "vitest";

import { loadScripts } from "./helpers/appWindow.mjs";

// The list as a browser would lay it out: 30px a row, one under the other.
const ROW = 30;

function boot({ reduced = false } = {}) {
  const { window, document } = loadScripts(["static/js/sidebar-glide.js"], { body: `<div class="sidebar"><div class="sidebar-content"><div id="bookmarksContainer">
    <div class="bookmark" id="top" data-id="top"></div>
    <div class="bookmark" id="one" data-id="one"></div><div class="bookmark" id="two" data-id="two" style="color: red"></div>
    <div class="bookmark" id="below" data-id="below"></div></div></div></div>` });
  const list = document.getElementById("bookmarksContainer"), $ = id => document.getElementById(id);
  const made = [];
  let at = 1;
  const flows = node => !node.hidden && !node.classList.contains("is-ghost") && !node.classList.contains("is-folded");
  window.Element.prototype.getBoundingClientRect = function () {
    const box = (top, height) => ({ top, bottom: top + height, height, left: 0, width: 200 });
    if (!list.contains(this) || this === list) return box(0, this === list ? 0 : 600);
    if (!flows(this)) return box(0, 0);
    // Where a glide on its way shows it.
    const glide = made.findLast(item => item.node === this && item.live && item.frames[0].transform);
    return box([...list.children].filter(flows).indexOf(this) * ROW
      + (glide ? parseFloat(glide.frames[0].transform.slice(11)) * (1 - at) : 0), ROW);
  };
  window.Element.prototype.animate = function (frames, options) {
    const item = { node: this, frames, options, live: true, cancel() { item.live = false; } };
    item.finished = new Promise(resolve => { item.finish = resolve; });
    made.push(item);
    return item;
  };
  window.App.motion = { ms: name => name === "state" ? 200 : 320, ease: name => name, reduced: () => reduced };
  const rows = [$("one"), $("two")];
  const run = away => window.App.sidebarGlide.run(() => rows.forEach(row => row.classList.toggle("is-folded", away)), { rows: true });
  const live = () => made.filter(item => item.live);
  const of = (node, name) => live().find(item => item.node === node && item.frames[0][name])?.frames.map(frame => frame[name]);
  const ghosts = () => [...list.querySelectorAll(".is-ghost")];
  return { window, $, list, live, of, rows, run, ghosts, to: value => { at = value; }, end: async () => { live().forEach(item => item.finish()); await new Promise(resolve => setTimeout(resolve)); } };
}

describe("App.sidebarGlide", () => {
  it("has the list as it stays at once, and only shows the way there, all for the same time", async () => {
    const { $, live, of, rows, run, ghosts, end } = boot();
    run(true);
    expect(rows.every(row => row.classList.contains("is-folded"))).toBe(true);
    // The chat below closes over them, and pictures of the two go with its edge.
    expect(of($("below"), "transform")).toEqual(["translateY(60px)", "translateY(0px)"]);
    expect(ghosts().map(ghost => [ghost.inert, ghost.getAttribute("aria-hidden"), ghost.dataset.id, ghost.style.top])).toEqual([[true, "true", undefined, "30px"], [true, "true", undefined, "60px"]]);
    expect(of(ghosts()[1], "clipPath")).toEqual(["inset(0px 0px 0.00px 0px)", "inset(0px 0px 60.00px 0px)"]);
    expect(new Set(live().map(item => `${item.options.duration} ${item.options.easing}`))).toEqual(new Set(["320 glide"]));
    await end();
    expect([ghosts().length, live().length]).toEqual([0, 0]);
    run(false);
    expect(of($("below"), "transform")).toEqual(["translateY(-60px)", "translateY(0px)"]);
    expect(of(rows[0], "clipPath")).toEqual(["inset(0px 0px 30.00px 0px)", "inset(0px 0px -30.00px 0px)"]);
  });

  it("closes the gap without cloning a chat that already slid out of History", () => {
    const { window, $, of, ghosts } = boot();
    const row = $("two");
    row.dataset.swipe = "out";
    window.App.sidebarGlide.run(() => row.remove(), { rows: true });
    expect(ghosts().length).toBe(0);
    expect(of($("below"), "transform")).toEqual(["translateY(30px)", "translateY(0px)"]);
  });

  it("turns around from where the list is seen to stand", () => {
    const { $, of, run, ghosts, to } = boot();
    run(true);
    to(0.5);
    run(false);
    // Half of 60px was gone.
    expect(of($("below"), "transform")).toEqual(["translateY(-30px)", "translateY(0px)"]);
    expect(ghosts()).toHaveLength(0);
  });

  it("lifts a chat with a new message over the others", () => {
    const { window, $, list, of } = boot();
    const show = window.App.sidebarGlide.begin({ lifted: [$("below")] });
    list.prepend($("below"));
    show();
    expect(of($("below"), "transform")).toEqual(["translateY(90px)", "translateY(0px)"]);
    expect([of($("below"), "zIndex"), of($("top"), "zIndex")]).toEqual([[1, 1], undefined]);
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
    const { live, rows, run, ghosts } = boot({ reduced: true });
    run(true);
    expect(rows.every(row => row.classList.contains("is-folded"))).toBe(true);
    expect([live().length, ghosts().length]).toEqual([0, 0]);
  });
});
