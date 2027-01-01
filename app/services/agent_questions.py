"""leave_questions: questions an answer leaves to the user.

They stand under the answer to be tapped, and until they are settled the chat
needs the user. Nothing waits for them, unlike ask_user (agent_ask.py), which
pauses the run on a card.

They belong to the chat, not to the answer: the chat's sidebar entry holds
them (``agent_questions``) and is the only place that knows what is open.
The list reads it, every page hears of it (account_changes.py), and they stay
until the user answers, writes or closes them, or the agent takes them back.
What the user taps is a message like any other. It allows nothing.

A chat on the user's computer does the same there (connect/questions.mjs; the
same limits and the same text, tests/test_agent_questions.py).
"""
from __future__ import annotations

import json
import logging
import re
import secrets
from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field

from app.core.observability import safe_exception
from app.services import account_language, persistence_guard
from app.services.agent_tools import ReadOnlyTool

TOOL = "leave_questions"
FIELD = persistence_guard.QUESTIONS_FIELD
# Whether FIELD has an open one, for a query (routers/bookmarks.py _inbox_rows).
OPEN_FIELD = "agent_questions_open"
# Whose message settled some last, so that the same one can come once more:
# {"request", "ids", "questions", "failed"}.
SETTLED_FIELD = "agent_questions_settled"
# The turn whose questions are in FIELD: its answer is saved more than once.
TURN_FIELD = "agent_questions_turn"
MOST_OPEN = 3
MIN_OPTIONS, MAX_OPTIONS = 2, 4
QUESTION_CHARS, OPTION_CHARS = 240, 80
ID = re.compile(r"[0-9a-f]{8}")
RECOMMENDED = {"de": "empfohlen"}

PROMPT = ("If a decision only the user can make is open at the end of your answer and nothing has to wait for it, leave "
          f"it with {TOOL}: they tap an answer under yours, now or later, and the chat stays marked until then. A "
          "question that stands only in your text marks nothing and is easily missed. An offer to do more is no such "
          "question.")


class QuestionsChanged(Exception):
    """What a message answers is not open any more: another page answered it,
    or the agent took it back."""


def open_in(entry):
    """What the user has before them. One whose answer is on its way
    (``note``) is settled as far as they can see."""
    questions = (entry or {}).get(FIELD)
    return [one for one in questions if isinstance(one, dict) and not one.get("closed") and not one.get("note")] \
        if isinstance(questions, list) else []


def _stored(questions):
    return {FIELD: questions, OPEN_FIELD: bool(open_in({FIELD: questions}))}


def meta(entry):
    """For the chat's row in the list: only what there is to ask."""
    asked = [{"id": one["id"], "question": one["question"], "options": list(one["options"]),
              **({"recommended": True} if one.get("recommended") else {})} for one in open_in(entry)]
    return {"questions": asked} if asked else {}


def as_text(questions, language=""):
    """The questions as text, so that they are in every copy of the answer:
    for a page that cannot show them, the next message's history, a shared chat."""
    mark = RECOMMENDED.get(language, "recommended")
    return "\n\n".join(
        "**" + one["question"].replace("*", "\\*") + "**\n\n" + "\n".join(
            f"- {option}{f' ({mark})' if one.get('recommended') and not index else ''}"
            for index, option in enumerate(one["options"]))
        for one in questions)


def _line(value):
    return " ".join(str(value).split())


def read(given):
    """The questions as they come from a model. Raises with the reason why not."""
    questions = []
    for one in given:
        question, options = _line(one["question"]), [_line(option) for option in one["options"]]
        if not question or len(question) > QUESTION_CHARS:
            raise ValueError(f"Each question needs 1 to {QUESTION_CHARS} characters.")
        if not MIN_OPTIONS <= len(options) <= MAX_OPTIONS or not all(0 < len(option) <= OPTION_CHARS for option in options):
            raise ValueError(f"Each question needs {MIN_OPTIONS} to {MAX_OPTIONS} options of at most {OPTION_CHARS} "
                             "characters. A field for an answer in the user's own words is always there.")
        if len({option.casefold() for option in options}) < len(options):
            raise ValueError("The options of a question have to differ.")
        recommended = _line(one.get("recommended") or "")
        if recommended and recommended not in options:
            raise ValueError("recommended has to be one of the options, word for word.")
        if any(other["question"] == question for other in questions):
            raise ValueError("Ask each question once.")
        # The recommended one comes first wherever they are shown.
        questions.append({"question": question, **({"options": [recommended, *(o for o in options if o != recommended)],
                                                    "recommended": True} if recommended else {"options": options})})
    return questions


