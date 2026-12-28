"""The handbook of consens.io (app/services/handbook.py) from the command line.

    venv/bin/python scripts/handbook.py ask "wo sehe ich mein Limit"
    venv/bin/python scripts/handbook.py place

``ask`` shows which sections a question finds. ``place`` gives every visible
text of the app a section in app/handbook/coverage.json: the closest one of
those its file belongs to (``sources``). A text that has a place keeps it, so a
wrong one can be corrected there by hand; a text the app no longer shows goes.
``untold`` is kept by hand: texts only an account with such a feature sees.
"""
from __future__ import annotations

from html.parser import HTMLParser
import json
from pathlib import Path
import re
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app.services import handbook  # noqa: E402
from scripts import i18n  # noqa: E402


def shown_in_app(coverage: dict) -> dict[str, list[str]]:
    """Every visible text that says something -> the sections of its files."""
    found: dict[str, list[str]] = {}
    beside = [(text, source) for source, texts in handbook.beside_the_page().items() for text in texts]
    for text, source in [*((one.key, one.source) for one in i18n.all_keys()), *beside]:
        places = coverage["sources"].get(source)
        if isinstance(places, list) and handbook.says_something(text):
            known = found.setdefault(text, [])
            # The page itself holds a piece of everything.
            known.extend(place for place in (handbook.sections() if places == ["*"] else places) if place not in known)
    return found


class _Controls(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.found: list[str] = []

    def handle_starttag(self, tag: str, attrs: list) -> None:
        name = dict(attrs).get("id")
        if name and tag in {"a", "button", "input", "select", "textarea"}:
            self.found.append(name)


def controls() -> list[str]:
    """Every button, field and switch of /app by its id, every command of the
    palette and every entry of a chat's menu."""
    page = _Controls()
    page.feed(re.sub(r"\{#.*?#\}|\{%.*?%\}|\{\{.*?\}\}", "", (ROOT / "templates/index.html").read_text(encoding="utf-8"), flags=re.S))
    commands = re.findall(r'^\s+\{ id: "([\w-]+)", title:', (ROOT / "static/js/commands.js").read_text(encoding="utf-8"), re.M)
    menu = re.search(r"^const BOOKMARK_MENU_ITEMS = \[(.*?)^\];", (ROOT / "static/firebase.js").read_text(encoding="utf-8"), re.M | re.S)
    return [*page.found, *(f"command {name}" for name in commands),
            *(f"chat menu {name}" for name in re.findall(r'^  \["(\w+)", "', menu[1], re.M))]


def missing(coverage: dict) -> list[str]:
    placed = {text for texts in coverage["texts"].values() for text in texts}
    return sorted(set(shown_in_app(coverage)) - placed)


def place(coverage: dict) -> int:
    texts = shown_in_app(coverage)
    placed = {text: section for section, known in coverage["texts"].items() for text in known
              if text in texts and section in handbook.sections()}
    new = [text for text in texts if text not in placed]
    for text in new:
        ranked = dict(handbook.scores(text))
        placed[text] = max(texts[text], key=lambda section: ranked.get(section, 0))
    coverage["texts"] = {section: sorted(text for text, where in placed.items() if where == section)
                         for section in handbook.sections() if section in placed.values()}
    coverage["untold"] = {name: sorted(text for text in known if text in texts) for name, known in coverage["untold"].items()}
    return len(new)


def main(arguments: list[str]) -> int:
    if arguments[:1] == ["place"]:
        coverage = json.loads(handbook.COVERAGE.read_text(encoding="utf-8"))
        added = place(coverage)
        handbook.COVERAGE.write_text(json.dumps(coverage, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
        print(f"{added} texts placed, {sum(map(len, coverage['texts'].values()))} in all")
        return 0
    if arguments[:1] == ["ask"] and len(arguments) == 2:
        for section, score in handbook.scores(arguments[1])[:8]:
            print(f"{score:.2f}  {section}  ({handbook.sections()[section].title})")
        return 0
    print(__doc__)
    return 2


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
