"""The narrowest phones (320 and 360 px) in German, whose words are the longest:
nothing lies over something else, and no sentence loses its end."""
import json
import re
from pathlib import Path

import pytest
from playwright.sync_api import expect
from test_connect_access import FOLDERS, MAC
from test_connect_copy_frontend import Copying
from test_connect_frontend import LIMITS, OPUS, Computer, _iso, chat_row, device, open_app, open_limits, phase4_server, pick, shot, unfold  # noqa: F401 - pytest finds the server here
from test_connect_tasks_frontend import SAVED, saved_rows, task, tasks_app
from test_connect_undo_frontend import CHANGED, opened

AXE = Path(__file__).resolve().parents[2] / "node_modules" / "axe-core" / "axe.min.js"
WIDTHS = pytest.mark.parametrize("view", [(320, 640, "light"), (360, 740, "light"), (390, 844, "light")], ids=lambda view: str(view[0]))
LOOKS = pytest.mark.parametrize("view", [(390, 844, "light"), (390, 844, "dark")], ids=lambda view: view[2])

# Every visible box of these, left to right; `over` names two that share a place.
ROW = """selectors => {
  const boxes = selectors.flatMap(selector => [...document.querySelectorAll(selector)])
    .filter(node => node.checkVisibility({ visibilityProperty: true, opacityProperty: true }))
    .map(node => ({ name: node.id || node.className, box: node.getBoundingClientRect() }))
    .sort((a, b) => a.box.left - b.box.left);
  const over = boxes.slice(1).filter((one, at) => one.box.left < boxes[at].box.right - 0.5 && one.box.top < boxes[at].box.bottom && one.box.bottom > boxes[at].box.top)
    .map(one => one.name);
  return { widths: Object.fromEntries(boxes.map(one => [one.name, Math.round(one.box.width)])), over, right: Math.max(...boxes.map(one => one.box.right)) };
}"""


def contrast(page, inside):
    page.evaluate("source => (0, eval)(source)", AXE.read_text())
    return page.evaluate("""inside => axe.run(inside, { runOnly: ['color-contrast'] })
        .then(found => found.violations.flatMap(rule => rule.nodes.map(node => node.target.join(' '))))""", inside)


@WIDTHS
@pytest.mark.parametrize("place", ["folder", "computer"])
def test_the_row_of_the_field_has_room_for_the_folder_and_the_model(browser, phase4_server, view, place):  # noqa: F811
    context, page = open_app(browser, phase4_server, Copying(chats=[chat_row(7, "Preise anpassen", provider="claude")]), view, handheld=True)
    try:
        pick(page, OPUS)
        page.wait_for_function("id => App.connectAccess.of(id)?.status === 'ready'", arg=MAC)
        page.evaluate("([kind, folder, id]) => App.connectAccess.choose(kind, folder, id)", [place, FOLDERS[0] if place == "folder" else None, MAC])
        page.locator("#questionInput").click()
        page.locator("#questionInput").fill("Bau die Kontaktseite um.")
        page.evaluate("() => { window.__refuse = { status: 409, code: 'copies_full', error: 'x' }; }")
        page.locator("#sendButton").click()
        expect(page.locator("#agentPlanCard")).to_be_visible()
        expect(page.locator(".app-mobile-header > #composerAccess")).to_be_visible()
        shot(page, f"schmal-feld-{place}-{view[0]}")
        for parts in ([".composer-lead > button", ".composer-models .model-picker-display", ".composer-reviewers", "#sendButton"], [".app-mobile-header > button:not(#mobileChatTitle)"]):
            row = page.evaluate(ROW, parts)
            assert row["over"] == [], row
            assert row["right"] <= view[0], row
        # The message stands there although it did not go out: its place is below the title then.
        name, place_line = (page.locator(part).evaluate("""node => { const range = document.createRange(); range.selectNodeContents(node); const { top, bottom } = range.getBoundingClientRect(); return [top, bottom]; }""")
                            for part in ("#mobileChatTitle .app-mobile-title-text", "#composerAccess .composer-access-name"))
        assert name[1] <= place_line[0] + 2, (name, place_line)
        assert page.locator(".composer-models .model-picker-display-text:visible").first.bounding_box()["width"] >= 40, "the model keeps its name"
    finally:
        context.close()


