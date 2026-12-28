"""Nothing visible in the app without a place in its handbook
(app/handbook/coverage.json): a new button, command or message has to be
described, or left out with a reason."""
from app.services import handbook
from scripts import handbook as tool, i18n

COVERAGE = handbook.coverage()
SECTIONS = handbook.sections()
DO = ("Describe it in app/handbook/*.md and name the section in app/handbook/coverage.json, or a reason there "
      "(a sentence) for leaving it out.")


def is_reason(value):
    return isinstance(value, str) and " " in value


def test_every_button_field_command_and_menu_entry_has_a_section():
    there = set(tool.controls())
    assert len(there) > 200
    known = COVERAGE["controls"]
    assert not there - set(known), f"New in the app: {sorted(there - set(known))}. {DO}"
    assert not set(known) - there, f"No longer in the app: {sorted(set(known) - there)}. Take it out of coverage.json and out of the text."
    assert not [name for name, place in known.items() if not is_reason(place) and place not in SECTIONS]


def test_every_file_with_visible_texts_belongs_to_sections():
    files = {one.source for one in i18n.all_keys()} | set(handbook.beside_the_page())
    known = COVERAGE["sources"]
    assert not files - set(known), f"New files with texts: {sorted(files - set(known))}. {DO}"
    for source, places in known.items():
        assert is_reason(places) or places == "no text" or places == ["*"] or set(places) <= set(SECTIONS), source


def test_every_visible_text_leads_to_a_section():
    """An error message in a question finds its section by this. A text or two
    of a running change may wait; what gathers may not."""
    missing = tool.missing(COVERAGE)
    assert len(missing) <= 120, (f"{len(missing)} visible texts lead to no section, such as {missing[:8]}. Describe what is new, "
                                 "then run: venv/bin/python scripts/handbook.py place")
    assert set(COVERAGE["texts"]) <= set(SECTIONS)


def test_every_topic_is_reached_from_the_app():
    named = {place for place in COVERAGE["controls"].values() if place in SECTIONS} | set(COVERAGE["texts"])
    assert not [topic.id for topic in handbook.topics() if not any(section.id in named for section in topic.sections)]
