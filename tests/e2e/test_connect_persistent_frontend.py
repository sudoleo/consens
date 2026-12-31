"""Persistent (docs/connect.md): picked like any level of reasoning, and the
chat says until when the model waits."""
import re
from datetime import datetime, timedelta, timezone

import pytest
from playwright.sync_api import expect
from test_connect_frontend import (  # noqa: F401 - pytest finds the server here
    DESKTOP, MAC, MENU, PHONE_DARK, ask, device, frame, open_app, open_models, phase4_server, pick, provider, shot, suffix)
from test_connect_helper_bar import TURN, sent
from test_connect_helpers_frontend import Team

ASTRA = f"plan:chatgpt:gpt-6.3-astra#{MAC}"


@pytest.mark.parametrize("view", [DESKTOP, PHONE_DARK], ids=suffix)
def test_it_is_picked_for_a_chat_that_then_says_until_when_it_waits(browser, phase4_server, view):
    chatgpt = {**provider("chatgpt"), "models": [{"id": "gpt-6.3-astra", "label": "GPT-6.3-Astra", "efforts": ["low", "medium", "high", "xhigh", "max", "persistent"], "default": True}]}
    context, page = open_app(browser, phase4_server, Team(device(chatgpt=chatgpt)), view)
    try:
        pick(page, ASTRA)
        open_models(page)
        menu = page.locator(MENU)
        menu.locator('[data-picker-level="secondary"]').click()
        level = menu.get_by_role("option", name="Persistent")
        expect(level).to_contain_text("Arbeitet allein weiter, bis das Ziel erreicht ist")
        page.wait_for_timeout(350)
        shot(page, f"persistent-auswahl-{suffix(view)}")
        level.click()
        page.keyboard.press("Escape")
        ask(page, "Achte auf die Tests und melde dich, wenn alles grün ist.")
        assert sent(page)["reasoning_effort"] == "persistent"
        frame(page, "accepted", chat_id=sent(page)["chat_id"], turn_id=TURN, status="accepted")
        frame(page, "activity", version=1, id="m1/note", kind="progress", text="Zwei Tests laufen noch. Ich sehe in einer halben Stunde wieder nach.")
        until = (datetime.now(timezone.utc) + timedelta(minutes=30)).isoformat()
        frame(page, "activity", version=1, id="w1/tool", step_id="m1", kind="tool", name="wait", status="running", ends_at=until)
        expect(page.locator("#agentAnswer")).to_contain_text(re.compile(r"Wartet bis .*\d\d:\d\d"))
        page.wait_for_timeout(350)
        shot(page, f"persistent-wartet-{suffix(view)}")
    finally:
        context.close()
