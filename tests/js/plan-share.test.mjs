/**
 * What of a chat on the user's computer goes out with "Share"
 * (static/js/plan-share.js): the question as typed, the answer without what
 * names the computer, its public sources, and nothing else of the turn.
 */
import { describe, expect, it, vi } from "vitest";
import { loadScripts } from "./helpers/appWindow.mjs";

const planOf = id => /^plan:([a-z]+):/.exec(id)?.[1] || "";
const { window } = loadScripts(["static/js/line-notes.js", "static/js/composer-quote.js", "static/js/link-credentials.js", "static/js/plan-share.js"], { before(win) {
  win.App = { connect: { planOf }, t: (text, vars = {}) => text.replace(/\{(\w+)\}/g, (_, name) => vars[name]) };
} });
const { App } = window;

const ANSWER = "Done.";
const turn = (consensus = ANSWER, more = {}) => ({ id: "t1", question: "What did you change?", consensus, status: "completed", completed_at: "2026-12-24T10:00:00Z",
  ...more, agent_settings: { model_id: "plan:claude:opus", label: "Claude Opus 5.6", answered_model: "claude-opus-5-6", device_id: "d1", project: { id: "f".repeat(12), name: "roesterei-shop", access: "folder" }, ...more.agent_settings } });
const place = { devices: ["Annas MacBook Pro", "Mac"], folder: "roesterei-shop" };
const said = (text, more, where = place) => App.planShare.draft(turn(text, more), where).body.answer;

describe("what is sent", () => {
  it("is a question, an answer, public sources and whose model it was, and no other part of the turn", () => {
    const { body } = App.planShare.draft(turn("Fixed. [S1]", {
      sources: [{ id: "S1", title: "Docs", url: "https://example.com/docs", snippet: "secret snippet" }], made_images: 2,
      agent_activity: [{ kind: "tool", name: "command", command: "rm -rf /Users/anna/old", output: "marker-output" }, { kind: "note", text: "marker-note" }],
      agent_memory: [{ op: "add", text: "marker-memory" }], attachments: [{ id: "f1", name: "marker-attachment.pdf" }],
      changes: { files: [{ path: "src/marker-file.js", kind: "changed" }], more: 0 }, agent_review: { reviews: ["marker-review"] },
      agent_settings: { file_ids: ["marker-id"] }, plan_chat: "pc_d1_" + "a".repeat(32),
    }), place);
    expect(body).toEqual({ question: "What did you change?", answer: "Fixed. [S1]", sources: [{ id: "S1", title: "Docs", url: "https://example.com/docs" }],
      plan: "claude", label: "Claude Opus 5.6", answered_at: "2026-12-24T10:00:00Z", pictures: 2 });
    expect(JSON.stringify(body)).not.toMatch(/marker|secret|anna|roesterei|MacBook|pc_/i);
  });

  it("is nothing without an answer, and never more than the server takes", () => {
    expect(App.planShare.draft(turn(" \n"), place)).toBeNull();
    const { body } = App.planShare.draft(turn("a".repeat(150000), { question: "q".repeat(5000) }), place);
    expect(body.question).toHaveLength(2000);
    expect(body.answer.length).toBeLessThanOrEqual(100000);
  });

  it("has the typed words of a question, not the passages and lines that hang on it", () => {
    App.quote.set("From the earlier answer in /Users/anna/geheim");
    const question = App.quote.compose("Why this?");
    expect(App.planShare.draft(turn(ANSWER, { question }), place).body.question).toBe("Why this?");
    const notes = App.lineNotes.compose([{ path: "src/private/a.js", first: 3, last: 4, before: false, text: "Shorter, please.", lines: [["+", "const key = 1;"]] }]);
    const { body } = App.planShare.draft(turn(ANSWER, { question: `Look at this.\n\n${notes}` }), place);
    expect(body.question).toBe("Look at this.\n\nShorter, please.");
  });
});

