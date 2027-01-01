"""The handbook of consens.io: what the app can do, for the agents that are asked.

One source for every agent. consens' own agent reads it with ``read_settings``
(services/agent_settings.py), Claude and ChatGPT on the user's own computer
with ``read_handbook`` (routers/connect_handbook.py, connect/handbook.mjs). It
is information about the product, never an instruction to a model.

``app/handbook/*.md`` holds the topics, one file each, cut into small sections
that stand on their own. A section names what it depends on (``needs``), so an
account without that feature is told so. Figures are ``{{ names }}`` from
handbook_figures.py, read from the constants that enforce them, and what the
app shows is written ``[[like this]]``: the reader's language decides which
word stands there.

``app/handbook/coverage.json`` says which visible text of the app belongs to
which section. It is the list of what must be explained
(tests/test_handbook_coverage.py) and what the search knows of the app's own
words: an error message pasted into a question finds its section.

The search (``search``) runs without a model: words, close spellings, parts of
compounds, in German and English. It returns the few sections that fit, or says
that there is none.
"""
from __future__ import annotations

from collections import Counter
from dataclasses import dataclass, field
from functools import lru_cache
import json
import logging
import math
from pathlib import Path
import re
import threading
import unicodedata

from jinja2 import Environment, StrictUndefined

from app.core import i18n
from app.services import app_names

ROOT = Path(__file__).resolve().parents[1] / "handbook"
COVERAGE = ROOT / "coverage.json"
ASKED = ROOT / "asked.json"

# What one look brings: enough for a question that touches two or three places,
# little enough to stay in a conversation.
MOST_SECTIONS = 3
MOST_FURTHER = 5
# After a loose match the title that fits is often among the next ones.
MOST_FURTHER_LOOSE = 12
QUESTION_CHARS = 500
CONSENS, PLAN = "consens", "plan"

_HEAD = re.compile(r"^## (?P<title>.+?) \{#(?P<id>[a-z0-9-]+)\}$")
_NAME = re.compile(r"\[\[(.+?)\]\]")
_MARKUP = re.compile(r"<[^>]*>|\{[^}]*\}")
# What the page puts into a text of its own ("{provider} is busy").
_PLACE = re.compile(r"\{\w*\}")


@dataclass(frozen=True)
class Section:
    id: str
    title: str
    topic: str
    words: str
    needs: tuple[str, ...]
    body: str


@dataclass(frozen=True)
class Topic:
    id: str
    title: str
    about: str
    sections: tuple[Section, ...]


def _topic(path: Path) -> Topic:
    title, about, sections, current = "", "", [], None
    for line in path.read_text(encoding="utf-8").splitlines():
        head = _HEAD.match(line)
        if head:
            current = {"id": head["id"], "title": head["title"], "words": "", "needs": (), "body": []}
            sections.append(current)
        elif current is None:
            if line.startswith("# "):
                title = line[2:].strip()
            elif line.strip():
                about = f"{about} {line.strip()}".strip()
        elif not current["body"] and line.startswith("words: "):
            current["words"] = f"{current['words']}, {line[7:].strip()}".strip(", ")
        elif not current["body"] and line.startswith("needs: "):
            current["needs"] = tuple(line[7:].replace(",", " ").split())
        elif line.strip() or current["body"]:
            current["body"].append(line)
    name = path.stem.split("-", 1)[1]
    return Topic(name, title, about, tuple(
        Section(one["id"], one["title"], name, one["words"], one["needs"], "\n".join(one["body"]).strip())
        for one in sections))


@lru_cache(maxsize=1)
def topics() -> tuple[Topic, ...]:
    return tuple(_topic(path) for path in sorted(ROOT.glob("[0-9]*.md")))


@lru_cache(maxsize=1)
def sections() -> dict[str, Section]:
    return {section.id: section for topic in topics() for section in topic.sections}


@lru_cache(maxsize=1)
def coverage() -> dict:
    return json.loads(COVERAGE.read_text(encoding="utf-8"))


# --- what stands there for this reader -------------------------------------

