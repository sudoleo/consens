"""A file beside the chat and a changed file get their syntax tones
(code-highlight.js `file`), without a letter, a line or a frame of the page
paying for them."""
import json
from pathlib import Path

import pytest
from playwright.sync_api import expect

from test_connect_frontend import DARK, DESKTOP, PHONE_DARK, phase4_server, shot, suffix  # noqa: F401
from test_connect_panel_frontend import begin, level, open_panel, Desk

ROOT = Path(__file__).resolve().parents[2]
SOURCE = ".file-viewer-source"
OPEN = """({name, text, line}) => App.fileViewer.open({ key: name + Math.random(), name, title: name, mime: 'text/plain', line,
  load: async () => ({ blob: new Blob([text], { type: 'text/plain' }), mime: 'text/plain' }), downloads: [] })"""


def _open(page, name, text, line=0):
    page.evaluate(OPEN, {"name": name, "text": text, "line": line})
    expect(page.locator(SOURCE)).to_be_visible(timeout=20000)


@pytest.mark.parametrize("view", [DESKTOP, DARK, PHONE_DARK], ids=suffix)
def test_a_file_reads_in_its_tones(browser, phase4_server, view):
    context, page = begin(browser, phase4_server, view, Desk())
    try:
        for file, line in (("connect/naming.mjs", 0), ("app/services/favicons.py", 88), ("static/css/file-diff.css", 0),
                           ("package.json", 0), ("templates/share.html", 0), (".github/workflows/deploy-render.yml", 0)):
            text = (ROOT / file).read_text(encoding="utf-8")
            _open(page, file, text, line)
            expect(page.locator(f"{SOURCE} [class^=hljs-]").first).to_be_attached(timeout=10000)
            page.wait_for_function("s => [...document.querySelectorAll(s)].every(part => part.childElementCount)", arg=f"{SOURCE} > code")
            assert page.locator(SOURCE).evaluate("el => el.textContent") == text.removesuffix("\n")
            shot(page, f"datei-{Path(file).suffix[1:]}-{suffix(view)}")
    finally:
        context.close()


def test_the_tones_move_nothing_and_change_no_letter(browser, phase4_server):
    context, page = begin(browser, phase4_server, DESKTOP, Desk())
    try:
        # A template string over the border of two parts, markup and an empty end.
        text = "".join(f"const a{i} = {i}; // <b>{i}</b>\n" for i in range(195)) + "const long = `\n" + "in it\n" * 20 + "`;\n\n" \
            + "".join(f"  call(\"{i}\");\n" for i in range(700)) + "\n"
        page.route("**/code-highlight-worker.js", lambda route: (page.wait_for_timeout(700), route.continue_()))
        _open(page, "src/a.mjs", text, 210)
        place = """() => { const all = document.querySelector('.file-viewer-code'), gutter = all.querySelector('.file-viewer-gutter'), source = all.querySelector('.file-viewer-source');
            return [source.textContent, source.scrollHeight, gutter.scrollHeight, source.scrollWidth, document.querySelector('.file-viewer-line').style.top, document.querySelector('.file-viewer-stage').scrollTop]; }"""
        plain = page.evaluate(place)
        assert page.locator(f"{SOURCE} [class^=hljs-]").count() == 0
        assert plain[1] == plain[2]
        # What is selected stays selected; that part gets its tones afterwards.
        page.evaluate("""() => { const part = document.querySelectorAll('.file-viewer-source > code')[1].firstChild;
            getSelection().setBaseAndExtent(part, 3, part, 40); }""")
        words = page.evaluate("getSelection().toString()")
        page.wait_for_function("s => [...document.querySelectorAll(s)].filter(part => part.childElementCount).length === 4", arg=f"{SOURCE} > code")
        assert page.evaluate("getSelection().toString()") == words and len(words) == 37
        page.evaluate("getSelection().removeAllRanges()")
        page.wait_for_function("s => [...document.querySelectorAll(s)].every(part => part.childElementCount)", arg=f"{SOURCE} > code")
        assert page.evaluate(place) == plain
        assert plain[0] == text.removesuffix("\n")
        # The string goes on in the next part.
        assert page.evaluate("() => document.querySelectorAll('.file-viewer-source > code')[1].firstElementChild.className") == "hljs-string"
        # All of it by hand, across the parts, is the file.
        page.evaluate("() => getSelection().selectAllChildren(document.querySelector('.file-viewer-source'))")
        assert page.evaluate("getSelection().toString()").rstrip("\n") == text.rstrip("\n")
    finally:
        context.close()


