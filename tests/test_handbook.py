"""The handbook the agents read (app/services/handbook.py): every section can be
read by every account, names and figures exist, and a question finds its section."""
import itertools
import json
import re
from pathlib import Path

import pytest

from app.core.entitlements import TIERS
from app.services import app_names, handbook, handbook_figures
from scripts import i18n

SECTIONS = handbook.sections()
QUESTIONS = json.loads(Path("tests/fixtures/handbook_questions.json").read_text(encoding="utf-8"))
SOURCES = {path.name: path.read_text(encoding="utf-8") for path in sorted(handbook.ROOT.glob("*.md"))}


@pytest.fixture(scope="module")
def visible():
    """Every text the app shows, with the parts of those that carry markup."""
    texts = {one.key for one in i18n.all_keys()} | set(handbook.other_names()) | set(app_names.NAMES)
    parts = {part.strip() for text in texts if "<" in text for part in re.split(r"</?\d+/?>", text)}
    return texts | parts


def test_every_section_reads_well_for_every_account():
    features = sorted(handbook.MISSING)
    for language, tier, on in itertools.product(("de", "en"), TIERS, (True, False)):
        reader = handbook.Reader(language, tier, dict.fromkeys(features, on))
        for section in SECTIONS.values():
            text = handbook.text_of(section, reader)
            assert len(text) >= 40, section.id
            assert not re.search(r"\{\{|\}\}|\{%|\[\[|\]\]", text), (section.id, text)
            # People see shares of an allowance and multiples, never money.
            assert not re.search(r"€|\bEUR\b|\beuros?\b|\$\d|\bdollars?\b", text, re.I), section.id


def test_a_section_stays_small_and_ids_and_titles_are_unique():
    assert max(len(section.body) for section in SECTIONS.values()) <= 1500
    titles = [section.title.casefold() for section in SECTIONS.values()] + [topic.title.casefold() for topic in handbook.topics()]
    assert len(titles) == len(set(titles))


def test_every_name_of_a_button_or_message_is_one_the_app_shows(visible):
    """Renamed or gone in the app, a name breaks here instead of living on."""
    named = {(section.id, name) for section in SECTIONS.values() for name in re.findall(r"\[\[(.+?)\]\]", section.body)}
    assert len(named) > 300
    # Some words are only found as they stand in the script or the iPhone app.
    script = "\n".join(path.read_text(encoding="utf-8") for folder, kind in (("static/js", "*.js"), ("ios/Consens", "*.swift"))
                       for path in Path(folder).rglob(kind))
    gone = sorted((where, name) for where, name in named if name not in visible
                  and not any(quote + name + quote in script for quote in "'\""))
    assert not gone, f"No longer in the app (or never was): {gone}"


def test_every_figure_exists_and_none_is_left_over():
    body = " ".join(section.body for section in SECTIONS.values())
    used = set(re.findall(r"\{\{\s*(\w+)", body)) - {"tier", "left"}
    assert used == set(handbook_figures.figures())


def test_figures_are_those_the_app_enforces():
    from app.services import agent_files, agent_memory, chat_store
    figures = handbook_figures.figures()
    assert figures["max_chats"] == f"{chat_store.MAX_CHATS_PER_OWNER:,}"
    assert figures["file_days"] == str(agent_files.RETENTION_DAYS)
    assert figures["max_memories"] == str(agent_memory.MAX_ITEMS)
    with pytest.raises(LookupError):
        handbook_figures._source("connect/helpers.mjs", "NOT_THERE")


def test_every_feature_a_section_depends_on_can_be_looked_up():
    features = set(handbook._checks("u", None))
    assert features == set(handbook.MISSING)
    used = {name for section in SECTIONS.values() for name in section.needs}
    used |= {name for section in SECTIONS.values() for name in re.findall(r"has\.(\w+)", section.body)}
    assert used <= features


def test_what_an_account_does_not_have_is_said_and_what_is_unknown_is_not():
    ask = lambda **has: handbook.search("plan-git", handbook.Reader(has=has))["sections"][0]
    assert "not switched on for this account" in ask(own_plans=False)["not_for_this_account"]
    assert "not_for_this_account" not in ask(own_plans=True)
    assert "not_for_this_account" not in ask()