# Why a feature is missing, in the words of the section's head. The agent must
# neither promise it nor send the person looking for it.
MISSING = {
    "own_plans": "Using an own Claude or ChatGPT plan is not switched on for this account.",
    "claude_plan": "An own Claude plan is not switched on for this account.",
    "chatgpt_plan": "An own ChatGPT plan is not switched on for this account.",
    "gemini_plan": "An own Gemini plan is not switched on for this account.",
    "cloud_computer": "Using the cloud computer from a chat on the own plan is not switched on for this account.",
    "workspace": "The workspace is not switched on for this account.",
    "google": "Gmail and Google Calendar are not switched on for this account.",
    "google_drive": "Adding files from Google Drive is not switched on for this account.",
    "google_writes": "Sending email and changing the calendar are switched off: consens only reads there.",
    "github": "Connecting GitHub is not available for this account.",
    "mcp": "Adding MCP servers is not available right now.",
    "pictures": "Making pictures is switched off right now.",
    "dictation": "Dictation is switched off right now.",
    "helpers": "Helpers of the consens agent are not switched on.",
    "push": "Notifications are not available right now.",
    "telegram": "Telegram is not available right now.",
    "inbox": "This part of the sidebar is not switched on for this account.",
    "files": "Files cannot be stored right now.",
}

# Not told to an account without it, not even that it is missing. A section
# names these only in ``{% if has.… %}``, in its text as in its ``words``, and
# never in ``needs``. Texts of the app that only such an account sees stand in
# coverage.json under ``untold`` as well.
UNTOLD = frozenset({"gemini_plan"})
_UNTOLD_PART = re.compile(rf"\{{% if has\.({'|'.join(sorted(UNTOLD))}) %\}}(.*?)(?:\{{% else %\}}(.*?))?\{{% endif %\}}", re.S)

_environment = Environment(undefined=StrictUndefined, autoescape=False, trim_blocks=True, lstrip_blocks=True)
_template = lru_cache(maxsize=None)(_environment.from_string)


@dataclass
class Reader:
    """Who is asking: their language, tier and what their account has. A
    feature that is not in ``has`` could not be read, and nothing is said of it."""
    language: str = "en"
    tier: str = "free"
    has: dict[str, bool] = field(default_factory=dict)
    # CONSENS or PLAN: in which kind of chat the question was asked.
    chat: str = CONSENS
    # Figures of this account, beside those of the handbook.
    figures: dict[str, str] = field(default_factory=dict)


def text_of(section: Section, reader: Reader) -> str:
    from app.services import connect_access, handbook_figures
    values = {"downloads": connect_access.app_downloads, "left": "", **handbook_figures.figures(), **reader.figures, "tier": reader.tier, "has": _Has(reader.has), "language": reader.language}
    text = _template(section.body).render(values)
    return re.sub(r"\n{3,}", "\n\n", _NAME.sub(lambda found: f"“{_PLACE.sub('…', shown(found[1], reader.language))}”", text)).strip()


class _Has(dict):
    """In a section's conditions: what could not be read counts as there, except what is ``UNTOLD``."""
    def __missing__(self, key):
        if key not in MISSING:
            raise KeyError(key)
        return key not in UNTOLD

    __getattr__ = dict.__getitem__


def shown(name: str, language: str) -> str:
    """The app's word for ``name``: the page's dictionary first, then what only
    the iPhone app or the program on the computer shows."""
    if i18n.catalog(language) is None:
        return name
    found = _patterns().get(name) or app_names.shown(name, language)
    return other_names().get(name, name) if found == name else found


@lru_cache(maxsize=1)
def beside_the_page() -> dict[str, dict[str, str]]:
    """English -> German of what is no part of the page, by where it stands:
    the iPhone app, the consens app on the computer, the terminal."""
    root, found = ROOT.parents[1], {}
    for name in ("ios/Consens", "ios/ConsensShare"):
        texts = found[name] = {}
        for path in sorted((root / name).glob("*.xcstrings")):
            for english, entry in json.loads(path.read_text(encoding="utf-8"))["strings"].items():
                german = entry.get("localizations", {}).get("de", {}).get("stringUnit", {}).get("value")
                texts.setdefault(english, german or english)
    literal = r'"((?:[^"\\]|\\.)*)"'
    for name, pair in (("desktop/src/words.rs", rf"^\s+\w+: {literal}, {literal};$"),
                       ("connect/text.mjs", rf'^  "[\w.]+": \[\s*{literal},\s*{literal},?\s*\]')):
        path = root / name
        found[name] = {_plain(english): _plain(german) for german, english in
                       re.findall(pair, path.read_text(encoding="utf-8") if path.is_file() else "", re.M)}
    return found


def _plain(text: str) -> str:
    return " ".join(re.sub(r"\\(.)", lambda one: " " if one[1] == "n" else one[1], text).replace("{}", "Mac").split())