def _named(questions):
    return ", ".join(f"{one['id']} {json.dumps(one['question'], ensure_ascii=False)}" for one in questions)


def leave(before, left, questions, withdraw):
    """What a call changes, ``{"add", "withdraw"}``. ``before``: what was open
    as the message began; ``left``: what the same answer left before. The same
    question again stands in the place of the old one."""
    asked = read(questions)
    if not asked and not withdraw:
        raise ValueError("Give questions, withdraw or both.")
    before = [one for one in before if one["id"] not in left["withdraw"]]
    known = [*before, *left["add"]]
    strange = next((name for name in withdraw if name not in {one["id"] for one in known}), None)
    if strange:
        raise ValueError(f"No question with the id {strange} is open. Open now: {_named(known) or 'none'}.")
    texts = {one["question"] for one in asked}

    def replaced(one):
        return one["id"] in withdraw or one["question"] in texts
    stay, mine = [one for one in before if not replaced(one)], [one for one in left["add"] if not replaced(one)]
    count = len(stay) + len(mine) + len(asked)
    if count > MOST_OPEN:
        raise ValueError(f"At most {MOST_OPEN} questions can be open at once, this would make {count}. Open now: "
                         f"{_named([*stay, *mine])}. Leave only what really is the user's to decide, and withdraw "
                         "what no longer matters.")
    return {"add": [*mine, *({"id": secrets.token_hex(4), **one} for one in asked)],
            "withdraw": [*left["withdraw"], *(one["id"] for one in before if replaced(one))]}


def after_turn(current, turn):
    """The fields of the chat's entry once ``turn`` has ended, {} where
    nothing changes. Saved again the same turn changes nothing: what it asked
    may be answered by now."""
    questions = current.get(FIELD) if isinstance(current.get(FIELD), list) else []
    left = turn.get("open_questions") if isinstance(turn.get("open_questions"), dict) else {}
    patch = {}
    if left and current.get(TURN_FIELD) != turn["id"]:
        texts = {one["question"] for one in open_in(current) if one["id"] not in left.get("withdrawn", [])}
        questions = [*(one for one in questions if one["id"] not in left.get("withdrawn", [])),
                     *(one for one in left.get("asked", []) if one["question"] not in texts)][-2 * MOST_OPEN:]
        patch[TURN_FIELD] = turn["id"]
        if left.get("asked") and current.get(persistence_guard.SNOOZE_FIELD):
            patch[persistence_guard.SNOOZE_FIELD] = None
    # What nobody read of the user's words answered nothing.
    questions = [{key: value for key, value in one.items() if key != "note"} for one in questions]
    settled = current.get(SETTLED_FIELD)
    if (turn.get("status") == "failed" and isinstance(settled, dict) and not settled.get("failed")
            and settled.get("request") == turn.get("client_request_id")):
        patch[SETTLED_FIELD] = {**settled, "failed": True}
    if questions != (current.get(FIELD) or []):
        patch.update(_stored(questions))
    return patch


def spoken(entry, *, silent=False, answers=None):
    """What a message does to them as its answer begins. The user's own words
    settle all of them, for they saw the questions and wrote instead;
    ``answers`` names those they tapped, and the others stay. Nobody spoke
    (``silent``): they all stay. Returns ``(stay, settled, told)``; ``told``
    is what the agent hears of it."""
    every = (entry or {}).get(FIELD) if isinstance((entry or {}).get(FIELD), list) else []
    now = open_in(entry)
    closed = [one for one in every if one.get("closed")]
    settled = [] if silent else [one for one in now if answers is None or one["id"] in answers]
    stay = [one for one in every if one not in closed and one not in settled]
    return stay, settled, {"closed": closed, "instead": [] if answers is not None else settled,
                           "open": open_in({FIELD: stay}), "silent": silent}


