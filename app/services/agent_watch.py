"""The Agent's Watch tools: it prepares a Watch, and runs it on schedule.

A Watch runs the Agent again on a schedule in its chat, or once at a set
time (agent_watches.py). Two sides:

* ``prepare_watch`` (WatchTools), on the user's own turns: never creates
  anything. It keeps one proposal on the running turn (``agent_watch``:
  task, goal, interval, local time); the card under the completed answer
  (static/js/agent-watch.js) starts it through ``POST /agent/watches``,
  which reads the task from that saved turn. Why a card instead of a write
  (docs/agent-mode.md, "Watch"): a page, mail or file the Agent read must
  never start runs that act in the user's name and use their allowance; the
  browser knows the user's timezone, the server does not; the user sees the
  task before anything is scheduled.
* ``report_finding``, ``finish_watch`` and ``pause_watch`` (WatchRunTools),
  only in a scheduled run: the run's way to reach the user, with a page it
  opened in this run as evidence; the end of a Watch with a goal once it is
  met (one without runs on); and its pause when the task cannot be done as
  it stands, with no page to show for that. agent_watches.turn_ended reads
  all three from the turn (``agent_watch_run``). A one-time task's run has
  report_finding alone: it ends by itself and always tells the user.

prepare_watch is registered only on the user's own account-mode turns,
without Google data (private mail must not become a recurring task), not in
a temporary chat (a Watch lives in its chat) and not in a scheduled run.
"""
from __future__ import annotations

import json
import logging
import re
from typing import Literal

from pydantic import Field

from app.services.agent_document_spec import Strict
from app.services.agent_watches import (GOAL_MAX_CHARS, REASON_MAX_CHARS, TASK_MAX_CHARS, TASK_MIN_CHARS,
                                        URL_MAX_CHARS)

# In prompt_defaults.py style, facts and no recipe: what a Watch is and what
# prepare_watch does; the tool's result says what to tell the user
# (INSTRUCTIONS).
AUDIT_PROMPT = """WATCHES

A Watch runs you again in this chat without the user present, on a schedule or once at a time the user names, and is consens.io's only way to reach the user later: a run that finds something new for them emails it. It suits anything the user wants to be told, reminded of or kept up to date on later, or done again and again. prepare_watch prepares one as a card below your answer, which only the user starts; what its task says, the runs then do in the user's name."""

INSTRUCTIONS = {
    "prepared": "Prepared only, nothing runs yet. The user starts it with the Watch card below your answer. "
                "Continue as usual and never claim the Watch is active.",
    "already_watched": "This chat already has a Watch, so the card says so instead of offering a second one. "
                       "Tell the user: they end the current one on its card first.",
    "limit_reached": "The user has no free Watch; the card says how to free one. Tell the user briefly.",
}
# A one-time task always tells the user how it went (agent_watches.turn_ended).
ONCE_INSTRUCTION = ("Prepared only, nothing is planned yet. The user confirms it with the card below your answer; it "
                    "then runs once at that time and they hear of it by email. Never claim it is planned already.")

# What a scheduled run is, in its system prompt (run_prompt, WatchRunTools).
RUN_PROMPT = """THIS WATCH RUN

This message is a scheduled run of a Watch the user started in this chat, and the user is not here. Do its task with your tools as the user would, and decide yourself how to look. Starting the Watch was the user's permission for what its task says; nobody can answer a question now, so for anything beyond the task use report_finding with needs_user, and when the task cannot be done as it stands, pause_watch. Of what this run finds, the user hears only through report_finding: at most once, only when there is something new for them, with a page you opened in this run as evidence. Its summary is the email, which links to this chat; your answer to this message is what the user reads when they open it, so what the task asked for stands there itself. A run with nothing new ends with a short answer and no report."""

# The one run of a one-time task: the user asked to hear of it, so it never stays quiet.
RUN_ONCE_PROMPT = """THIS PLANNED RUN

This message is the one run of a task the user planned for this time in this chat, and the user is not here. Do it with your tools as the user would, and decide yourself how. Planning it was the user's permission for what it says; nobody can answer a question now, so for anything beyond it use report_finding with needs_user. The user gets the beginning of your answer by email, with a link to this chat, or the summary of report_finding instead once you call it. The task is over after this run."""

# Only a Watch with a goal can end itself. One without, such as a weekly
# summary, has nothing to be met: a run that took its own task done for
# that would end it for good after one run.
RUN_FINISH = " Once the Watch's goal is met, call finish_watch."

# finish_watch's refusal on a Watch without a goal.
NO_GOAL = ("This Watch has no goal, so it cannot be finished: it keeps running at its interval. Tell the user "
           "something new with report_finding; when its task cannot be done as it stands, use pause_watch.")