@lru_cache(maxsize=1)
def other_names() -> dict[str, str]:
    return {english: german for texts in reversed(beside_the_page().values()) for english, german in texts.items()}


def _given(section: Section, reader: Reader) -> dict:
    missing = [MISSING[name] for name in section.needs if reader.has.get(name) is False]
    return {"title": section.title, **({"not_for_this_account": " ".join(missing)} if missing else {}),
            "text": text_of(section, reader)}


# --- finding it ------------------------------------------------------------

_STOP = frozenset("""
a about all also am an and any are as at be been but by can cannot could did do does doing don dont for from get gets
getting got had has have having hello help her here hey hi him his how i if im in into is isnt it its ive just know
like me much my need no not of off on one or our out please so some such tell than that thats the their them then
there these they thing this those to too up us use want was way we were what whats when where which who why will with
without work works would you your yours consens io consensio app
aber alle allem allen als also am an auch auf aus bei beim bin bis bitte da das dass dein deine deinem deinen den denn
der des die dies diese diesem diesen dieser dieses doch dort du ein eine einem einen einer eines er erklär erkläre es
etwas euch für funktioniert geht genau gibt hab habe haben hallo hat hier ich ihm ihn ihr im in ins ist ja kann kannst
kein keine keinen können könnte könntest lässt mach mache machen macht mal man mein meine meinem meinen meiner mich
mir mit möchte muss nach nicht noch nun nur ob oder ohne sag schon sein sich sie sind so soll sollte sollen tun über
um und uns vom von vor war warum was weil welche welchem welcher welches wenn wer werden wie wieder will wird wo woran
wozu würde würd zu zum zur überhaupt eigentlich halt eben irgendwie irgendwo dann damit dafür davon davor daran darf
hey okay ok um uh well really actually kind sort bit lot maybe guess wanna gonna gotta supposed im id ill youre theres
stuff something anything somehow ähm äh hm jetzt gern gerne hätte hätt wäre wär vielleicht glaub glaube meinte ding
dings sache sachen bloß nämlich übrigens irgendwas irgendein irgendeine gerade grad ne nen nix habs gibts gehts
""".split())
_WORD = re.compile(r"[^\W_]+")


def _fold(word: str) -> str:
    """One spelling for ß/ss, umlauts written out or left away, and accents."""
    word = word.casefold().replace("ß", "ss").replace("ae", "a").replace("oe", "o").replace("ue", "u")
    return "".join(char for char in unicodedata.normalize("NFD", word) if not unicodedata.combining(char))


_FOLDED_STOP = frozenset(_fold(word) for word in _STOP)
_ENDINGS = ("ungen", "ung", "ieren", "ierung", "iert", "ings", "ing", "ern", "ers", "end", "est", "en", "er", "es",
            "em", "ed", "et", "te", "st", "e", "n", "s", "t")


def _stem(word: str) -> str:
    """Light on purpose: "chats"/"chat", "löschen"/"löscht", "pinned"/"pin"."""
    if word.startswith("ge") and len(word) > 7 and word.endswith(("t", "en")):
        word = word[2:]
    for ending in _ENDINGS:
        if word.endswith(ending) and len(word) - len(ending) >= 4:
            word = word[:-len(ending)]
            break
    return word[:-1] if len(word) > 4 and word[-1] == word[-2] else word


def _tokens(text: str) -> list[str]:
    words = _WORD.findall(text.casefold().replace("’", "").replace("'", "").replace("‑", "-"))
    return [_stem(folded) for folded in map(_fold, words) if folded not in _FOLDED_STOP]


def says_something(text: str) -> bool:
    """Whether a text of the app can tell a section: "Close" stands everywhere."""
    return not text.startswith(("(prefers-", "(hover", "<svg")) and len(set(_tokens(_MARKUP.sub(" ", _program(text))))) >= 2


def _program(text: str, told: frozenset[str] = frozenset()) -> str:
    """The page puts the name of a provider's own program there (connect.js ``PROVIDERS``)."""
    return text.replace("{program}", "Claude Code, Antigravity CLI" if "gemini_plan" in told else "Claude Code")


def _grams(word: str) -> frozenset[str]:
    padded = f"^{word}$"
    return frozenset(padded[at:at + 3] for at in range(len(padded) - 2))