describe("a path", () => {
  it.each([
    ["It is in /Users/anna/roesterei-shop/src/cart.js.", "It is in …/cart.js."],
    ["It is in /Users/anna/roesterei-shop.", "It is in …."],
    ["See `/home/anna/shop/a.py:12`, please", "See `…/a.py:12`, please"],
    ["Saved to ~/Documents/Steuer 2025/bescheid.pdf (new).", "Saved to …/bescheid.pdf (new)."],
    ["Open `~/Documents/Steuer 2025` first", "Open `…` first"],
    ["cd /Users/anna/Umzug\\ 2025 && open mietvertrag.pdf", "cd … && open mietvertrag.pdf"],
    ["open ~/Meine\\ Briefe/An\\ Oma.pdf", "open …/An Oma.pdf"],
    ["cd ~/Documents/briefe && cat lib/a.js", "cd … && cat "],
    ["Open src/checkout/Meine\\ Sachen/a.js", "Open …/a.js"],
    ["cp ~/Documents/briefe -r lib/a.js", "cp … -r "],
    ["Open \"/Users/anna/Meine Ablage\" first", "Open \"…\" first"],
    ["C:\\Users\\Anna\\Shop\\app.ts and D:\\Kunden\\Meier\\", "…/app.ts and …"],
    ["%USERPROFILE%\\Shop\\app.ts, $HOME/shop/x.sh", "…/x.sh"],
    ["file:///Users/anna/Meine%20Ablage/a.html", "…/a.html"],
    ["Look into /Volumes/Backup/fotos and /private/var/folders/x1/T/y", "Look into … and …"],
    ["The folder src/checkout/payment/ and the file src/checkout/pay.ts", "The folder … and the file …/pay.ts"],
    ["a/src/checkout/pay.ts#L10-L20", "…/pay.ts#L10-L20"],
    ["src/checkout/pay.ts:10-20 and src/app/[id]/page.tsx", "…/pay.ts:10-20 and …/page.tsx"],
    ["(/Volumes/USB Stick/Fotos 2024/a.jpg)", "(…/a.jpg)"],
    ["**~/.config/gh/hosts.yml**", "**…/hosts.yml**"],
  ])("%s", (text, kept) => {
    const files = { changes: { files: [{ path: "src/checkout/payment/card.ts" }, { path: "src/checkout/pay.ts" }], more: 0 } };
    expect(said(text, files)).toContain(kept);
    expect(said(text, files)).not.toMatch(/anna|Steuer|Meine|Kunden|Meier|checkout\/|roesterei/i);
  });

  it("is taken out of code as well", () => {
    expect(said("Run:\n\n```sh\ncd /Users/anna/shop && npm test -- src/checkout/pay.test.ts\n```", { changes: { files: [{ path: "src/checkout/pay.test.ts" }], more: 0 } }))
      .toBe("Run:\n\n```sh\ncd … && npm test -- …/pay.test.ts\n```");
    // An open block at the very end is code, too.
    expect(said("```\n/Users/anna/a.txt")).toBe("```\n…/a.txt");
  });

  it("is one where the work was, too", () => {
    const work = { agent_activity: [{ kind: "tool", name: "command", command: "cd /daten/kunden && ls" }, { kind: "tool", name: "read", path: "/daten/kunden/liste.csv" }] };
    expect(said("I read /daten/kunden/liste.csv.", work)).toBe("I read …/liste.csv.");
  });

  it("stays where it is general knowledge or no path at all", () => {
    for (const text of ["Edit /etc/nginx/nginx.conf and restart.", "Call `GET /api/users/42`.", "Use TCP/IP and/or HTTP/2.", "Import `lodash/fp`.",
      "See https://example.com/home/anna/a.html", "It costs 3/4 of that.", "Install Node.js/Express.js", "```js\nimport cart from \"./cart.js\";\nimport a from \"lib/a.js\";\n```",
      "The ratio is ~5/10.", "`~` is the home folder"]) expect(said(text)).toBe(text);
  });

  it("inside the project is only one in a chat that works in files", () => {
    expect(said("Create src/app/main.py", { agent_settings: { project: { id: "", name: "", access: "own" } } }, { devices: [], folder: "" })).toBe("Create src/app/main.py");
    expect(said("Create src/app/main.py")).toBe("Create …/main.py");
  });
});

