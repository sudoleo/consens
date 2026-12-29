/**
 * What the admin page shows after an action is what is true after it.
 *
 * The count of reported pages comes from the server and is asked anew after
 * every review or deletion, under any filter: the Overview never asks for a
 * review that was done.
 * And a preset pick redrew the whole Models tab, because the guard looked for
 * a select the preset's own redraw had already taken off the page.
 *
 * admin.js imports the Firebase SDK from a CDN and cannot be imported here;
 * the sections run as classic scripts against constructed API answers.
 */

import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";
import { JSDOM } from "jsdom";

import { ROOT } from "./helpers/appWindow.mjs";

const SOURCE = readFileSync(path.join(ROOT, "static/js/admin.js"), "utf8");

function section(from, to) {
    const start = SOURCE.indexOf(from);
    const end = SOURCE.indexOf(to, start);
    if (start < 0 || end <= start) throw new Error(`${from} not found in static/js/admin.js`);
    return SOURCE.slice(start, end);
}

function boot(body, lines) {
    const dom = new JSDOM(`<!doctype html><html><body>${body}</body></html>`,
        { runScripts: "dangerously", url: "https://consens.io/admin" });
    const script = dom.window.document.createElement("script");
    script.textContent = lines.join("\n");
    dom.window.document.body.appendChild(script);
    return dom.window;
}

// "Needs you" and the menu's counts are the server's (GET /api/admin/overview,
// the list the owner's iPhone widget shows); the page draws what it says.
const OVERVIEW = [
    '<span class="admin-tab-count" data-count="pages"></span><span class="admin-tab-count" data-count="watches"></span>',
    '<p id="overviewDate"></p><ul id="overviewAttention"></ul><div id="overviewAgentBars"></div>',
    '<strong id="overviewAgentToday"></strong><p id="overviewAgentNote"></p>',
    '<p id="overviewReadsNote"></p><ul id="overviewReads"></ul>',
].join("");
const OVERVIEW_STUBS = [
    "var modelsLoadError = null; var elevatedAccounts = null; var agentWatchList = null;",
    "const agentWatchFailing = watch => watch.failing === true; const agentWatchOverdue = watch => watch.overdue === true;",
    "function activateTab(page) { window.opened = page; } function formatAdminDay(day) { return day; }",
];

describe("reported pages on the Overview", () => {
    function bootShares() {
        return boot('<button id="loadReportedSharesBtn"></button><button id="loadAllSharesBtn"></button>'
            + '<p id="sharesStatus"></p>' + OVERVIEW, [
            "window.requests = []; window.reported = 1;",
            ...OVERVIEW_STUBS,
            "function renderShares() {}",
            "async function loadAdminWatches() {}",
            "window.confirm = () => true;",
            "async function shareAdminRequest(method, url) {",
            "    window.requests.push(`${method} ${url}`);",
            "    if (method !== 'GET') { window.reported = 0; return {}; }",
            "    if (url === '/api/admin/overview') {",
            "        return { agent_days: [], attention: window.reported ? [{ kind: 'reported_pages', count: window.reported }] : [] };",
            "    }",
            "    return { shares: [] };",
            "}",
            section("// === Shared pages ===", "function formatAdminDay"),
            section("// === Overview ===", "document.getElementById('overviewFindForm')"),
            "window.loadShares = loadShares; window.loadOverview = loadOverview;",
            "window.moderateShare = moderateShare; window.deleteShare = deleteShare;",
        ]);
    }
    const pages = window => window.document.querySelector('[data-count="pages"]').textContent;

    it.each([
        ["reviewed", "all", window => window.moderateShare("A", { indexed: false })],
        ["deleted", "all", window => window.deleteShare("A", "A question")],
        ["reviewed", "reported", window => window.moderateShare("A", { indexed: false })],
    ])("are counted anew by the server when one is %s under %s", async (_what, filter, act) => {
        const window = bootShares();
        await window.loadOverview();
        expect(pages(window)).toBe("1");
        await window.loadShares(filter);

        await act(window);
        expect(window.requests.at(-1)).toBe("GET /api/admin/overview");
        expect(pages(window)).toBe("");
        expect(window.document.getElementById("overviewAttention").textContent).toContain("Nothing needs you.");
    });
});