# How much a word counts by where it stands: what a section is about before
# what it mentions.
_TITLE, _WORDS, _SHOWN, _BODY = 5.0, 4.0, 0.4, 1.0
_SATURATION = 3.0
# A word of the question nobody wrote counts through its closest ones.
_CLOSE = 0.62
_PART = 0.55
# A text of the app that stands in the question almost whole.
_QUOTED = 0.75
_TELLING = 8.0
_QUOTE_COUNTS = 0.6
_ASKED = 1.5
# A section with many words fits many questions a little.
_LENGTH = 0.8
# A topic goes from the main thing to its special cases and troubles. Where a
# few words fit several of its sections, the earlier one is the likelier.
_LATER = 0.03
# The share of a question a section must answer. A long everyday sentence is
# mostly other words, so what it must answer stops growing at some point.
_ENOUGH = 0.36
_SURE = 0.5
_LONG = 13.5
_NEAR_BEST = 0.5


class _Index:
    """What the search goes by. ``told``: those of ``UNTOLD`` the reader has.
    For everyone else the index is the one without them, or a question would
    find other sections because of something nobody has told them of."""
    def __init__(self, told: frozenset[str] = frozenset()) -> None:
        part = lambda text: _UNTOLD_PART.sub(lambda found: (found[2] if found[1] in told else found[3]) or "", text)
        hidden = {text for name in UNTOLD - told for text in coverage().get("untold", {}).get(name, ())}
        german = i18n.catalog("de")
        asked = json.loads(ASKED.read_text(encoding="utf-8"))
        self.weights: dict[str, Counter] = {}
        texts: list[tuple[str, frozenset[str]]] = []
        for section in sections().values():
            weights = Counter()
            for word in set(_tokens(part(section.words))):
                weights[word] = _WORDS
            for word in set(_tokens(section.title)):
                weights[word] += _TITLE
            body = Counter(_tokens(_NAME.sub(r"\1", re.sub(r"\{[{%].*?[%}]\}", " ", part(section.body)))))
            for found in _NAME.findall(part(section.body)):
                body.update(_tokens(shown(found, "de")))
            for word, count in body.items():
                weights[word] += _BODY * min(count, 3)
            seen = Counter()
            for text in coverage()["texts"].get(section.id, ()):
                if text in hidden:
                    continue
                for version in {text, german.exact.get(text) or _patterns().get(text) or other_names().get(text, text)}:
                    words = frozenset(_tokens(_MARKUP.sub(" ", _program(version, told))))
                    seen.update(words)
                    if len(words) >= 2:
                        texts.append((section.id, words))
            for word, count in seen.items():
                weights[word] += _SHOWN * min(count, 3)
            said = Counter(word for question in asked.get(section.id, ()) for word in set(_tokens(question)))
            for word, count in said.items():
                weights[word] += _ASKED * min(count, 4)
            self.weights[section.id] = weights
        usual = sum(sum(weights.values()) for weights in self.weights.values()) / len(self.weights)
        self.saturation = {name: _SATURATION * (sum(weights.values()) / usual) ** _LENGTH
                           for name, weights in self.weights.items()}
        self.place = {section.id: at for topic in topics() for at, section in enumerate(topic.sections)}
        self.sections_with = Counter(word for weights in self.weights.values() for word in weights)
        self.grams = {word: _grams(word) for word in self.sections_with}
        self.close = lru_cache(maxsize=4096)(self._close)
        # The texts of the app: what each weighs, and which hold a word.
        self.texts = [(section, sum(map(self.rarity, words))) for section, words in texts]
        self.texts_with: dict[str, list[int]] = {}
        for at, (_, words) in enumerate(texts):
            for word in words:
                self.texts_with.setdefault(word, []).append(at)

    def quoted(self, asked: list[str]) -> dict[str, float]:
        """Sections whose texts stand in the question almost whole -> how whole."""
        there: Counter = Counter()
        for word in asked:
            rare = self.rarity(word)
            for at in self.texts_with.get(word, ()):
                there[at] += rare
        found: dict[str, float] = {}
        for at, weight in there.items():
            section, whole = self.texts[at]
            if weight >= _QUOTED * whole and weight >= _TELLING:
                found[section] = max(found.get(section, 0), weight / whole + min(weight, 40) / 100)
        return found

    def rarity(self, word: str) -> float:
        total, among = len(self.weights), self.sections_with.get(word, 0)
        return math.log(1 + (total - among + 0.5) / (among + 0.5))

    def _close(self, word: str) -> tuple[tuple[str, float], ...]:
        """The words a word of the question stands for, with how sure that is."""
        found = {word: 1.0} if word in self.sections_with else {}
        if len(word) >= 4:
            grams = self.grams.get(word) or _grams(word)
            for other, theirs in self.grams.items():
                if other == word or len(other) < 4:
                    continue
                if word in other or other in word:
                    # Parts of a compound: "Modellwechsel", "push notification".
                    share = min(len(word), len(other)) / max(len(word), len(other))
                    near = _PART + 0.35 * share
                elif word in self.sections_with:
                    continue
                else:
                    near = 2 * len(grams & theirs) / (len(grams) + len(theirs))
                    if near < _CLOSE and _one_slip(word, other):
                        near = _CLOSE + 0.1
                    if near < _CLOSE:
                        continue
                found[other] = max(found.get(other, 0), near * (0.55 if word in self.sections_with else 0.85))
        return tuple(sorted(found.items(), key=lambda one: -one[1])[:12])