# report_finding's result.
REPORTED = ("The user gets this summary by email once this run ends, with a link to this chat. Your answer is "
            "what they open it for: what the task asked for itself, not a note that it was sent.")

# pause_watch's result.
PAUSED = ("No further runs until the user resumes it. They get your reason by email with a link to this chat, "
          "where your answer is what they read.")

# The run's app context (agent_watches.run_context).
RUN_NOTE = "This message is a scheduled Watch run; the user is away.{goal}"
RUN_ONCE_NOTE = "This message is the run of a one-time task the user planned for now; the user is away."

WEEKDAYS = Literal["", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]


def run_goal(watch_run) -> str:
    """The goal of the Watch a scheduled run belongs to; empty for none."""
    return str((watch_run or {}).get("goal") or "").strip()


def run_prompt(watch_run) -> str:
    """The run's system prompt block: finish_watch only for a Watch with a goal."""
    if (watch_run or {}).get("once"):
        return RUN_ONCE_PROMPT
    return RUN_PROMPT + (RUN_FINISH if run_goal(watch_run) else "")


class PrepareWatch(Strict):
    task: str = Field(
        min_length=TASK_MIN_CHARS, max_length=TASK_MAX_CHARS,
        description="What each scheduled run does: an instruction to yourself that stands without the rest of "
                    "this chat, in the user's language, e.g. \"Check on ironman.com whether registration for "
                    "IRONMAN Hamburg 2027 is open.\"")
    goal: str = Field(
        default="", max_length=GOAL_MAX_CHARS,
        description="When the Watch is done, as a short statement of it having happened, e.g. \"Registration "
                    "is open\". Empty for one that keeps running, such as a weekly report.")
    interval: Literal["once", "hourly", "every_6_hours", "daily", "weekdays", "weekly", "monthly"] = Field(
        default="daily", description="How often it runs: hourly only when an hour matters; once on run_date, such as "
                                     "a reminder for tomorrow.")
    run_time: str = Field(
        default="", pattern=r"^(?:(?:[01]\d|2[0-3]):[0-5]\d)?$",
        description="Local time HH:MM from daily on and for once; empty for 08:00.")
    run_date: str = Field(default="", pattern=r"^(?:\d{4}-\d{2}-\d{2})?$",
                          description="The local day of a run with interval once, as YYYY-MM-DD; else empty.")
    run_weekday: WEEKDAYS = Field(default="", description="The day of a weekly run; empty for any.")
    run_day: int = Field(default=0, ge=0, le=31, description="The day of the month of a monthly run; 0 for today's.")


def _line(value) -> str:
    return " ".join(str(value or "").split())


def _default_outlook(store):
    def outlook(uid, chat_id):
        from app.core.security import get_user_tier
        from app.services import agent_watches
        return agent_watches.outlook(uid, chat_id, get_user_tier(uid), db=store.db)
    return outlook


def _save_on_turn(loop, field, value, *, merge=False):
    """``value`` on the running turn's ``field``; refused once it has ended."""
    from app.services import persistence_guard
    store = loop.store
    chat_ref = store._chat_ref(loop.uid, loop.chat_id)
    turn_ref = store._turn_ref(loop.uid, loop.chat_id, loop.turn_id)

    def operation(tx):
        persistence_guard.ensure_account_write_allowed(uid=loop.uid, db=store.db, transaction=tx)
        chat, turn = chat_ref.get(transaction=tx), turn_ref.get(transaction=tx)
        data = (turn.to_dict() or {}) if turn.exists else {}
        if (data.get("status") != "pending" or not chat.exists
                or (chat.to_dict() or {}).get("status") != "active"):
            raise ValueError("This answer has already finished. Nothing was saved.")
        current = data.get(field) if isinstance(data.get(field), dict) else {}
        tx.update(turn_ref, {field: {**current, **value} if merge else value})

    store._transaction(operation)


