"""The helpers of the running answer, moved from the message field into the
panel beside the chat and back (docs/connect.md, "Die Leiste am Chat").
HELPER_SHOTS names a folder for pictures of both places."""
import os
from pathlib import Path

import pytest
from playwright.sync_api import expect
from test_connect_frontend import DARK, DESKTOP, PHONE, frame, phase4_server, suffix  # noqa: F401 - pytest finds the server here
from test_connect_helpers_frontend import ONE, helper, team, told
from test_connect_panel_frontend import Desk, begin, calls_for_help, fits, level
from test_connect_plan_frontend import plan

THERE, BACK = "Helfer neben dem Chat zeigen", "Helfer über dem Eingabefeld zeigen"
BOTH_THERE, BOTH_BACK = "Plan und Helfer neben dem Chat zeigen", "Plan und Helfer über dem Eingabefeld zeigen"


def picture(page, name):
    folder = os.environ.get("HELPER_SHOTS")
    if not folder:
        return
    Path(folder).mkdir(parents=True, exist_ok=True)
    page.mouse.move(2, 2)
    page.wait_for_timeout(450)
    page.screenshot(path=str(Path(folder) / f"{name}.png"))


@pytest.mark.parametrize("view", [DESKTOP, DARK], ids=suffix)
def test_plan_and_helpers_go_beside_the_chat_and_back_with_one_button(browser, phase4_server, view):
    desk = Desk(helped=[helper(ONE, "Alte Verweise suchen", "claude", "done", gist="Drei Verweise führen ins Leere.")])
    context, page = begin(browser, phase4_server, view, desk)
    try:
        helpers = team()[1:]
        calls_for_help(page, helpers)
        bar, panel = page.locator("#helperBar"), page.locator("#connectPanel")
        section = panel.locator(".connect-panel-team")
        rows = section.locator(":scope > .helper-rows .helper-row")
        there, back = (page.get_by_role("button", name=name, exact=True) for name in (THERE, BACK))
        bar.locator(".helper-overview").click()
        expect(bar.locator(".helper-row")).to_have_count(3)
        page.locator("#helperBar:not(.is-moving)").wait_for()
        # The button covers neither the time nor the chevron.
        move, time, chevron = there.bounding_box(), bar.locator(".helper-bar-line > .helper-time").bounding_box(), bar.locator(".helper-overview > .chevron").bounding_box()
        assert time["x"] + time["width"] <= move["x"] and move["x"] + move["width"] <= chevron["x"] + 1
        bar.locator(".helper-overview").click()
        page.locator("#helperBar:not(.is-moving)").wait_for()

        # With the plan over them its line has the one button for both, and the two lines stand alike.
        plan_bar = page.locator("#planBar")
        frame(page, "activity", **plan(2))
        both, over = page.get_by_role("button", name=BOTH_THERE), page.get_by_role("button", name=BOTH_BACK)
        expect(both).to_have_count(1)
        expect(there).to_have_count(0)
        page.locator("#planBar:not(.is-moving)").wait_for()
        told(page, [{**one, "state": "done", "step": None, "ended_at": one["since"], "gist": "Fertig."} for one in helpers], "succeeded")
        hide = bar.get_by_role("button", name="Fertige Helfer ausblenden")
        expect(hide).to_be_visible()
        middle = "node => { const box = node.getBoundingClientRect(); return Math.round(box.left + box.width / 2); }"
        assert both.evaluate(middle) == hide.evaluate(middle)
        assert plan_bar.locator(".chevron").evaluate(middle) == bar.locator(".helper-overview > .chevron").evaluate(middle)
        right = "node => Math.round(node.getBoundingClientRect().right)"
        assert plan_bar.locator(".plan-bar-count").evaluate(right) == bar.locator(".helper-bar-line > .helper-time").evaluate(right)
        picture(page, f"helfer-vorher-{suffix(view)}")
        told(page, helpers)

        both.click()
        expect(rows).to_have_count(3)
        expect(bar).to_be_hidden()
        expect(plan_bar).to_be_hidden()
        expect(over).to_be_focused()
        expect(back).to_have_count(0)
        expect(rows.first).to_be_hidden()
        expect(section.locator(".connect-panel-done")).to_be_visible()
        picture(page, f"helfer-kompakt-{suffix(view)}")
        section.locator(".side-fold").click()
        expect(section.get_by_text("Früher")).to_be_visible()
        level(panel)
        assert fits(page)
        expect(panel.locator(".plan-side")).to_be_visible()
        level(panel)
        assert panel.locator(".plan-side").bounding_box()["y"] < section.bounding_box()["y"] < panel.get_by_text("Tools und Details").bounding_box()["y"]
        picture(page, f"helfer-und-plan-nachher-{suffix(view)}")

        # One level down the section is out of sight.
        rows.filter(has_text="Oberfläche bauen").click()
        expect(level(panel).locator("h2").first).to_have_text("Oberfläche bauen")
        expect(bar).to_be_visible()
        level(panel).get_by_role("button", name="Zurück").click()
        expect(bar).to_be_hidden()
        expect(rows.filter(has_text="Oberfläche bauen")).to_be_focused()
        # So it is with the panel closed.
        level(panel).get_by_role("button", name="Leiste schließen").click()
        expect(bar).to_be_visible()
        page.locator("#connectPanelButton").click()
        expect(rows).to_have_count(3)
        expect(bar).to_be_hidden()

        over.click()
        expect(bar).to_be_visible()
        expect(both).to_be_focused()
        expect(rows).to_have_count(0)
        expect(panel.locator(".plan-side")).to_have_count(0)
    finally:
        context.close()