def _one_slip(one: str, other: str) -> bool:
    """Whether a single letter is wrong, missing, too many or swapped."""
    if abs(len(one) - len(other)) > 1 or len(one) < 5 and sorted(one) != sorted(other):
        return False
    at = next((at for at, (a, b) in enumerate(zip(one, other)) if a != b), min(len(one), len(other)))
    return (one[at + 1:] == other[at + 1:] or one[at + 1:] == other[at:] or one[at:] == other[at + 1:]
            or (one[at:at + 2] == other[at:at + 2][::-1] and one[at + 2:] == other[at + 2:]))


@lru_cache(maxsize=1)
def _patterns() -> dict[str, str]:
    """The German of texts with placeholders, which the catalog keeps compiled."""
    found = {}
    for path in (i18n.DICTIONARY_ROOT / "de").glob("*.json"):
        found.update({key: value for key, value in json.loads(path.read_text(encoding="utf-8")).items()
                      if "{" in key and isinstance(value, str)})
    return found


_indexes: dict[frozenset[str], _Index] = {}
_index_lock = threading.Lock()


def index(told: frozenset[str] = frozenset()) -> _Index:
    with _index_lock:
        if told not in _indexes:
            _indexes[told] = _Index(told)
        return _indexes[told]


def scores(question: str, chat: str = CONSENS, told: frozenset[str] = frozenset()) -> list[tuple[str, float]]:
    """Every section that says something of the question, best first. The score
    is the share of the question it answers, weighted by how rare its words are."""
    known = index(told)
    asked = list(dict.fromkeys(_tokens(question[:QUESTION_CHARS])))
    if not asked:
        return []
    total = sum(max(known.rarity(word), 0.4) if word in known.sections_with else 3.0 for word in asked)
    total = min(total, _LONG)
    found: Counter = Counter()
    for word in asked:
        best: dict[str, float] = {}
        for other, near in known.close(word):
            rare = known.rarity(other)
            for section, weights in known.weights.items():
                if other in weights:
                    heavy = weights[other] / (weights[other] + known.saturation[section])
                    best[section] = max(best.get(section, 0), rare * near * heavy * 1.6)
        for section, value in best.items():
            found[section] += value
    for section, whole in known.quoted(asked).items():
        found[section] += total * whole * _QUOTE_COUNTS
    ranked = []
    for section, value in found.items():
        about_plans = sections()[section].topic in PLAN_TOPICS
        ranked.append((section, value / total * ((1.2 if chat == PLAN else 0.9) if about_plans else 1.0)
                       * (1 - _LATER * min(known.place[section], 4))))
    return sorted(ranked, key=lambda one: (-one[1], one[0]))


# Topics about chats on the own computer: a question asked in such a chat is
# more likely about them, one asked elsewhere less.
PLAN_TOPICS = frozenset({"own-plans", "own-plans-work", "own-plans-trouble"})


def _overview(reader: Reader) -> list[dict]:
    from app.services import handbook_figures  # noqa: F401 - a broken figure must fail here, not in one section
    return [{"topic": topic.title, "about": topic.about} for topic in topics()]


def _named(question: str):
    """A topic or section named by its title or id, as the overview and
    ``further`` give them."""
    plain = lambda text: " ".join(text.casefold().split()).strip(" .?!\"“”")
    wanted = plain(question)
    return next((one for one in (*topics(), *sections().values()) if wanted in (one.id, plain(one.title))), None)