@pytest.mark.parametrize("has", [{}, {"own_plans": True, "gemini_plan": False}])
def test_nobody_hears_of_a_gemini_plan_before_it_is_switched_on_for_them(has):
    """Not even that it is missing. Unknown counts as not switched on."""
    about = re.compile(r"\bagy\b|Antigravity|Gemini.{0,3}(plan|Abo)|Gemini (asks|works|does)", re.I)
    assert not [section.id for section in SECTIONS.values() if handbook.UNTOLD & set(section.needs)]
    for chat in (handbook.CONSENS, handbook.PLAN):
        reader = handbook.Reader(has=has, chat=chat)
        for question in ("Gemini Abo verbinden", "use my Gemini plan", "agy login", "Antigravity CLI", "own-plan", "plan-sign-in", ""):
            assert not about.search(json.dumps(handbook.search(question, reader))), question
    own = [section for section in SECTIONS.values() if section.topic in handbook.PLAN_TOPICS]
    assert not [section.id for section in own if "Gemini" in handbook.text_of(section, handbook.Reader(has=has))]
    told = [section.id for section in own if "Gemini" in handbook.text_of(section, handbook.Reader(has={"gemini_plan": True}))]
    assert {"own-plan", "plan-sign-in", "plan-signed-out", "plan-update"} <= set(told)


def test_the_search_goes_by_nothing_the_reader_was_not_told():
    """Also where no word of it is shown: the plan must not push other sections aside."""
    without = handbook.index()
    assert not {word for weights in without.weights.values() for word in weights} & set(handbook._tokens("agy Antigravity"))
    for section in SECTIONS.values():
        for text in (section.words, section.body):
            assert not any(name in handbook._UNTOLD_PART.sub("", text) for name in handbook.UNTOLD), section.id
    texts = handbook.coverage()["texts"]
    untold = {text for known in handbook.coverage()["untold"].values() for text in known}
    assert untold <= {text for known in texts.values() for text in known}
    names = re.compile(r"\bGemini\b|\bagy\b|Antigravity")
    assert not [text for section in SECTIONS.values() if section.topic in handbook.PLAN_TOPICS
                for text in texts.get(section.id, ()) if names.search(text) and text not in untold]
    own = {section.title for section in SECTIONS.values() if section.topic in handbook.PLAN_TOPICS}
    for chat in (handbook.CONSENS, handbook.PLAN):
        found = lambda question, **has: handbook.search(question, handbook.Reader(has=has, chat=chat))
        titles = lambda question, **has: [one["title"] for one in found(question, **has).get("sections", [])]
        assert found("agy")["found"] == found("what is Antigravity")["found"] == "nothing"
        for question in ("Can I use Gemini here?", "Kann ich hier Gemini nutzen?"):
            assert SECTIONS["choose-model"].title in titles(question), question
        for question in ("agy", "Gemini Abo verbinden"):
            assert set(titles(question, gemini_plan=True)) & own, question


def test_the_language_of_the_app_decides_its_words():
    find = lambda language: handbook.search("log-out", handbook.Reader(language))["sections"][0]["text"]
    assert "“Log out”" in find("en")
    assert "“Log out”" not in find("de") and f"“{handbook.shown('Log out', 'de')}”" in find("de")


def test_the_reader_of_an_account_says_only_what_could_be_read(monkeypatch):
    def broken(uid, db):
        return {"own_plans": lambda: True, "google": lambda: 1 / 0, "mcp": lambda: False}
    monkeypatch.setattr(handbook, "_checks", broken)
    monkeypatch.setattr(handbook, "_allowance", lambda *_: {"left": "40%"})
    from app.services import account_language
    monkeypatch.setattr(account_language, "of", lambda uid, db=None: "de")
    reader = handbook.reader_for("u", db=None, tier="plus", chat=handbook.PLAN)
    assert (reader.language, reader.tier, reader.has, reader.chat) == ("de", "plus", {"own_plans": True, "mcp": False}, "plan")
    assert "40% is left" in handbook.text_of(SECTIONS["allowance"], reader)


def test_the_share_left_is_the_one_of_the_ring():
    assert [handbook.share_left(*pair) for pair in ((0, 100), (1, 1000), (555, 1000), (1200, 1000))] == ["0%", "<1%", "55%", "100%"]


# --- finding ---------------------------------------------------------------

def test_without_a_question_it_names_its_topics_and_a_topic_its_sections():
    reader = handbook.Reader()
    overview = handbook.search("", reader)
    assert [one["topic"] for one in overview["topics"]] == [topic.title for topic in handbook.topics()]
    topic = handbook.topics()[0]
    assert handbook.search(topic.title, reader)["sections"] == [one.title for one in topic.sections]


def test_a_title_brings_exactly_its_section():
    for section in SECTIONS.values():
        found = handbook.search(section.title, handbook.Reader())
        assert [one["title"] for one in found["sections"]] == [section.title]


