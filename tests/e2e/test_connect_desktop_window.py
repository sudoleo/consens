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


def test_full_access_needs_a_deliberate_choice_and_another_key_press(browser):
    view = {
        "title": "Was dürfen deine Chats?", "name": "person@example.com",
        "choices": [
            {"title": "Ganzer Computer", "text": "Darf überall arbeiten.", "command": "confirm all next confirmed-2", "confirm": "Vollzugriff erlauben"},
            {"title": "Deine Ordner", "text": "Du wählst die Ordner.", "command": "confirm folder next"},
            {"title": "Neuer Ordner", "text": "Jeder Chat bekommt einen eigenen Ordner.", "command": "confirm own next"},
        ],
        "facts": [], "careful": True,
        "button": {"text": "Mein Konto verbinden", "command": ""},
        "cancel": {"text": "Abbrechen", "command": "decline next"},
    }
    with browser.new_context(viewport={"width": 420, "height": 610}) as context:
        page = context.new_page()
        page.add_init_script("window.messages = []; window.ipc = {postMessage: m => messages.push(m)}; window.first = " + json.dumps(view))
        page.goto((Path(__file__).resolve().parents[2] / "desktop/ui/page.html").as_uri())
        own = page.get_by_role("radio", name="Neuer Ordner", exact=False)
        expect(own).not_to_be_checked()
        expect(page.get_by_role("button", name="Mein Konto verbinden")).to_be_disabled()
        page.get_by_role("radio", name="Ganzer Computer", exact=False).click()
        expect(page.get_by_role("radio", name="Ganzer Computer", exact=False)).to_be_checked()
        page.keyboard.press("Tab")
        page.wait_for_timeout(700)
        page.keyboard.press("Enter")
        expect(page.get_by_role("button", name="Mein Konto verbinden")).to_be_focused()
        page.keyboard.press("Space")
        expect(page.get_by_role("button", name="Abbrechen")).to_be_focused()
        expect(page.get_by_text("person@example.com")).to_be_visible()
        confirm = page.get_by_role("button", name="Vollzugriff erlauben")
        confirm.press("Enter")
        assert page.evaluate("messages.filter(m => m.startsWith('do '))") == []
        confirm.press("Space")
        assert page.evaluate("messages.filter(m => m.startsWith('do '))") == []
        page.wait_for_timeout(700)
        confirm.press("Space")
        assert page.evaluate("messages.filter(m => m.startsWith('do '))") == ["do confirm all next confirmed-2"]


SMALL = {
    "de": {
        "title": "Was dürfen deine Chats?", "text": "Vergleiche die Zahl mit der auf consens.io und prüfe dein Konto.",
        "browser": "Dieser Browser bleibt für den gewählten Zugriff zugelassen.", "approved": "Schon freigegeben für „Deine Ordner“:",
        "levels": [("Neuer Ordner", "Jeder Chat bekommt einen eigenen Ordner. Erlaubst du einen Befehl, kann er auch andere Dateien erreichen."),
                   ("Deine Ordner", "Du wählst die Ordner im Chat aus. Manche Befehle brauchen auch dort deine Zustimmung."),
                   ("Ganzer Computer", "Mit Full Auto darf die KI Dateien ändern und löschen, Befehle ausführen und Internetadressen aufrufen, ohne zu fragen.")],
        "next": "Danach geht es im geöffneten Tab auf consens.io weiter.", "go": "Zahl stimmt – Konto verbinden", "cancel": "Abbrechen",
    },
    "en": {
        "title": "What can your chats do?", "text": "Compare the number with the one on consens.io and check your account.",
        "browser": "This browser stays approved for the access you choose.", "approved": "Already approved for “Your folders”:",
        "levels": [("New folder", "Each chat gets its own folder. A command you allow may also reach other files."),
                   ("Your folders", "You choose folders in the chat. Some commands need your approval even there."),
                   ("Whole computer", "With Full Auto, the AI can change and delete files, run commands and open web addresses without asking.")],
        "next": "Then continue in the open consens.io tab.", "go": "Numbers match – connect account", "cancel": "Cancel",
    },
}


@pytest.mark.parametrize("language", ["de", "en"])
@pytest.mark.parametrize("folders", [[], ["/Users/alex/Musik"], [f"/Users/alex/Projekte/website-{i}" for i in range(4)]])
def test_every_level_is_in_sight_on_a_small_screen(browser, language, folders):
    words = SMALL[language]
    view = {
        "title": words["title"], "name": "person@example.com", "code": "2871 8768", "text": words["text"], "careful": True,
        "folder_label": words["approved"], "folders": folders, "full_access": ["Title", "Text"],
        "choices": [{"title": title, "text": text, "command": f"confirm {at}"} for at, (title, text) in enumerate(words["levels"])],
        "facts": [{"icon": "browser", "text": "Mac, Safari\n" + words["browser"]}], "next_step": words["next"],
        "button": {"text": words["go"], "command": ""}, "cancel": {"text": words["cancel"], "command": "decline"},
    }
    # 1280 × 720 points less the menu bar and the Dock, as measured on a Mac.
    with browser.new_context(viewport={"width": 420, "height": 500}, screen={"width": 1280, "height": 623}) as context:
        page = context.new_page()
        page.add_init_script("Object.defineProperty(navigator, 'platform', {value: 'MacIntel'}); window.messages = []; "
                             "window.ipc = {postMessage: m => messages.push(m)}; window.first = " + json.dumps(view))
        page.goto((Path(__file__).resolve().parents[2] / "desktop/ui/page.html").as_uri())
        height = int(page.evaluate("messages[0].split(' ')[1]"))
        assert height <= 563
        page.set_viewport_size({"width": 420, "height": height})
        box = page.locator(".choices").bounding_box()
        for title, _ in words["levels"]:
            level = page.get_by_role("radio", name=title, exact=False)
            expect(level).not_to_be_checked()
            name = level.locator("b").bounding_box()
            assert name["y"] >= box["y"] and name["y"] + name["height"] <= box["y"] + box["height"], title
        if folders:
            expect(page.get_by_text(folders[0])).to_be_in_viewport(ratio=1)
        expect(page.get_by_role("button", name=words["go"])).to_be_in_viewport(ratio=1)
        expect(page.get_by_role("button", name=words["go"])).to_be_disabled()
        expect(page.get_by_role("button", name=words["cancel"])).to_be_in_viewport(ratio=1)