def test_beside_the_chat_a_question_and_the_finished_ones_stay_in_hand(browser, phase4_server):
    context, page = begin(browser, phase4_server, DESKTOP, Desk())
    try:
        helpers = team()[2:]
        calls_for_help(page, helpers)
        page.get_by_role("button", name=THERE).click()
        panel, bar = page.locator("#connectPanel"), page.locator("#helperBar")
        expect(bar).to_be_hidden()
        told(page, [{**helpers[0], "waiting": True}, helpers[1]])
        expect(level(panel).locator(".connect-panel-row").first).to_have_text("Oberfläche bauen hat eine Frage")
        expect(page.locator("#helperQuestionStatus")).to_have_text("Oberfläche bauen hat eine Frage")
        hide = page.get_by_role("button", name="Fertige Helfer ausblenden")
        expect(hide).to_have_count(0)
        told(page, [{**one, "state": "done", "step": None, "ended_at": one["since"], "gist": "Fertig."} for one in helpers], "succeeded")
        hide.click()
        expect(page.get_by_role("button", name=BACK)).to_have_count(0)
        expect(bar).to_be_hidden()
        panel.locator(".connect-panel-team .side-fold").click()
        panel.get_by_text("Früher").click()
        expect(panel.locator(".connect-panel-earlier .helper-row")).to_have_count(2)
    finally:
        context.close()


def test_waking_one_helper_keeps_the_others_in_history(browser, phase4_server):
    context, page = begin(browser, phase4_server, DESKTOP, Desk())
    try:
        helpers = team()
        calls_for_help(page, helpers[:2])
        more = [{**one, "state": "done", "ended_at": one["since"], "step": None} for one in helpers[2:]]
        frame(page, "activity", version=1, id="call-2/tool", kind="tool", name="delegate", status="succeeded", helpers=more)
        again = {**helpers[2], "request": "next-round"}
        frame(page, "activity", version=1, id="call-3/tool", kind="tool", name="delegate", status="running", helpers=[again])
        bar = page.locator("#helperBar")
        expect(bar.locator(".helper-overview")).to_be_hidden()
        expect(bar.locator(".helper-row")).to_have_count(1)
        expect(bar.locator(".helper-row")).to_contain_text(again["title"])
        page.get_by_role("button", name=THERE).click()
        panel = page.locator("#connectPanel")
        rows = panel.locator(".connect-panel-team > .helper-rows .helper-row")
        expect(rows).to_have_count(1)
        expect(rows).to_contain_text(again["title"])
        panel.locator(".connect-panel-team .side-fold").click()
        expect(panel.get_by_text("Früher")).to_be_visible()
        picture(page, "helfer-einzeln")
        panel.get_by_text("Früher").click()
        expect(panel.locator(".connect-panel-earlier .helper-row")).to_have_count(3)
    finally:
        context.close()


def test_where_no_panel_fits_beside_the_chat_they_stay_over_the_field(browser, phase4_server):
    context, page = begin(browser, phase4_server, DESKTOP, Desk())
    try:
        calls_for_help(page, team()[1:])
        page.get_by_role("button", name=THERE).click()
        bar = page.locator("#helperBar")
        expect(bar).to_be_hidden()
        page.set_viewport_size({"width": 1000, "height": 860})
        expect(bar).to_be_visible()
        expect(page.get_by_role("button", name=THERE)).to_have_count(0)
        page.set_viewport_size({"width": 1280, "height": 860})
        expect(bar).to_be_hidden()
    finally:
        context.close()


def test_on_a_phone_there_is_no_button(browser, phase4_server):
    context, page = begin(browser, phase4_server, PHONE, Desk())
    try:
        calls_for_help(page, team()[1:])
        expect(page.locator("#helperBar")).to_be_visible()
        expect(page.locator("#helperBar .bar-move")).to_be_hidden()
    finally:
        context.close()