def test_half_a_megabyte_never_holds_the_page(browser, phase4_server):
    context, page = begin(browser, phase4_server, DESKTOP, Desk())
    try:
        text = (ROOT / "static/js/file-viewer.js").read_text(encoding="utf-8")
        text = (text * (512_000 // len(text) + 1))[:512_000]
        page.evaluate("""() => { window.__long = []; window.__tones = 0;
            new PerformanceObserver(list => list.getEntries().forEach(entry => window.__long.push([Math.round(entry.startTime), Math.round(entry.duration)]))).observe({ type: 'longtask' }); }""")
        _open(page, "src/big.js", text, 9000)
        page.evaluate("() => { window.__plain = performance.now(); }")
        page.wait_for_function("s => [...document.querySelectorAll(s)].every(part => part.childElementCount)", arg=f"{SOURCE} > code", timeout=30000)
        seen = page.evaluate("() => ({ took: Math.round(performance.now() - __plain), long: __long.filter(([at]) => at > __plain).map(([, ms]) => ms), spans: document.querySelectorAll('.file-viewer-source span').length })")
        print(json.dumps(seen))
        # The work is off the page's thread and what is left comes in slices.
        assert max(seen["long"], default=0) < 200, seen
        assert page.locator(SOURCE).evaluate("el => el.textContent.length") == len(text.removesuffix("\n"))
    finally:
        context.close()


@pytest.mark.parametrize("view", [DESKTOP, DARK], ids=suffix)
def test_a_changed_file_has_them_too(browser, phase4_server, view):
    context, page = begin(browser, phase4_server, view, Desk())
    try:
        panel = open_panel(page)
        level(panel).locator("button", has_text="Änderungen").first.click()
        files = level(panel)
        files.locator(".agent-changes-file").nth(1).click()
        lines = files.locator(".file-diff-line")
        expect(lines.first).to_be_visible()
        expect(files.locator(".file-diff-text [class^=hljs-]").first).to_be_attached(timeout=10000)
        shot(page, f"aenderung-{suffix(view)}")
        page.evaluate("""() => { const lines = [["@", "1"], [" ", "import { price } from './price.js';"], [" ", ""], [" ", "// What a cart costs, with its delivery."],
            ["-", "export function total(items) {"], ["-", "  return items.reduce((sum, item) => sum + item.price, 0);"],
            ["+", "export function total(items, { country = 'DE' } = {}) {"], ["+", "  const goods = items.reduce((sum, item) => sum + price(item), 0);"],
            ["+", "  // Free from 50 euros."], ["+", "  return goods >= 50 ? goods : goods + delivery[country];"], [" ", "}"], ["@", "40"], [" ", "const delivery = {"], ["-", "  DE: 4.9,"], ["+", "  DE: 3.9, AT: 7.5,"], [" ", "};"]];
            const box = App.fileDiff.draw({ lines, from: "1" }, { path: "src/cart.js" });
            document.querySelector('#connectPanel .file-diff').replaceWith(box); }""")
        expect(files.locator(".file-diff-line.is-removed .hljs-keyword").first).to_have_text("export")
        expect(files.locator(".file-diff-line.is-added .hljs-string").first).to_have_text("'DE'")
        shot(page, f"aenderung-js-{suffix(view)}")
    finally:
        context.close()