def note(told):
    """For the message's app context, "" without anything to say."""
    def quoted(questions):
        return ", ".join(json.dumps(one["question"], ensure_ascii=False) for one in questions)
    words = []
    if told["instead"]:
        words.append(f"You had left open: {quoted(told['instead'])}. The user wrote this message instead of tapping an "
                     "answer, so these count as answered and are no longer shown. If one is still undecided and still "
                     f"matters, leave it again with {TOOL}.")
    if told["closed"]:
        words.append(f"The user closed without an answer: {quoted(told['closed'])}. Do not ask this again unless "
                     "something new makes it necessary.")
    if told["open"]:
        words.append(f"Still open to the user from before: {_named(told['open'])}. They stay where the user sees them, "
                     f"so do not repeat them. Withdraw one with {TOOL} as soon as it is settled or no longer matters.")
    return " ".join(words)


def _answerable(entry, answers, request):
    now = {one["id"] for one in open_in(entry)}
    settled = entry.get(SETTLED_FIELD) if isinstance(entry.get(SETTLED_FIELD), dict) else {}
    # The same message once more, or a failed one that is sent again.
    again = set(settled.get("ids") or []) if settled.get("failed") or settled.get("request") == request else set()
    return all(name in now or name in again for name in answers)


def change(db, uid, bookmark_id, chat_id, work):
    """``work(entry)`` returns the fields to change, or None for nothing.
    ``chat_id``: the chat the entry has to belong to, None for any.
    Returns the entry as stored, None where nothing changed."""
    # Filled by the guard: only the transaction knows the entry as it stands.
    patch, had = {}, []

    def guard(current):
        patch.clear()
        had[:] = open_in(current)
        if current and chat_id in (None, current.get("chat_id")):
            patch.update(work(current) or {})
        return bool(patch)
    try:
        stored = persistence_guard.write_bookmark(
            uid=uid, db=db, patch=patch, current_guard=guard,
            doc_ref=db.collection("users").document(uid).collection("bookmarks").document(bookmark_id))
    except persistence_guard.PersistenceConflictError:
        return None
    if had and not open_in(stored):
        from app.services import push
        push.over(uid, bookmark_id)
    return stored


def begin(db, uid, bookmark_id, chat_id, request, answers=None):
    """The user's message settles what it answers, before its turn exists.
    Raises QuestionsChanged where another page was first."""
    changed = []

    def work(current):
        changed.clear()
        if answers is not None and not _answerable(current, answers, request):
            changed.append(True)
            return None
        stay, settled, _told = spoken(current, answers=answers)
        if stay == (current.get(FIELD) or []):
            return None
        # A map is merged field by field, so an earlier ``failed`` is taken back here.
        return {**_stored(stay), SETTLED_FIELD: {"request": request, "ids": [one["id"] for one in settled],
                                                 "questions": settled, "failed": False}}
    stored = change(db, uid, bookmark_id, chat_id, work)
    if changed:
        raise QuestionsChanged()
    return stored


def undo(db, uid, bookmark_id, chat_id, request):
    """The message never became a turn: what it settled is open again."""
    def work(current):
        settled = current.get(SETTLED_FIELD)
        if not isinstance(settled, dict) or settled.get("request") != request:
            return None
        return {**_stored([*(settled.get("questions") or []), *(current.get(FIELD) or [])]), SETTLED_FIELD: None}
    try:
        change(db, uid, bookmark_id, chat_id, work)
    except Exception as exc:  # noqa: BLE001 - the refusal the user hears of is the message's own
        logging.warning("Open questions not restored category=%s", safe_exception(exc))


def said(db, uid, bookmark_id, chat_id, note_id, answers=None):
    """Words into a running answer: what they settle is out of the user's
    sight, and gone once the agent has read them (``heard``). Raises
    QuestionsChanged."""
    changed = []

    def work(current):
        changed.clear()
        if any(one.get("note") == note_id for one in current.get(FIELD) or []):
            return None
        now = {one["id"] for one in open_in(current)}
        if answers is not None and not set(answers) <= now:
            changed.append(True)
            return None
        taken = now if answers is None else set(answers)
        return _stored([{**one, "note": note_id} if one["id"] in taken else one for one in current[FIELD]]) if taken else None
    change(db, uid, bookmark_id, chat_id, work)
    if changed:
        raise QuestionsChanged()