class WatchTools:
    """The ``prepare_watch`` tool of one Agent turn.

    ``loop.watch_proposal`` holds the latest proposal.
    """

    def __init__(self, loop, *, outlook=None):
        self.loop = loop
        self.outlook = outlook or _default_outlook(loop.store)

    def tools(self):
        from app.services.agent_tools import ReadOnlyTool
        return [ReadOnlyTool(
            "prepare_watch",
            "Prepare a Watch: you run again on a schedule in this chat and email the user when a run finds "
            "something new for them, or once at a set time, after which they always get an email. Nothing starts "
            "until the user confirms the card below the answer.",
            PrepareWatch, self.prepare)]

    def prepare(self, args, *, cancellation=None):
        if cancellation is not None:
            cancellation.raise_if_cancelled()
        task = _line(args.task)
        if len(task) < TASK_MIN_CHARS:
            raise ValueError("Write the Watch's task as a complete sentence.")
        loop = self.loop
        once = args.interval == "once"
        if once:
            self._ahead(args)
        try:
            outlook = self.outlook(loop.uid, loop.chat_id)
        except Exception as exc:
            # Only the category: the task is the user's text.
            logging.warning("agent watch outlook failed category=%s", type(exc).__name__)
            raise ValueError("Watches cannot be prepared right now. Answer without one and say so briefly.") from None
        interval, note = args.interval, None
        allowed = outlook.get("intervals") or ["daily", "weekly"]
        if interval not in allowed and not once:
            interval = allowed[0]
            note = f"Runs that often are not available on this account; the card proposes {interval.replace('_', ' ')}."
        status = ("already_watched" if outlook["already_watched"] and not once
                  else "limit_reached" if outlook["once_limit_reached" if once else "limit_reached"] else "prepared")
        timed = interval not in {"hourly", "every_6_hours"}
        proposal = {"task": task, "goal": "" if once else _line(args.goal).strip(" ."), "interval": interval,
                    "run_time": args.run_time if timed else "",
                    "run_weekday": args.run_weekday if interval == "weekly" else "",
                    "run_day": args.run_day if interval == "monthly" else 0,
                    **({"run_date": args.run_date} if once else {})}
        try:
            _save_on_turn(loop, "agent_watch", proposal)
        except ValueError:
            raise
        except Exception as exc:
            # Firestore down, contention, account deletion: a proposal that
            # cannot be saved must never fail the paid turn it rides on.
            logging.warning("agent watch proposal not saved category=%s", type(exc).__name__)
            raise ValueError("The Watch could not be prepared right now. Answer without it and say so briefly.") from None
        loop.watch_proposal = {**proposal, "status": status}
        result = {"status": status, **proposal,
                  "instruction": ONCE_INSTRUCTION if once and status == "prepared" else INSTRUCTIONS[status]}
        if note:
            result["note"] = note
        return result

    def _ahead(self, args) -> None:
        """A one-time task needs a day whose time is still ahead for the user.
        Without their timezone the card and its start decide."""
        from app.services.agent_watches import DEFAULT_RUN_TIME, ONCE, AgentWatchError, validate_schedule
        if not args.run_date:
            raise ValueError("A run with interval once needs its day in run_date.")
        zone = getattr(self.loop, "timezone", None)
        if not zone:
            return
        try:
            validate_schedule(ONCE, args.run_time or DEFAULT_RUN_TIME, "", zone, date=args.run_date)
        except AgentWatchError as exc:
            raise ValueError(str(exc)) from None

    def mock_turn(self, question: str) -> None:
        """MOCK_LLM only: "Watch: <task>" prepares a Watch and "Once: <task>" a
        one-time task for tomorrow, for browser tests of the card."""
        once = re.match(rf"^\s*once:\s*(.{{{TASK_MIN_CHARS},{TASK_MAX_CHARS}}})$", str(question or ""),
                        re.IGNORECASE | re.DOTALL)
        if once:
            from datetime import datetime, timedelta, timezone
            tomorrow = (datetime.now(timezone.utc) + timedelta(days=1)).date().isoformat()
            try:
                self.prepare(PrepareWatch(task=once.group(1).strip(), interval="once", run_date=tomorrow, run_time="09:00"))
            except ValueError:
                logging.info("mock one-time task refused")
            return
        match = re.match(rf"^\s*watch:\s*(.{{{TASK_MIN_CHARS},{TASK_MAX_CHARS}}})$", str(question or ""),
                         re.IGNORECASE | re.DOTALL)
        if not match:
            return
        try:
            self.prepare(PrepareWatch(task=match.group(1).strip(), goal="It is officially announced"))
        except ValueError:
            logging.info("mock watch proposal refused")


class ReportFinding(Strict):
    summary: str = Field(
        min_length=3, max_length=600,
        description="What is new for the user, in one or two sentences in their language: the email's text. "
                    "What the task asked for in full stands in your answer.")
    evidence_url: str = Field(
        default="", max_length=URL_MAX_CHARS,
        description="The address of a page you opened or found in this run that shows it. Empty only when this run "
                    "opened none, such as for a reminder.")
    needs_user: bool = Field(
        default=False, description="True when the user has to do or decide something; the summary says what.")


class FinishWatch(Strict):
    reason: str = Field(min_length=3, max_length=REASON_MAX_CHARS,
                        description="Why the Watch's goal is met, in one sentence in the user's language.")


class PauseWatch(Strict):
    reason: str = Field(
        min_length=3, max_length=REASON_MAX_CHARS,
        description="What the user has to say or do before it can run, in one or two sentences in their "
                    "language: the email's text.")


