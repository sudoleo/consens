"""Fast and Persistent (docs/connect.md): two signs in the model picker, seen
at the model once they are on, and the chat says until when the model waits."""
import re
from datetime import datetime, timedelta, timezone

import pytest
from playwright.sync_api import expect
from test_connect_access import Habits, start
from test_connect_frontend import DARK, DESKTOP, MAC, MENU, PHONE, PHONE_DARK, ask, frame, open_models, phase4_server, pick, shot, suffix  # noqa: F401 - pytest finds the server here
from test_connect_helper_bar import TURN, sent

ASTRA, SOL, OPUS = (f"plan:{model}#{MAC}" for model in ("chatgpt:gpt-6.3-astra", "chatgpt:gpt-6.2-sol", "claude:opus"))


def computer():
    station = Habits()
    station.devices[0]["providers"]["chatgpt"]["models"] = [
        {"id": "gpt-6.3-astra", "label": "GPT-6.3-Astra", "efforts": ["low", "medium", "high", "xhigh", "max", "persistent"], "default": True},
        {"id": "gpt-6.2-sol", "label": "GPT-6.2-Sol", "efforts": ["low", "medium", "high"], "default": False}]
    return station


@pytest.mark.parametrize("view", [DESKTOP, DARK, PHONE, PHONE_DARK, (320, 568, "light")], ids=["desktop", "dark", "phone", "phone-dark", "narrow"])
def test_both_are_switched_on_in_the_picker_and_seen_at_the_model(browser, phase4_server, view):
    context, page, station = start(browser, phase4_server, view, computer(), model=ASTRA)
    chip, menu = page.locator(".agent-model-picker .model-picker-display"), page.locator(MENU)
    signs = chip.locator(".model-picker-mode-icon")
    name = f"{suffix(view)}-{view[0]}"
    try:
        expect(signs).to_have_count(0)
        open_models(page)
        fast, lasting = menu.get_by_role("button", name="Schnell"), menu.get_by_role("button", name="Persistent", exact=True)
        for one in (fast, lasting):
            expect(one).to_have_attribute("aria-pressed", "false")
        page.wait_for_timeout(350)  # the menu grows while it opens
        for one in (fast, lasting):
            assert one.bounding_box()["height"] >= (44 if view[0] < 700 else 32)
        shot(page, f"symbole-aus-{name}")
        fast.click()
        expect(fast).to_have_attribute("aria-pressed", "true")
        expect(menu).to_contain_text("Schnell: alle ChatGPT-Chats, mehr Verbrauch")
        lasting.click()
        expect(lasting).to_have_attribute("aria-pressed", "true")
        expect(menu.locator('[data-picker-level="secondary"]')).to_contain_text("Persistent")
        assert menu.evaluate("el => el.scrollWidth <= el.clientWidth")
        page.wait_for_timeout(350)
        shot(page, f"symbole-an-{name}")
        assert station.fast
        page.keyboard.press("Escape")
        expect(signs).to_have_count(2)
        expect(chip).to_have_attribute("aria-label", re.compile("Persistent.*Schnell"))
        page.mouse.move(2, 2)
        page.wait_for_timeout(350)
        shot(page, f"symbole-knopf-{name}")
        # Another model cannot do the one, another plan neither.
        pick(page, SOL)
        expect(signs).to_have_count(1)
        open_models(page)
        expect(lasting).to_have_count(0)
        fast.click()
        expect(fast).to_have_attribute("aria-pressed", "false")
        expect(signs).to_have_count(0)
        assert not station.fast
        page.keyboard.press("Escape")
        pick(page, OPUS)
        open_models(page)
        expect(menu.locator(".model-picker-mode")).to_have_count(0)
    finally:
        context.close()


def test_a_second_tap_brings_back_the_level_from_before(browser, phase4_server):
    context, page, _ = start(browser, phase4_server, DESKTOP, computer(), model=ASTRA)
    level = page.locator("#agentReasoningEffort")
    try:
        open_models(page)
        menu = page.locator(MENU)
        menu.locator('[data-picker-level="secondary"]').click()
        menu.get_by_role("option", name="Hoch", exact=False).first.click()
        expect(level).to_have_value("high")
        if not menu.count():
            open_models(page)
        lasting = menu.get_by_role("button", name="Persistent", exact=True)
        lasting.click()
        expect(level).to_have_value("persistent")
        lasting.click()
        expect(level).to_have_value("high")
    finally:
        context.close()


@pytest.mark.parametrize("view", [DESKTOP, PHONE_DARK], ids=suffix)
def test_the_chat_says_until_when_it_waits(browser, phase4_server, view):
    context, page, _ = start(browser, phase4_server, view, computer(), model=ASTRA)
    try:
        open_models(page)
        page.locator(MENU).get_by_role("button", name="Persistent", exact=True).click()
        page.keyboard.press("Escape")
        ask(page, "Achte auf die Tests und melde dich, wenn alles grün ist.")
        assert sent(page)["reasoning_effort"] == "persistent"
        expect(page.locator(".agent-model-picker .model-picker-display .model-picker-mode-icon")).to_have_count(1)
        frame(page, "accepted", chat_id=sent(page)["chat_id"], turn_id=TURN, status="accepted")
        frame(page, "activity", version=1, id="m1/note", kind="progress", text="Zwei Tests laufen noch. Ich sehe in einer halben Stunde wieder nach.")
        until = (datetime.now(timezone.utc) + timedelta(minutes=30)).isoformat()
        frame(page, "activity", version=1, id="w1/tool", step_id="m1", kind="tool", name="wait", status="running", ends_at=until)
        expect(page.locator("#agentAnswer")).to_contain_text(re.compile(r"Wartet bis .*\d\d:\d\d"))
        page.wait_for_timeout(350)
        shot(page, f"persistent-wartet-{suffix(view)}")
    finally:
        context.close()
