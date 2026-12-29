"""Nearly used up, said once and in time (static/js/low-limit.js): for today's
allowance and for a window of the user's own plan alike, and in the model menu
before a question goes to several models at once."""
import re

import pytest
from playwright.sync_api import expect
from test_connect_frontend import (  # noqa: F401 - pytest finds the server here
    DARK, LIMITS, MENU, OPUS, SOL, Computer, device, open_app, open_models, phase4_server, pick, provider, shot)

WIDE, PHONE, SMALL, PHONE_DARK = (1440, 900, "light"), (390, 844, "light"), (320, 568, "light"), (390, 844, "dark")
TOAST = "#appToasts .toast"


def named(view):
    return f"{view[0]}-{view[2]}"


def spend(page, left):
    page.evaluate("""left => { const day = App.tokenBudget.current();
        App.tokenBudget.apply({ ...day, used: Math.round(day.limit * (1 - left)), estimated: 0, reserved: 0, remaining: Math.round(day.limit * left), revision: (day.revision || 0) + 1 }); }""", left)


@pytest.mark.parametrize("view", [WIDE, DARK, PHONE, PHONE_DARK, SMALL], ids=named)
def test_a_plan_that_runs_low_is_said_once(browser, phase4_server, view):
    computer = Computer(device(claude=provider("claude", used=(0.92, 0.5))))
    context, page = open_app(browser, phase4_server, computer, view)
    try:
        pick(page, SOL)
        expect(page.locator(TOAST)).to_have_count(0)
        pick(page, OPUS)
        toast = page.locator(TOAST)
        expect(toast.locator(".toast-heading")).to_have_text("Claude · 5-Stunden-Limit")
        expect(toast.locator(".toast-message")).to_have_text(re.compile(r"8 % übrig · Wieder voll um \d\d:\d\d"))
        expect(toast.locator(".limits-mark img, .limits-mark svg").first).to_be_visible()
        assert toast.evaluate("""el => {
            const heading = el.querySelector('.toast-heading').getBoundingClientRect();
            const value = el.querySelector('.toast-message').getBoundingClientRect();
            const action = el.querySelector('.toast-action').getBoundingClientRect();
            return heading.bottom <= value.top && Math.max(heading.right, value.right) <= action.left
                && el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().height <= 82;
        }""")
        shot(page, f"knapp-abo-{named(view)}")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        toast.get_by_role("button", name="Limits").click()
        # A phone has them as a page of its settings.
        expect(page.locator("#settingsQuotaSources" if view[0] < 700 else LIMITS).locator(".limit").first).to_be_visible()
        # The same page once more: it has been said.
        page.reload()
        page.wait_for_function("() => App.connect?.fresh() === true")
        pick(page, OPUS)
        page.wait_for_function("() => App.later.ready('low-limit')")
        page.wait_for_timeout(300)
        expect(page.locator(TOAST)).to_have_count(0)
    finally:
        context.close()


def test_todays_allowance_is_said_the_same_way(browser, phase4_server):
    context, page = open_app(browser, phase4_server, Computer(device()), WIDE)
    try:
        spend(page, 0.3)
        page.wait_for_timeout(200)
        expect(page.locator(TOAST)).to_have_count(0)
        spend(page, 0.09)
        toast = page.locator(TOAST)
        expect(toast.locator(".toast-heading")).to_have_text("consens.io · Tageskontingent")
        expect(toast.locator(".toast-message")).to_have_text(re.compile(r"9 % übrig · Wieder voll um \d\d:\d\d"))
        shot(page, "knapp-consens-1440-light")
    finally:
        context.close()


def test_on_a_phones_start_it_covers_no_example(browser, phase4_server):
    context, page = open_app(browser, phase4_server, Computer(device()), PHONE)
    try:
        spend(page, 0.09)
        toast = page.locator(TOAST)
        expect(toast).to_have_class(re.compile("is-shown"))
        page.wait_for_function("t => document.querySelector(t).getAnimations().every(one => one.playState === 'finished')", arg=TOAST)
        said, first = toast.bounding_box(), page.locator(".composer-starter:visible").first.bounding_box()
        assert said["y"] + said["height"] <= first["y"], (said, first)
        assert said["y"] >= max(one.bounding_box()["y"] + one.bounding_box()["height"] for one in page.locator(".hero-greeting:visible").all())
        shot(page, "knapp-start-390-light")
    finally:
        context.close()


@pytest.mark.parametrize("view", [WIDE, PHONE], ids=named)
def test_an_empty_allowance_is_said_at_the_field_with_a_way_on(browser, phase4_server, view):
    context, page = open_app(browser, phase4_server, Computer(device()), view)
    try:
        page.evaluate("App.agentChat.act('turn:consens')")
        spend(page, 0)
        notice = page.locator("#agentComposerNotice")
        expect(notice).to_contain_text(re.compile(r"Dein Tageskontingent ist aufgebraucht\. Um \d\d:\d\d ist es wieder voll\."))
        shot(page, f"leer-consens-{named(view)}")
        notice.get_by_role("button", name=re.compile("^Mit (Claude|ChatGPT) fragen$")).click()
        expect(notice).to_be_hidden()
        assert page.evaluate("App.connect.planOf(App.agentChat.pick().model_id)") in ("claude", "chatgpt")
    finally:
        context.close()


@pytest.mark.parametrize("view", [WIDE, DARK, PHONE, PHONE_DARK, SMALL], ids=named)
def test_an_empty_plan_is_said_at_the_field_with_a_way_on(browser, phase4_server, view):
    computer = Computer(device(claude=provider("claude", state="limited", used=(1.0, 0.5))))
    context, page = open_app(browser, phase4_server, computer, view)
    try:
        pick(page, OPUS)
        notice = page.locator("#agentComposerNotice")
        expect(notice).to_contain_text(re.compile(r"Dein Claude-Abo ist bis .*\d\d:\d\d aufgebraucht\."))
        assert "aufgebraucht" not in page.locator("#questionInput").get_attribute("placeholder")
        shot(page, f"leer-abo-{named(view)}")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        notice.get_by_role("button", name="Mit ChatGPT fragen").click()
        expect(notice).to_be_hidden()
        assert page.evaluate("App.connect.planOf(App.agentChat.pick().model_id)") == "chatgpt"
    finally:
        context.close()


@pytest.mark.parametrize("view", [WIDE, PHONE_DARK, SMALL], ids=named)
def test_several_models_say_how_little_is_left(browser, phase4_server, view):
    computer = Computer(device(claude=provider("claude", used=(0.82, 0.5))))
    context, page = open_app(browser, phase4_server, computer, view)
    try:
        pick(page, OPUS)
        open_models(page)
        menu = page.locator(MENU)
        menu.locator('[data-focus-key="level:models"]').click()
        note = menu.locator(".model-picker-plan-foot .model-picker-plan-note")
        expect(note).to_have_count(0)
        menu.get_by_role("switch", name="Mehrere gleichzeitig fragen").click()
        expect(note.locator("strong")).to_have_text("5-Stunden-Limit: 18 % übrig")
        expect(note).to_contain_text("Alle ausgewählten Modelle teilen sich dieses Limit.")
        shot(page, f"knapp-mehrere-{named(view)}")
    finally:
        context.close()