describe("a name", () => {
  it.each([
    ["Everything in roesterei-shop is green.", "Everything in … is green."],
    ["On Annas MacBook Pro it runs, on annas-macbook-pro.local too.", "On … it runs, on … too."],
    ["anna@Annas-MacBook-Pro shop %", "… shop %"],
    ["```\n[jo@studio-7 ~]$ ls\njo@studio-7:~/x$ pwd\n```", "```\n[… ~]$ ls\n…:~/x$ pwd\n```"],
    ["Write to jo@example.com for 5 % off.", "Write to jo@example.com for 5 % off."],
    ["The router at 192.168.178.1 and http://nas.local:5000/x", "The router at … and …"],
  ])("%s", (text, kept) => {
    expect(said(text, { agent_activity: [{ kind: "tool", name: "command", command: "ls /Users/anna/x" }] })).toBe(kept);
  });

  it("that is an everyday word goes only where it stands as a name", () => {
    const shop = { devices: ["Mac"], folder: "shop" };
    expect(said("The shop opens on a Mac. The folder shop and `shop` are new.", {}, shop)).toBe("The shop opens on a Mac. The folder … and `…` are new.");
  });

  it("stays where the person wrote it in the question", () => {
    const question = "Is /Users/anna/roesterei-shop/a.js on Annas MacBook Pro fine?";
    expect(said("/Users/anna/roesterei-shop/a.js in roesterei-shop on Annas MacBook Pro is fine.", { question }))
      .toBe("/Users/anna/roesterei-shop/a.js in roesterei-shop on Annas MacBook Pro is fine.");
    // Another path below it is not what they wrote.
    expect(said("/Users/anna/roesterei-shop/geheim/b.js", { question })).toBe("…/b.js");
  });
});

describe("links and pictures", () => {
  it.each([
    ["[cart.js](src/cart.js) and [cart](/Users/anna/shop/cart.js:3)", "cart.js and cart"],
    ["[the page](http://localhost:3000/) runs", "the page runs"],
    ["[docs](https://example.com/a_(b) \"/Users/anna/x\")", "[docs](https://example.com/a_(b))"],
    ["[login](https://me:pw@example.com/) [file](https://files.example.com/a?token=1)", "login … file"],
    ["[a][x] and [b][y]\n\n[x]: file:///Users/anna/a.md\n[y]: https://example.com/b \"T\"", "a and [b][y]\n\n[y]: https://example.com/b"],
    ["Before ![shot](picture:p1) after ![b](/Users/anna/b.png) <img src=\"/Users/anna/c.png\">", "Before  after "],
    ["https://me:pw@example.com/x and https://example.com/a?api_key=123.", "https://…@example.com/x and https://example.com/a?…."],
    ["[Sign in](https://app.example.com/cb#access_token=abc=123) or https://app.example.com/cb#id_token=abc=123", "Sign in … or https://app.example.com/cb#…"],
    ["[Part 2](https://example.com/a#part-2) and https://example.com/a#:~:text=token", "[Part 2](https://example.com/a#part-2) and https://example.com/a#:~:text=token"],
    ["Open http://localhost:8888/lab?token=abc=123", "Open http://localhost:8888/lab?…"],
    ["It runs on http://localhost:3000/cart.", "It runs on http://localhost:3000/cart."],
    ["postgres://shop:geheim@db.example.com/main", "postgres://…@db.example.com/main"],
  ])("%s", (text, kept) => {
    expect(said(text)).toBe(kept.trim());
    expect(said(text)).not.toMatch(/anna|:pw|geheim|=123/);
  });

  it("only public sources go along, and a citation of another one goes with it", () => {
    const { body } = App.planShare.draft(turn("One [S1, S2], two [S2].", { sources: [
      { id: "S1", title: "A", url: "https://example.com/" }, { id: "S2", title: "B", url: "http://192.168.0.4/" }, { id: "S3", title: "C", url: "file:///a" }] }), place);
    expect(body.sources).toEqual([{ id: "S1", title: "A", url: "https://example.com/" }]);
    expect(body.answer).toBe("One [S1], two .");
  });

  it("a source and a question go without sign-in details, also where the person typed them, and the preview says so", () => {
    const address = "https://app.example.com/cb#access_token=abc123", drawn = App.planShare.draft(turn(`See ${address} [S1]`, {
      question: `Is ${address} right?`, sources: [{ id: "S1", title: `At ${address}`, url: address }] }), place);
    expect(drawn.body).toMatchObject({ question: "Is https://app.example.com/cb#… right?", answer: "See https://app.example.com/cb#… [S1]",
      sources: [{ id: "S1", title: "At https://app.example.com/cb#…", url: "https://app.example.com/cb" }] });
    expect(drawn.signsIn).toBe(true);
    expect(App.planShare.draft(turn("See https://example.com/a#part-2"), place).signsIn).toBe(false);
  });

  it("a code sample keeps its brackets", () => {
    const code = "```js\nconst x = list[0](a); // [S1] ![a](b)\n```\n\nUse `a[1](b)`.";
    expect(said(code)).toBe(code);
  });
});

