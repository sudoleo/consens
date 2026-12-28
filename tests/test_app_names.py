"""What the agent calls the things of the app is what the user sees there."""
import json
import re
from pathlib import Path

from app.services import agent_settings, app_names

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


def test_the_paths_the_agent_hears_are_among_the_names():
    source = Path(agent_settings.__file__).read_text(encoding="utf-8")
    text = re.sub(r'"\s*\n\s*f?"', "", source)
    paths = re.findall(r"Settings > ([A-Z]\w+)", text)
    assert paths and set(paths) <= set(app_names.NAMES)
    assert all(name in PAGE for name in ("Let Agent update memory", "Pass notes to the agent"))