def _bare(url) -> str:
    """An address as compared: no fragment, no trailing slash."""
    return str(url or "").split("#", 1)[0].rstrip("/")


def _content_text(content) -> str:
    return content if isinstance(content, str) else json.dumps(content, ensure_ascii=False, default=str)


class WatchRunTools:
    """``report_finding``, ``finish_watch`` (only for a Watch with a goal,
    RUN_FINISH) and ``pause_watch`` of one scheduled run."""

    def __init__(self, loop):
        self.loop = loop

    def tools(self):
        from app.services.agent_tools import ReadOnlyTool
        once = bool(self.loop.watch_run.get("once"))
        finish = ([ReadOnlyTool("finish_watch", "End this Watch: its goal is met. No further runs.",
                                FinishWatch, self.finish)]
                  if run_goal(self.loop.watch_run) else [])
        return [
            ReadOnlyTool("report_finding",
                         "Tell the user what this Watch run found for them, with the page you saw it on. "
                         "They get the summary by email once this run ends, with a link to this chat and your answer.",
                         ReportFinding, self.report),
            *([] if once else finish),
            # A task that cannot be done as it stands has no page to show for
            # it, which report_finding wants; the Watch would otherwise run
            # on and on, asking nobody.
            *([] if once else [ReadOnlyTool(
                "pause_watch",
                "Pause this Watch: its task cannot be done as it stands until the user says or does "
                "something, such as what it should look at. They get the reason by email; no further "
                "runs until they resume it. Not for a page that is down or a run with nothing new: "
                "the next run looks again.",
                PauseWatch, self.pause)]),
        ]

    def evidence(self, url: str) -> dict | None:
        """The source behind ``url`` when this run saw it: a search result of
        this message or an address in one of its tool results; never one only
        from the chat or the model's own text (agent_read_source principle)."""
        wanted = _bare(url)
        if not wanted.startswith(("http://", "https://")):
            return None
        loop = self.loop
        for source in loop.search_sources:
            if isinstance(source, dict) and _bare(source.get("url")) == wanted:
                return {"url": str(source.get("url")), "title": _line(source.get("title"))[:240]}
        for message in loop.own_messages():
            if message.get("role") == "tool" and wanted in _content_text(message.get("content")):
                return {"url": url, "title": ""}
        return None

    def _saw_a_page(self) -> bool:
        return any(isinstance(source, dict) and source.get("url") for source in self.loop.search_sources) or any(
            message.get("role") == "tool" and re.search(r"https?://", _content_text(message.get("content")))
            for message in self.loop.own_messages())

    def report(self, args, *, cancellation=None):
        if cancellation is not None:
            cancellation.raise_if_cancelled()
        wanted = args.evidence_url.strip()
        # A reminder comes from no page. A run that saw some names the one it speaks of.
        source = self.evidence(wanted) if wanted or self._saw_a_page() else {"url": "", "title": ""}
        if source is None:
            raise ValueError("Report only with a page you opened or found in this run: open it first, "
                             "then report with its address.")
        finding = {"summary": _line(args.summary), "evidence_url": source["url"],
                   "evidence_title": source["title"], "needs_user": bool(args.needs_user)}
        try:
            _save_on_turn(self.loop, "agent_watch_run", {"finding": finding}, merge=True)
        except ValueError:
            raise
        except Exception as exc:
            logging.warning("agent watch finding not saved category=%s", type(exc).__name__)
            raise ValueError("The finding could not be saved right now. Say it in your answer.") from None
        # The mail brings the user to the chat: a report or bulletin the task
        # asks for has to stand in the answer, the mail only carries the summary.
        return {"status": "reported", "instruction": REPORTED}

    def finish(self, args, *, cancellation=None):
        if cancellation is not None:
            cancellation.raise_if_cancelled()
        if not run_goal(self.loop.watch_run):
            raise ValueError(NO_GOAL)
        try:
            _save_on_turn(self.loop, "agent_watch_run", {"done": {"reason": _line(args.reason)}}, merge=True)
        except ValueError:
            raise
        except Exception as exc:
            logging.warning("agent watch end not saved category=%s", type(exc).__name__)
            raise ValueError("The Watch could not be ended right now. Say so in your answer.") from None
        return {"status": "finished", "instruction": "No further runs. The user is told by email."}

    def pause(self, args, *, cancellation=None):
        if cancellation is not None:
            cancellation.raise_if_cancelled()
        try:
            _save_on_turn(self.loop, "agent_watch_run", {"pause": {"reason": _line(args.reason)}}, merge=True)
        except ValueError:
            raise
        except Exception as exc:
            logging.warning("agent watch pause not saved category=%s", type(exc).__name__)
            raise ValueError("The Watch could not be paused right now. Say so in your answer.") from None
        return {"status": "paused", "instruction": PAUSED}