it("draws up a long answer at once", () => {
  const long = Array.from({ length: 1500 }, (_, i) => `Line ${i} in /Users/anna/roesterei-shop/src/a${i}.js with \`x/y\` and [l](https://example.com/${i}).`).join("\n");
  const start = performance.now();
  expect(said(long)).not.toMatch(/anna|roesterei/);
  expect(performance.now() - start).toBeLessThan(1500);
});

describe("what the person sees before the click", () => {
  function opened(given) {
    const open = vi.fn(), request = vi.fn(async () => ({ result_id: "r1" }));
    window.injectMarkdown = (el, md) => { el.textContent = md; };
    Object.assign(App, { sharedModal: { open, request }, toast: vi.fn(), connect: { planOf, devices: () => [{ name: "Annas MacBook Pro" }], project: () => null } });
    App.planShare.open(given);
    return { open, request, options: open.mock.calls[0]?.[1] };
  }
  it("is exactly what is sent, with the places marked, and nothing leaves before it", async () => {
    const { request, options } = opened(turn("In /Users/anna/roesterei-shop/cart.js. ![x](picture:p1)", { made_images: 1, agent_review: {}, plan_chat: "pc_d1_1", sources: [{ id: "S1", title: "Docs", url: "https://example.com/d" }] }));
    const view = window.document.createElement("div");
    view.append(options.preview());
    expect(request).not.toHaveBeenCalled();
    await options.prepare(4);
    const [method, path, body, epoch] = request.mock.calls[0];
    expect([method, path, epoch]).toEqual(["POST", "/agent/connect/share-result", 4]);
    expect(view.querySelector(".plan-share-question").textContent).toBe(body.question);
    expect(view.querySelector(".plan-share-answer").textContent.trim()).toBe(body.answer);
    expect([...view.querySelectorAll("mark")].map(node => node.textContent)).toEqual(["…"]);
    expect([...view.querySelectorAll(".plan-share-sources a")].map(node => [node.textContent, node.href])).toEqual([["Docs", "https://example.com/d"]]);
    expect(view.querySelector(".plan-share-notes").textContent).toMatch(/named a path.*noted stays/);
    expect(options.pictures).toMatchObject({ expected: 1, required: false });
    expect(view.textContent).toMatch(/go to consens\.io and become a public page/);
  });
  it("shows where the target of a link was left out, in the question, too", () => {
    const view = window.document.createElement("div");
    view.append(opened(turn("[Sign in](https://app.example.com/#token=abc123)", { question: "https://me:pw1@app.example.com/ ?" })).options.preview());
    expect(view.querySelector(".plan-share-answer").innerHTML).toBe('Sign in <mark class="plan-share-gap">…</mark>');
    expect(view.querySelector(".plan-share-question").textContent).toBe("https://…@app.example.com/ ?");
    expect(view.querySelectorAll(".plan-share-question mark")).toHaveLength(1);
    expect(view.querySelector(".plan-share-notes").textContent).toMatch(/Passwords and access keys in links are left out\./);
  });
  it("says nothing of what was not there", () => {
    const view = window.document.createElement("div");
    view.append(opened(turn("All fine.")).options.preview());
    expect(view.querySelector(".plan-share-notes")).toBeNull();
    expect(view.querySelector(".plan-share-sources")).toBeNull();
  });
  it("is a word where there is no answer yet", () => {
    expect(opened(turn("")).open).not.toHaveBeenCalled();
    expect(App.toast).toHaveBeenCalled();
  });
});

