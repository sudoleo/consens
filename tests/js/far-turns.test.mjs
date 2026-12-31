import { describe, expect, it } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

// Turns far from the window are skipped at the height they were laid out
// with. What can go wrong: a height that is no longer true, and text that
// moves under the reader when a turn comes back.

function chat({ able = true, turns = 3 } = {}) {
  const seen = { observers: [], sizes: [], loaded: [] };
  const app = loadScripts(["static/js/far-turns.js"], {
    body: `<div id="threadHistory">${'<article class="thread-history-turn"></article>'.repeat(turns)}</div>`,
    before(window) {
      window.App = {};
      window.CSS = { supports: () => able };
      window.IntersectionObserver = class {
        constructor(report, options) { Object.assign(this, { report, options, nodes: [] }); seen.observers.push(this); }
        observe(node) { this.nodes.push(node); }
        unobserve(node) { this.nodes = this.nodes.filter(other => other !== node); }
      };
      window.ResizeObserver = class {
        constructor(report) { this.report = report; seen.sizes.push(this); }
        observe() {}
        unobserve() {}
      };
      Object.defineProperty(window.document, "fonts", { value: { addEventListener: (_, run) => seen.loaded.push(run) } });
      window.scrollBy = ({ top }) => { window.scrollY += top; };
    },
  });
  const { window, document } = app;
  const history = document.getElementById("threadHistory");
  const nodes = [...history.children];
  window.App.farTurns.watch(history);
  const near = seen.observers[0];
  const report = (target, isIntersecting, height = 400) => near.report([{ target, isIntersecting, boundingClientRect: { height } }]);
  const wide = width => seen.sizes[0].report([{ contentRect: { width } }]);
  return { window, document, history, nodes, near, report, wide, loaded: seen.loaded, seen };
}
const far = node => node.classList.contains("is-far");
const later = ms => new Promise(resolve => setTimeout(resolve, ms));

describe("App.farTurns", () => {
  it("observes only the inserted turns on prepend and forgets them on replacement", () => {
    const { window, document, history, nodes, near } = chat();
    const added = document.createElement("article");
    added.className = "thread-history-turn";
    history.prepend(added);
    window.App.farTurns.watch(history, [added]);
    expect(near.nodes).toEqual([...nodes, added]);
    history.replaceChildren(nodes[1]);
    window.App.farTurns.watch(history);
    expect(near.nodes).toEqual([nodes[1]]);
  });

  it("measures a project's chat only after it becomes visible", () => {
    const { window, document, nodes, report } = chat();
    document.body.classList.add("is-watch-view", "is-project-view");
    report(nodes[0], false, 710);
    expect(far(nodes[0])).toBe(false);
    document.body.classList.remove("is-watch-view", "is-project-view");
    window.dispatchEvent(new window.Event("consensio:view-changed"));
    report(nodes[0], false, 434);
    expect(nodes[0].style.getPropertyValue("--turn-height")).toBe("434px");
  });

  it("skips a far turn at the height it was laid out with, and wakes it before it comes into view", () => {
    const { nodes, near, report } = chat();
    expect(parseInt(near.options.rootMargin, 10)).toBeGreaterThanOrEqual(1000);
    report(nodes[0], false, 412.5);
    expect(far(nodes[0])).toBe(true);
    expect(nodes[0].style.getPropertyValue("--turn-height")).toBe("412.5px");
    report(nodes[0], true);
    expect(far(nodes[0])).toBe(false);
    expect(nodes[0].style.getPropertyValue("--turn-height")).toBe("");
  });

  it("leaves a turn alone that has no height: folded, or under the Watches page", () => {
    const { nodes, report } = chat();
    report(nodes[0], false, 0);
    expect(far(nodes[0])).toBe(false);
  });

  it("keeps the text in view in place when a turn above comes back with another height", () => {
    const { window, nodes, report } = chat();
    let bottom = 1000;
    nodes[0].getBoundingClientRect = () => ({ bottom: bottom - window.scrollY });
    window.scrollY = 5000;
    report(nodes[0], false);
    // A mark came late: 60px more. The class stands for the old height.
    const { classList } = nodes[0];
    const remove = classList.remove.bind(classList);
    classList.remove = name => { remove(name); bottom = 1060; };
    report(nodes[0], true);
    expect(window.scrollY).toBe(5060);
  });

  it("wakes a whole flick together, correcting the combined shift just once", () => {
    const { window, nodes, near, report } = chat();
    let writes = 0, reads = 0;
    window.scrollY = 5000;
    window.scrollBy = ({ top }) => { writes++; window.scrollY += top; };
    nodes.forEach((node, i) => {
      report(node, false);
      node.getBoundingClientRect = () => {
        reads++;
        const added = nodes.slice(0, i + 1).filter(other => !far(other)).length * 60;
        return { bottom: 4500 + 300 * i + added - window.scrollY };
      };
    });
    near.report([...nodes].map((target, i) => ({ target, isIntersecting: true,
      boundingClientRect: { bottom: 4500 + 300 * i - window.scrollY + 40 } })).reverse());
    expect(window.scrollY).toBe(5120);
    expect(writes).toBe(1);
    expect(reads).toBe(2);
  });

  it("moves nothing for a turn below the top of the window", () => {
    const { window, nodes, report } = chat();
    let bottom = 7000;
    nodes[0].getBoundingClientRect = () => ({ bottom: bottom - window.scrollY });
    window.scrollY = 5000;
    report(nodes[0], false);
    const { classList } = nodes[0];
    const remove = classList.remove.bind(classList);
    classList.remove = name => { remove(name); bottom = 7060; };
    report(nodes[0], true);
    expect(window.scrollY).toBe(5000);
  });

  it("measures again after a new width and after new letters, never with the old heights", async () => {
    const { nodes, near, report, wide, loaded } = chat();
    wide(700);
    report(nodes[0], false);
    wide(700);
    expect(far(nodes[0])).toBe(true);
    wide(0);
    expect(far(nodes[0])).toBe(true);
    for (const change of [() => wide(500), () => loaded.forEach(run => run())]) {
      report(nodes[0], false);
      change();
      expect(nodes.some(far)).toBe(false);
      // Reported while the window still changes: not a height to keep.
      report(nodes[0], false);
      expect(far(nodes[0])).toBe(false);
      near.nodes = [];
      await later(300);
      expect(near.nodes).toEqual(nodes);
    }
  });

  it("watches new turns once and lets go of removed ones", () => {
    const { window, document, history, nodes, near } = chat();
    const added = document.createElement("article");
    added.className = "thread-history-turn";
    history.append(added);
    window.App.farTurns.watch(history);
    expect(near.nodes).toEqual([...nodes, added]);
    history.replaceChildren();
    window.App.farTurns.watch(history);
    expect(near.nodes).toEqual([]);
  });

  it("does nothing in a browser that cannot skip", () => {
    const { window, history, seen } = chat({ able: false });
    expect(seen.observers).toHaveLength(0);
    expect(() => window.App.farTurns.watch(history)).not.toThrow();
  });
});