def test_what_it_does_not_know_it_says_and_lists_what_there_is():
    found = handbook.search("what is the capital of Mongolia", handbook.Reader())
    assert found["found"] == "nothing" and "sections" not in found
    assert sum(map(len, found["sections_by_topic"].values())) == len(SECTIONS)


def test_a_loose_match_says_so():
    strange = handbook.search("Unterschied brutto netto", handbook.Reader())
    assert "note" in strange


@pytest.mark.parametrize("message, section", [
    ("The response reached its output limit.", "answer-ended-early"),
    ("Dieser Link ist abgelaufen oder wurde schon benutzt.", "link-expired"),
    ("Your computer is busy right now", "plan-not-started"),
])
def test_the_wording_of_a_message_finds_its_section(message, section):
    given = [one["title"] for one in handbook.search(message, handbook.Reader())["sections"]]
    assert SECTIONS[section].title in given


def test_a_reply_stays_small():
    longest = max(len(json.dumps(handbook.search(one["q"], handbook.Reader(chat=one["chat"])), ensure_ascii=False)) for one in QUESTIONS)
    assert longest < 16_000


def rates(questions, words="q"):
    first = given = 0
    titles = {section.title: section.id for section in SECTIONS.values()}
    for one in questions:
        found = [titles[part["title"]] for part in handbook.search(one[words], handbook.Reader(chat=one["chat"])).get("sections", [])]
        first += bool(found) and found[0] in one["want"]
        given += any(name in one["want"] for name in found)
    return first / len(questions), given / len(questions)


def test_questions_find_their_section():
    """340 questions written by somebody who had seen the titles only, in
    German and English, dictated, misspelled, vague. ``want`` are the sections
    that answer one. The third set was measured once and never used to improve
    the search: 66 % first, 84 % among what is given; in the words an agent
    would ask with (``as_agent``) 81 % and 94 %. A little room, so that a new
    section or word does not break this at once; a real step back does."""
    asked = {name: [one for one in QUESTIONS if one["set"] == name and one["want"]] for name in ("first", "second", "third")}
    assert sum(map(len, asked.values())) == 340
    for (first, given), (least_first, least_given) in ((rates(asked["first"]), (0.85, 0.91)), (rates(asked["second"]), (0.65, 0.78)),
                                                       (rates(asked["third"]), (0.62, 0.77)), (rates(asked["third"], "as_agent"), (0.78, 0.92))):
        assert first >= least_first and given >= least_given, (first, given)


@pytest.mark.parametrize("question, section", [
    ("Wie teile ich eine Antwort?", "share-answer"), ("create a project", "projects"), ("Chat löschen", "delete-chat"),
    ("Datei hochladen", "attach-files"), ("change the model", "choose-model"), ("dark mode", "appearance"),
    ("Claude verbinden", "own-plan"), ("was kostet consens", "early-access"), ("diktieren", "dictation"),
    ("Erinnerung einrichten", "one-time-task"), ("Prüfer ausschalten", "reviewers-off"), ("delete my account", "delete-account"),
])
def test_a_few_plain_words_bring_the_main_section(question, section):
    assert SECTIONS[section].title in [one["title"] for one in handbook.search(question, handbook.Reader())["sections"]]


def test_every_section_has_words_people_ask_with():
    asked = json.loads(handbook.ASKED.read_text(encoding="utf-8"))
    assert set(asked) == set(SECTIONS), "app/handbook/asked.json needs a few questions for each section, and only for those there are"
    assert all(len(questions) >= 5 for questions in asked.values())
    assert all(section.words for section in SECTIONS.values())


def test_what_an_account_has_is_read_from_the_real_switches(monkeypatch, caplog):
    """Each check calls the function that decides it in the app: one that was
    renamed would otherwise only leave a warning in the log."""
    import sys
    from app.api.routers import agent_workspace  # noqa: F401 - loaded before its database is replaced
    from app.core import security
    from test_chat_history import FakeChatDatabase
    database, real = FakeChatDatabase(), security.db_firestore
    for name, module in list(sys.modules.items()):
        if name.startswith("app.") and getattr(module, "db_firestore", None) is real:
            monkeypatch.setattr(module, "db_firestore", database)
    reader = handbook.reader_for("someone", db=database, tier="free")
    assert set(reader.has) == set(handbook.MISSING)
    assert set(reader.figures) >= {"left", "allowance_plus", "allowance_pro"}
    assert not [record for record in caplog.records if "handbook" in record.message]
