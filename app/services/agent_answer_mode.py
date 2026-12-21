"""How the Agent writes its answer: as the last message of its own tool loop.

The agent writes the answer itself, as plain text in a step without tool
calls; a direct answer is one call. The agent keeps everything it did in
this message in its context (tool results, pages read, comparison answers,
its own decisions), so the answer needs no separate facts about the app or
the turn. docs/agent-mode.md, "Die Antwort schreibt der Agent selbst",
describes the flow.
"""
from __future__ import annotations

# A step's text streams only once it is this long and no tool call has
# started: a short preamble before a tool call ("I'll look this up.") never
# shows. Greetings and other short answers appear at once when the step ends.
ANSWER_HOLD_CHARS = 300

# Text a step wrote alongside a tool call stays visible in the timeline as a
# progress note of at most this many characters, its lines kept. The whole
# text moves there once the call starts, also one too short to have streamed
# (Max: in the trace, not cut to one line).
NOTE_CHARS = 8000

# A scheduled Watch run's own tools. A short text held for its length beside
# them announces them ("I'll file that finding for you.") and is no answer:
# the mail sends the user to the run's answer in the chat, and the Watch may
# still have to end after the report. An answer already on screen stays.
WATCH_RUN_TOOLS = frozenset({"report_finding", "finish_watch", "pause_watch"})

# Tools that change nothing an answer rests on. A step that shows its answer
# (or holds a short one for its length, not beside WATCH_RUN_TOOLS) and calls
# only these keeps the text as the answer (DelegationLoop.
# _answered_with_tools); any other tool call makes the text a preamble.
SIDE_TOOLS = frozenset({"update_memory", "prepare_watch", "prepare_settings_change", "update_plan",
                        "prepare_pull_request"}) | WATCH_RUN_TOOLS
