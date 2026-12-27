"""Use the desktop dialog itself, with the window size and IPC supplied by the test."""
import json
from pathlib import Path

import pytest
from playwright.sync_api import expect


@pytest.mark.parametrize("available", [560, 650, 1000])
def test_long_command_keeps_refusal_visible_and_requires_reading(browser, available):
    view = {
        "title": "Darf Claude diesen\nBefehl ausführen?",
        "quote": "cat " + " ".join(f"Beispiel-{i:03}.txt" for i in range(55)),
        "to_the_end": "Scrolle bis zum Ende.",
        "choices": [], "facts": [], "careful": True,
        "button": {"text": "Einmal erlauben", "command": "once"},
        "more": {"text": "Immer erlauben", "command": "always"},
        "cancel": {"text": "Nicht erlauben", "command": "deny"},
    }
    with browser.new_context(viewport={"width": 420, "height": 500}, screen={"width": 1280, "height": available}) as context:
        page = context.new_page()
        page.add_init_script("window.messages = []; window.ipc = {postMessage: m => messages.push(m)}; window.first = " + json.dumps(view))
        page.goto((Path(__file__).resolve().parents[2] / "desktop/ui/page.html").as_uri())
        height = int(page.evaluate("messages[0].split(' ')[1]"))
        assert height <= available - 60
        page.set_viewport_size({"width": 420, "height": height})
        expect(page.get_by_role("button", name="Nicht erlauben")).to_be_in_viewport(ratio=1)
        quote = page.locator(".quote")
        allow = page.get_by_role("button", name="Einmal erlauben")
        expect(allow).to_be_disabled()
        # A locator click would wait for permission and skip the premature click.
        box = allow.bounding_box()
        page.mouse.click(box["x"] + 50, box["y"] + 20)
        assert page.evaluate("messages.length") == 1
        quote.press("End")
        expect(allow).to_be_enabled()
        allow.click()
        assert page.evaluate("messages.slice(1)") == ["do once"]