describe("Needs you", () => {
    function bootOverview(answer) {
        return boot(OVERVIEW, [
            ...OVERVIEW_STUBS,
            `async function shareAdminRequest() { ${answer} }`,
            section("// === Overview ===", "document.getElementById('overviewFindForm')"),
            "window.loadOverview = loadOverview; window.setWatches = list => { agentWatchList = list; renderOverview(); };",
        ]);
    }
    const items = window => [...window.document.querySelectorAll("#overviewAttention li")].map(item => item.textContent);

    it("says what the server counted, in its order, and leaves out kinds it does not know", async () => {
        const window = bootOverview("return { agent_days: [], attention: ["
            + "{ kind: 'tasks_unhealthy', count: 2 }, { kind: 'answers_failed', count: 1 }, { kind: 'watches_failing', count: 1 },"
            + "{ kind: 'watches_overdue', count: 3 }, { kind: 'reported_pages', count: 1 },"
            + "{ kind: 'topics_failing', count: 2 }, { kind: 'seo_pulse_failed', count: 1 },"
            + "{ kind: 'a_kind_from_later', count: 5 }] };");
        await window.loadOverview();
        expect(items(window)).toEqual([
            "2 background tasks need a look",
            "1 answer failed in the last 24 hours",
            "The last look of 1 Watch failedOpen",
            "3 Watches are overdueOpen",
            "1 reported page waits for reviewOpen",
            "The last run of 2 Topics failedOpen",
            "The last SEO pulse failedOpen",
        ]);
        window.document.querySelectorAll("#overviewAttention button")[3].click();
        expect(window.opened).toBe("topics");
        // The menu counts a Watch both failing and overdue once, by the server's flags.
        window.setWatches([{ failing: true, overdue: true }, { overdue: true }, { failing: false }]);
        expect(window.document.querySelector('[data-count="watches"]').textContent).toBe("2");
    });

    it("counts what met the daily limit apart from what failed", async () => {
        const window = bootOverview("return { agent_days: [{ day: '2026-12-24', turns: { completed: 4, limited: 2 } },"
            + "{ day: '2026-12-25', turns: { completed: 5, failed: 1, limited: 3 } }], attention: [] };");
        await window.loadOverview();
        expect(window.document.getElementById("overviewAgentNote").textContent)
            .toBe("15 in 14 days · 1 failed · 5 at the daily limit");
    });

    it("says when it could not ask instead of claiming nothing needs you", async () => {
        const window = bootOverview("throw new Error('The overview could not be loaded.');");
        await window.loadOverview();
        expect(items(window)).toEqual(["What needs you did not load"]);
        expect(window.document.getElementById("overviewAgentNote").textContent).toBe("The overview could not be loaded.");
        expect(window.document.getElementById("overviewReadsNote").textContent).toBe("These numbers did not load.");
    });

    it("names who reads from the database, the largest first as the server says", async () => {
        const window = bootOverview("return { agent_days: [], attention: [], db_reads: { since: new Date().toISOString(), total: 1240, hours: [],"
            + "rows: [{ source: 'GET /bookmarks', collection: 'bookmarks', reads: 1200 }, { source: 'topic-scheduler', collection: 'topics', reads: 40 }] } };");
        await window.loadOverview();
        expect(window.document.getElementById("overviewReadsNote").textContent).toMatch(/^1,240 since /);
        expect([...window.document.querySelectorAll("#overviewReads li")].map(item => item.textContent))
            .toEqual(["1,200 · GET /bookmarks · bookmarks", "40 · topic-scheduler · topics"]);
    });
});

describe("a preset pick", () => {
    it("redraws the preset only, once", () => {
        const window = boot('<section id="tab-models"><div id="presetModelsContainer"></div><select id="other"></select></section>', [
            "window.drawn = [];",
            "function renderJudgeSelects() { window.drawn.push('judges'); }",
            "function renderConsensusAddSelect() { window.drawn.push('add'); }",
            "function renderWatchModelConfig() { window.drawn.push('watch'); }",
            // As in admin.js: every draw replaces the selects, the pick's own listener draws first.
            "function renderPresetModels() {",
            "    window.drawn.push('presets');",
            "    const box = document.getElementById('presetModelsContainer');",
            "    box.innerHTML = '';",
            "    const select = document.createElement('select');",
            "    select.id = 'preset-daily-0'; select.dataset.presetId = 'daily';",
            "    select.addEventListener('change', () => { renderPresetModels(); document.getElementById(select.id)?.focus(); });",
            "    box.appendChild(select);",
            "}",
            section("document.getElementById('tab-models').addEventListener('change'", "// ===="),
            "renderPresetModels(); window.drawn.length = 0;",
        ]);
        const doc = window.document;
        doc.getElementById("preset-daily-0").dispatchEvent(new window.Event("change", { bubbles: true }));
        expect(window.drawn).toEqual(["presets"]);
        expect(doc.activeElement).toBe(doc.getElementById("preset-daily-0"));

        // A provider list that changed still reaches everything that lists its models.
        doc.getElementById("other").dispatchEvent(new window.Event("change", { bubbles: true }));
        expect(window.drawn).toEqual(["presets", "judges", "add", "presets", "watch"]);
    });
});

describe("Discard", () => {
    it("draws the models the server holds, not the unsaved picks", async () => {
        const select = (attr, value) => `<select ${attr}><option value="saved">saved</option>`
            + `<option value="${value}" selected>${value}</option></select>`;
        const window = boot([
            `<div id="presetModelsContainer">${select('data-preset-id="daily" data-preset-slot="consensus"', "unsaved-preset")}</div>`,
            `<div id="judgeModelsContainer">${select('data-judge-provider="openai"', "unsaved-judge")}`
                + `${select('data-projudge-provider="openai"', "unsaved-pro")}</div>`,
            `<div id="chatMemoryModelsContainer">${select('data-chatmemory-provider="openai"', "unsaved-memory")}</div>`,
            `<div id="judgeFamiliesContainer">${select('data-judgefam-engine="openai"', "unsaved-family")}</div>`,
            '<p id="modelsLoadError"></p>',
        ].join(""), [
            "var globalModelsData = {}; var providers = [];",
            "function meta() { return globalModelsData.meta || {}; }",
            "function clearDirty() {} function renderOverview() {}",
            "window.fetch = async () => ({ ok: true, json: async () => ({ meta: { provider_keys: ['openai'] } }) });",
            // What every draw of admin.js keeps over the saved value.
            "function renderUI() { window.kept = [currentPresetModels(), currentJudgeModels(), currentProJudgeModels(),",
            "    currentChatMemoryModels(), currentJudgeFamilies()]; }",
            section("function currentPresetModels", "// An engine as a person reads it"),
            section("function currentJudgeModels", "function buildJudgeModelSelect"),
            section("let modelsLoadError", "async function reloadModels"),
            "window.fetchModels = fetchModels;",
        ]);
        await window.fetchModels("token");
        expect(window.kept).toEqual([{}, {}, {}, {}, {}]);
    });
});