describe("an answer whose conversation went on at consens", () => {
  const steps = { changes: { files: [{ path: "src/shop/cart.js" }, { path: "docs/other/plan.md" }], more: 0 },
    agent_activity: [{ kind: "tool", name: "command", command: "cd /data/shops && ls /Users/anna" }] };
  const written = ["In src/shop/cart.js and `shop/cart.js`, beside lib/cart.js.", "```js", "import a from 'lib/cart.js'; // src/shop/cart.js", "```",
    "On Annas-MacBook-Pro in roesterei-shop: /data/shops/a.txt, anna@example, /Users/anna/x/y.md, /tmp/work/z.txt"].join("\n");
  // What the other side keeps of it: no steps, no folder, and here another computer.
  const names = value => { Object.assign(App, { connect: { planOf, devices: () => [{ name: "Annas MacBook Pro" }, { name: "Werkstatt" }], project: () => ({ name: "roesterei-shop" }) } }); return App.planShare.names(value); };
  const moved = (value, more = {}) => ({ id: "t1", question: value.question, consensus: value.consensus, status: "completed", sources: value.sources, answer_origin: "plan",
    agent_settings: { model_id: "plan:claude:opus", label: "Claude Opus 5.6" }, place_names: JSON.parse(JSON.stringify(names(value))), ...more });

  it("loses the same words as in its own chat, on every further move, too", () => {
    const own = turn(written, { ...steps, plan_chat: "pc_d1_" + "a".repeat(32) }), there = App.planShare.draft(own, place).body.answer;
    expect(there).not.toMatch(/anna|roesterei|src|data|work/i);
    const once = moved(own);
    expect(App.planShare.draft(once, { devices: ["iMac von Jo"] }).body.answer).toBe(there);
    expect(App.planShare.draft(moved(once), {}).body.answer).toBe(there);
    expect(App.planShare.draft(moved({ ...once, plan_chat: "pc_d2_" + "b".repeat(32) }), {}).body.answer).toBe(there);
  });

  it("takes along only what its words show anyway", () => {
    const told = names(turn(written, steps));
    expect(told).toEqual({ reaches: true, folder: "roesterei-shop", devices: ["Annas-MacBook-Pro"], users: ["anna"], roots: ["data"], files: ["src/shop/cart.js"] });
    expect(names(turn("In shop/cart.js and docs/other/.", steps)).files).toEqual(["…/shop/cart.js", "docs/other/"]);
    expect(names(turn("All fine.", steps))).toEqual({ reaches: true, folder: "", devices: [], users: [], roots: [], files: [] });
  });

  it("is cleaned as one of any folder where nothing is known of its chat", () => {
    expect(App.planShare.draft(moved(turn("In src/shop/cart.js."), { place_names: undefined }), {}).body.answer).toBe("In …/cart.js.");
    const plain = turn("In src/shop/cart.js.", { agent_settings: { project: undefined } });
    expect(App.planShare.draft(moved(plain), {}).body.answer).toBe("In src/shop/cart.js.");
  });

  it("is shown first and then handed in for this answer of this chat", async () => {
    const open = vi.fn(), request = vi.fn(async () => ({ result_id: "r1" }));
    window.injectMarkdown = (el, md) => { el.textContent = md; };
    const given = moved(turn("In /Users/anna/x/a.md."));
    Object.assign(App, { sharedModal: { open, request } });
    App.planShare.open(given, { chatId: "c1" });
    const [, options] = open.mock.calls[0], view = window.document.createElement("div");
    view.append(options.preview());
    expect(view.textContent).toMatch(/^The question and this answer become a public page/);
    await options.prepare(1);
    expect(request.mock.calls[0].slice(0, 3)).toEqual(["POST", "/agent/chats/c1/turns/t1/share-result", expect.objectContaining({ answer: "In …/a.md." })]);
  });
});

it("answer evidence: a shared answer names the actual model", () => {
  const agent_settings = { label: "Claude Opus 5.7", answered_model: "claude-opus-5-7", rerouted: { to: "Claude Opus 5.7" } };
  expect(App.planShare.draft(turn(ANSWER, { agent_settings }), place).body.label).toBe("Claude Opus 5.7");
});

it("sharing a legacy response cannot assert a version", () => {
  expect(App.planShare.draft(turn(ANSWER, { agent_settings: { label: "Claude Opus 5.6", answered_model: undefined } }), place).body.label).toBe("Claude Opus");
});

it("legacy Claude names and a conflicting label in a shared reply", () => {
  const draft = answered_model => App.planShare.draft(turn(ANSWER, { agent_settings: { model_id: "", label: "Claude Opus 5.6", answered_model } }), place).body;
  expect(draft().label).toBe("Claude Opus");
  expect(draft("claude-opus-5-7").label).toBe("Claude Opus 5.7");
});
