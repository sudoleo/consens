"""What the agent calls the things of the app is what the user sees there."""
import json
from pathlib import Path

from app.services import app_names

PAGE = " ".join(Path("templates/index.html").read_text(encoding="utf-8").split())


def test_every_name_has_the_german_one_of_the_page():
    told = app_names.told("de")
    assert told["Reviewers"] == "Prüfer" and told["Memory"] == "Gedächtnis" and told["Image"] == "Bild"
    # A switch whose entry carries its explanation too.
    assert told["Let Agent update memory"] and "<" not in json.dumps(told)
    same = {name for name in app_names.NAMES if told[name] == name}
    assert same <= {"Agent"}, same


def test_an_english_app_keeps_its_names_in_a_german_chat():
    assert "also when you answer in another language" in app_names.told("en")


def test_the_switches_the_agent_hears_of_are_on_the_page():
    assert all(name in PAGE for name in ("Let Agent update memory", "Pass notes to the agent"))