@WIDTHS
def test_the_limits_keep_to_their_sheet(browser, phase4_server, view):  # noqa: F811
    context, page = open_app(browser, phase4_server, Computer(device()), view)
    try:
        open_limits(page)
        page.wait_for_timeout(400)
        shot(page, f"schmal-limits-{view[0]}")
        out = page.evaluate("""host => { const sheet = document.querySelector(host).getBoundingClientRect();
            return [...document.querySelectorAll(`${host} :is(.limit-left, .limit-bar, .limits-manage, .limit-sub, .limit-pace, .limits-who)`)].filter(node => node.getBoundingClientRect().right > sheet.right - 8).map(node => node.className); }""", LIMITS)
        assert out == []
        assert min(page.locator(LIMITS).locator(".limit-bar").evaluate_all("els => els.map(el => el.clientWidth)")) >= 48, "a bar one can read"
        cut = page.locator(LIMITS).locator(":is(.limit-name, .limits-who > b)").evaluate_all("els => els.filter(el => el.scrollWidth > el.parentElement.clientWidth || el.getBoundingClientRect().height > 40).length")
        assert cut == 0
    finally:
        context.close()


@WIDTHS
def test_a_notice_keeps_its_last_word(browser, phase4_server, view):  # noqa: F811
    context, page = open_app(browser, phase4_server, Computer(device()), view)
    try:
        page.evaluate("""() => { App.toast({ message: App.t('The consens app on {computer} needs an update for that. Its chats stayed as they were.', { computer: 'MacBook Pro' }), undo: () => {}, duration: Infinity }); }""")
        notice = page.locator(".toast.is-shown")
        expect(notice).to_contain_text("unverändert.")
        page.wait_for_timeout(400)
        shot(page, f"schmal-hinweis-{view[0]}")
        assert page.evaluate("() => { const text = document.querySelector('.toast-text'); return text.scrollHeight - text.clientHeight; }") <= 1
        expect(notice.locator(".toast-action")).to_be_in_viewport(ratio=1)
        assert page.evaluate(ROW, [".toast-text", ".toast-action"])["over"] == []
        # Short words stay on one line with their button.
        page.evaluate("() => { App.toast.current().update({ message: 'Chat settled' }); }")
        expect(notice.locator(".toast-text")).to_have_text("Chat erledigt")
        assert notice.bounding_box()["height"] <= 56
        shot(page, f"schmal-hinweis-kurz-{view[0]}")
    finally:
        context.close()


@WIDTHS
def test_going_on_leaves_room_for_the_name_of_a_task(browser, phase4_server, view):  # noqa: F811
    tasks = [task(1, "Mietvertrag prüfen und Kündigungsfrist nachsehen", "failed", code="interrupted", resumable=True),
             task(3, "Vier Tage Lissabon", "failed", "chatgpt", code="limit_reached", resumable=True, resets_at=_iso(hours=1))]
    context, page = tasks_app(browser, phase4_server, view, tasks, Computer(device(), chats=saved_rows(), saved=SAVED), path="/app/tasks")
    try:
        row = page.locator("#tasksPage .tasks-row").filter(has=page.locator(".tasks-go:visible")).first
        expect(row).to_be_visible()
        shot(page, f"schmal-aufgaben-{view[0]}")
        name, go = (row.locator(part).bounding_box() for part in (".tasks-copy", ".tasks-go"))
        assert name["x"] + name["width"] <= go["x"]
        assert go["x"] + go["width"] <= view[0]
    finally:
        context.close()


@LOOKS
def test_line_numbers_and_files_taken_back_stay_readable(browser, phase4_server, view):  # noqa: F811
    context, page, _station, box = opened(browser, phase4_server, view, files=CHANGED)
    try:
        unfold(box)
        box.locator("button.changed-files-file").first.click()
        expect(box.locator(".file-diff-line").first).to_be_visible()
        assert contrast(page, ".file-diff") == []
        box.get_by_role("button", name=re.compile("Zurücknehmen|zurücknehmen")).first.click()
        expect(box.locator(".is-back").first).to_be_visible()
        page.wait_for_timeout(300)
        shot(page, f"schmal-zurueck-{view[2]}")
        assert contrast(page, ".changed-files") == []
    finally:
        context.close()


def test_the_footer_breaks_no_word(browser, phase4_server):  # noqa: F811
    context = browser.new_context(viewport={"width": 320, "height": 640}, locale="de-DE")
    context.route("https://cloud.umami.is/**", lambda route: route.fulfill(body=""))
    page = context.new_page()
    try:
        page.goto(f"{phase4_server}/de/about", wait_until="domcontentloaded")
        page.evaluate("() => document.fonts.ready")
        broken = page.evaluate("""() => [...document.querySelectorAll('.site-footer a')].flatMap(link => {
          const walk = document.createTreeWalker(link, NodeFilter.SHOW_TEXT), out = [];
          for (let node; (node = walk.nextNode());) for (const word of node.textContent.matchAll(/[\\p{L}]+/gu)) {
            const range = document.createRange(); range.setStart(node, word.index); range.setEnd(node, word.index + word[0].length);
            if (new Set([...range.getClientRects()].map(rect => Math.round(rect.top))).size > 1) out.push(word[0]);
          }
          return out; })""")
        assert broken == [], json.dumps(broken)
        assert page.evaluate("() => document.documentElement.scrollWidth") <= 320
    finally:
        context.close()