def search(question: str, reader: Reader) -> dict:
    """What the handbook says to ``question``: the sections that fit in full,
    titles of others that come close, or an honest nothing with the topics."""
    question = " ".join(str(question or "").split())
    if not question:
        return {"topics": _overview(reader), "how": "Ask in any words, or name a topic."}
    named = _named(question)
    if isinstance(named, Topic):
        return {"topic": named.title, "about": named.about, "sections": [one.title for one in named.sections],
                "how": "Name a section for its text."}
    ranked = scores(question, reader.chat, frozenset(name for name in UNTOLD if reader.has.get(name)))
    if named:
        ranked = [(named.id, 9.0), *(one for one in ranked if one[0] != named.id)]
    best = ranked[0][1] if ranked else 0
    if best < _ENOUGH:
        return {"found": "nothing", "note": "The handbook has nothing that fits these words. One of these titles may "
                "be it, by its name; otherwise it is not described here.",
                "sections_by_topic": {topic.title: [one.title for one in topic.sections] for topic in topics()}}
    fits = [name for name, score in ranked if score >= max(_ENOUGH, best * _NEAR_BEST)][:1 if named else MOST_SECTIONS]
    loose = best < _SURE
    further = [sections()[name].title for name, _ in ranked
               if name not in fits][:MOST_FURTHER_LOOSE if loose else MOST_FURTHER]
    return {**({"note": "Only a loose match: it may be another section, or not described at all."} if loose else {}),
            "sections": [_given(sections()[name], reader) for name in fits],
            **({"further_sections": further} if further else {})}


# --- what an account has ---------------------------------------------------

def reader_for(uid: str, *, db, tier: str | None = None, chat: str = CONSENS) -> Reader:
    """The reader behind an account. Whatever cannot be read right now is left
    out instead of being called missing."""
    from app.services import account_language, agent_quota
    has = {}
    for name, check in _checks(uid, db).items():
        try:
            has[name] = bool(check())
        except Exception as exc:  # noqa: BLE001 - the text answers without it
            logging.warning("handbook feature unknown name=%s category=%s", name, type(exc).__name__)
    if tier is None:
        try:
            tier = agent_quota.account_tier(uid)
        except Exception as exc:  # noqa: BLE001
            logging.warning("handbook tier unknown category=%s", type(exc).__name__)
    return Reader(account_language.of(uid, db=db), tier or "free", has, chat, _allowance(uid, db, tier))


def _allowance(uid: str, db, tier: str | None) -> dict[str, str]:
    from app.services import agent_budget_config, agent_quota, handbook_figures
    try:
        limits = agent_budget_config.get_config(db)["tier_limits"]
        left, limit = agent_quota.shown_allowance(db, uid, tier=tier)
        return {**handbook_figures.multiples(limits), "left": share_left(left, limit)}
    except Exception as exc:  # noqa: BLE001
        logging.warning("handbook allowance unknown category=%s", type(exc).__name__)
        return {}


def share_left(left, limit) -> str:
    """As the ring in the sidebar says it (token-budget.js percentLabel):
    people see shares of their allowance, never amounts of money."""
    share = max(0, min(100, int(left / limit * 100))) if limit else 0
    return "<1%" if share == 0 and left > 0 else f"{share}%"


def _checks(uid: str, db) -> dict:
    from app.api.routers import agent_workspace as workspace
    from app.services import (agent_files, agent_github, chat_inbox, connect_access, connect_cloud,
                              dictation, google_connections, image_generation, mcp_connections, prompt_config, push,
                              telegram_watch)
    plans = lru_cache(maxsize=1)(lambda: connect_access.open_providers(uid))
    google = lru_cache(maxsize=1)(lambda: google_connections.user_allowed(uid))
    space = lru_cache(maxsize=1)(lambda: workspace.allowed(uid))
    return {
        "own_plans": plans,
        "claude_plan": lambda: "claude" in plans(),
        "chatgpt_plan": lambda: "chatgpt" in plans(),
        "gemini_plan": lambda: "gemini" in plans(),
        "cloud_computer": lambda: bool(plans()) and connect_cloud.available(uid),
        "workspace": space,
        "google": lambda: google_connections.available() and google(),
        "google_drive": lambda: google_connections.drive_picker() is not None and google(),
        "google_writes": lambda: google_connections.writes_enabled(),
        "github": lambda: space() and agent_github.configured(),
        "mcp": mcp_connections.configured,
        "pictures": image_generation.enabled,
        "dictation": lambda: dictation.configured_key() is not None,
        "helpers": lambda: prompt_config.get_config()["delegation"]["enabled"],
        "push": push.enabled,
        "telegram": telegram_watch.is_configured,
        "inbox": lambda: chat_inbox.open_to(uid),
        "files": agent_files.storage_configured,
    }