def heard(db, uid, bookmark_id, chat_id, note_id, *, taken_back=False):
    """The agent has read that message, or the user took it back before."""
    def work(current):
        questions = current.get(FIELD) or []
        if not any(one.get("note") == note_id for one in questions):
            return None
        if taken_back:
            return _stored([{key: value for key, value in one.items() if key != "note" or value != note_id} for one in questions])
        return _stored([one for one in questions if one.get("note") != note_id])
    try:
        change(db, uid, bookmark_id, chat_id, work)
    except Exception as exc:  # noqa: BLE001 - the run goes on, and its end settles or frees them
        logging.warning("Open questions not settled category=%s", safe_exception(exc))


def close(db, uid, bookmark_id, ids, closed):
    """The user closes questions or takes that back. They are only gone with
    their next message, which tells the agent. None where one is not there."""
    def work(current):
        questions = current.get(FIELD) or []
        if not set(ids) <= {one["id"] for one in questions if not one.get("note")}:
            return None
        return _stored([{**{key: value for key, value in one.items() if key != "closed"}, **({"closed": True} if closed else {})}
                        if one["id"] in ids else one for one in questions])
    return change(db, uid, bookmark_id, None, work)


class Question(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    question: str = Field(min_length=1, max_length=QUESTION_CHARS, description="One question in the user's language "
                          "that is clear on its own, as plain text, better under 80 characters.")
    options: list[Annotated[str, Field(min_length=1, max_length=OPTION_CHARS)]] = Field(
        min_length=MIN_OPTIONS, max_length=MAX_OPTIONS, description="Short answers, one to five words each. Do not add "
        "one for something else: the user always has a field for that.")
    recommended: str = Field(default="", max_length=OPTION_CHARS, description="The one option you recommend, word for "
                             "word as in options. Leave it empty without a clear recommendation, and write nothing "
                             "about it into the option itself.")


class LeaveQuestionsArgs(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    questions: list[Question] = Field(default_factory=list, max_length=MOST_OPEN, description="New ones, the most "
                                      f"important first. At most {MOST_OPEN} are open at once. One with the same "
                                      "wording as an open one replaces it.")
    withdraw: list[Annotated[str, Field(pattern=r"^[0-9a-f]{8}$")]] = Field(
        default_factory=list, max_length=2 * MOST_OPEN, description="Ids of open questions that are settled or no "
        "longer matter.")


class QuestionTools:
    """leave_questions of one message. What it leaves stands in the answer
    and the chat's entry only once the answer is complete (``ended``)."""

    def __init__(self, loop, entry=None):
        self.loop, self.before = loop, open_in(entry)
        self.left = {"add": [], "withdraw": []}

    def tools(self):
        return [ReadOnlyTool(
            TOOL, "Leaves the user questions that are open when your answer ends. They stand under it with your options "
            "to tap and a field for their own words, and the chat is marked as needing them until they are settled. "
            "Returns at once: nobody is waited for, and the answer comes as the user's next message. Call it right "
            "before you write your final answer, and do not repeat the questions there. For decisions only the user can "
            "make, whose answer changes what happens next and without which you could finish this answer all the same. "
            "Not for a polite offer (\"Shall I also ...?\"), not for what you can find out or decide sensibly "
            "yourself, and not for permission for a step. Where you cannot go on at all without the answer, use "
            "ask_user if you have it.",
            LeaveQuestionsArgs, self.leave, activity=self._activity)]

    def leave(self, args, *, cancellation):
        self.left = leave(self.before, self.left, [one.model_dump() for one in args.questions], list(args.withdraw))
        return {"status": "left" if self.left["add"] else "withdrawn",
                **({"questions": [{"id": one["id"], "question": one["question"]} for one in self.left["add"]]}
                   if self.left["add"] else {}),
                "note": "They stand under your answer when it ends. Now write your final answer without repeating them."}

    def ended(self):
        """``open_questions`` of the turn, or None."""
        if not self.left["add"] and not self.left["withdraw"]:
            return None
        asked = self.left["add"]
        language = account_language.of(self.loop.uid, db=self.loop.store.db) if asked else ""
        return {"ids": [one["id"] for one in asked], "text": as_text(asked, language),
                "asked": asked, "withdrawn": self.left["withdraw"]}

    def _activity(self, args, _result):
        return {"count": len(args.questions)}
