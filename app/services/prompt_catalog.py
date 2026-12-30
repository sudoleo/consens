"""Read-only catalog of the system prompts, built from code at call time.

Prompts are maintained in code and ship with a deploy; the admin only
displays this catalog. Add a prompt by appending one entry to ``_ENTRIES``.
Imports are lazy so this module never takes part in an import cycle.
"""
from __future__ import annotations

import re

# Clock line of ``llm.base.get_date_context``; replaced so the catalog shows
# the template instead of the second at which the admin opened it.
_DATE_CONTEXT = re.compile(r"Current date: .*?local timezone are unknown unless provided\.", re.S)
DATE_PLACEHOLDER = "[Current date, reference time and timezone: added at request time]"


def _defaults(key):
    from app.services.prompt_defaults import DEFAULT_PROMPTS
    return DEFAULT_PROMPTS[key]


def _comparison():
    from app.services.agent_comparison import SEARCH_ROUNDS, comparison_system_prompt
    return _DATE_CONTEXT.sub(DATE_PLACEHOLDER, comparison_system_prompt("full", SEARCH_ROUNDS["full"]), count=1)


def _reviewer():
    from app.services.agent_audit import review_system_prompt
    from app.services.prompt_config import DEFAULT_TIMEZONE
    return _DATE_CONTEXT.sub(DATE_PLACEHOLDER, review_system_prompt(DEFAULT_TIMEZONE, own_search=True), count=1)


def _audit_blocks():
    from app.services import agent_files, agent_mcp, agent_memory, agent_settings, agent_watch
    return "\n\n".join((agent_watch.AUDIT_PROMPT,
                        agent_settings.AUDIT_PROMPT, agent_memory.AUDIT_MEMORY_USE_PROMPT,
                        agent_memory.AUDIT_MEMORY_WRITE_PROMPT, agent_files.AUDIT_UNTRUSTED,
                        agent_mcp.AUDIT_PROMPT))


def _watch_run():
    from app.services import agent_watch, agent_watches
    with_goal = {"goal": "<goal>"}
    return (agent_watch.run_prompt(with_goal) + "\n\nApp context of the run:\n"
            + agent_watches.run_context(with_goal) + "\n\nA Watch without a goal: the last sentence above and "
            "finish_watch are left out, and the app context reads:\n" + agent_watches.run_context({})
            + "\n\nThe run of a one-time task has this instead:\n" + agent_watch.run_prompt({"once": True})
            + "\n\nIts app context:\n" + agent_watches.run_context({"once": True}))


def _review_facts():
    from app.services.prompt_defaults import (AGENT_PROVIDER_SEARCH_FACT, AGENT_REVIEW_FACTS,
                                              AGENT_REVIEW_OFF_COMPARE_FACT)
    return "\n\n".join([*(f"[{setting}] {fact}" for setting, fact in AGENT_REVIEW_FACTS.items()),
                         f"[off, with compare_models] {AGENT_REVIEW_OFF_COMPARE_FACT}",
                         f"[always and workspace, without web_search] {AGENT_PROVIDER_SEARCH_FACT}"])


def _project():
    from app.services.prompt_defaults import AGENT_PROJECT_PROMPT
    return AGENT_PROJECT_PROMPT


def _project_page():
    from app.services.prompt_defaults import AGENT_PROJECT_PAGE_CHATS, AGENT_PROJECT_PAGE_PROMPT
    return AGENT_PROJECT_PAGE_PROMPT + AGENT_PROJECT_PAGE_CHATS


def _temporary_chat():
    from app.services.prompt_defaults import AGENT_TEMPORARY_CHAT_PROMPT
    return AGENT_TEMPORARY_CHAT_PROMPT


def _side_chat():
    from app.services.chat_branches import SIDE_NOTE, SIDE_PENDING_NOTE
    return SIDE_NOTE + "\n\nWhile that chat's agent works, also:\n" + SIDE_PENDING_NOTE.format(question="<question>")


def _vm():
    from app.services.prompt_defaults import AGENT_VM_PROMPT
    return AGENT_VM_PROMPT


def _plan():
    from app.services.prompt_defaults import AGENT_PLAN_PROMPT
    return AGENT_PLAN_PROMPT


def _github():
    from app.services.prompt_defaults import AGENT_GITHUB_PROMPT
    return AGENT_GITHUB_PROMPT


def _workspace_closed():
    from app.services.prompt_defaults import AGENT_WORKSPACE_CLOSED_PROMPT
    return AGENT_WORKSPACE_CLOSED_PROMPT


def _delegation(name):
    from app.services import agent_delegation_config
    return agent_delegation_config.PROMPTS[name]


# (key, label, used_for, source, text factory) in display order.
_ENTRIES = (
    ("agent", "Agent: instructions",
     "System prompt of the user's selected Agent model in every chat (one mode since 2026-10-31): the agent "
     "researches with its own web search (the web_search tool on Exa; the provider's search inside its steps "
     "where Exa is not available) and writes the answer itself (AGENT_AUDIT_ANSWER_SECTION); "
     "compare_models asks the models the user chose (its description agent_comparison.py:AUDIT_COMPARE), and "
     "those models review its work and its answer (\"Agent: reviewers\"), no judge. Since 2026-10-28 it says "
     "only what the model cannot know, the app's contracts and the rules of safety and truth. At runtime the "
     "Watch, settings, memory, file, document and Google instructions are appended (\"Agent: tool blocks\"; "
     "Watch not in chats with Google data, in those also a no-web-search note); date, reference time and "
     "selected model travel with the latest user message.",
     "prompt_defaults.py:AGENT_AUDIT_SYSTEM_PROMPT", lambda: _defaults("agent")),
    ("agent_review_facts", "Agent: who reviews",
     "Appended right after \"Agent: instructions\", one of three by the user's reviewers setting (Settings > "
     "Agent, since 2026-11-01): always, only from the agent's first step in the workspace on, or off. Off "
     "adds that compare_models still asks the chosen models, where the message has it; the last one follows a "
     "reviewed setting where the agent has no web_search tool.",
     "prompt_defaults.py:AGENT_REVIEW_FACTS", _review_facts),
    ("agent_temporary_chat", "Agent: temporary chat",
     "Appended after \"Agent: who reviews\" in a temporary chat (since 2026-11-01), which has the tools of "
     "the account's chats, cannot be shared and writes nothing to memory or the workspace's notes; with "
     "readable memory its memory block ends with agent_memory.py:AUDIT_MEMORY_TEMPORARY_PROMPT.",
     "prompt_defaults.py:AGENT_TEMPORARY_CHAT_PROMPT", _temporary_chat),
    ("agent_side_chat", "Agent: side question",
     "App context of a question asked in the side chat (\"Ask on the side\"), sent with the question itself: the "
     "agent reads the messages of the chat it is asked beside, then those of the side chat, and has no workspace, "
     "documents, pictures or settings card. The \"Agent: temporary chat\" facts are left out there.",
     "chat_branches.py:SIDE_NOTE", _side_chat),
    ("comparison", "Agent: comparison models",
     "System prompt of each model compare_models asks, each in a fresh conversation of its own, shown for depth "
     "\"full\" (3 search rounds). Quick depth allows one search round and adds brief-answer guidance instead. "
     "The date line is filled in per request; in chats with Google data a no-web-search note is appended.",
     "agent_comparison.py:comparison_system_prompt()", _comparison),
    ("agent_audit_blocks", "Agent: tool blocks",
     "Appended to \"Agent: instructions\" with their tools: Watch, settings, memory (relevance and, when the user "
     "lets the agent update memory, the update facts) and files, plus connected tools. Without recipes for when to read, ask or "
     "remember. Since 2026-10-28 source reading and pictures (read_source, find_pictures, show_image) have no "
     "block: their descriptions say what they do.",
     "agent_watch.py/agent_settings.py/agent_mcp.py:AUDIT_PROMPT, "
     "agent_memory.py:AUDIT_MEMORY_*, agent_files.py:AUDIT_UNTRUSTED", _audit_blocks),
    ("agent_watch_run", "Agent: Watch run",
     "Appended to \"Agent: instructions\" in a Watch's scheduled run (since 2026-11-03), in place of the Watch "
     "block, with report_finding, finish_watch (only for a Watch with a goal) and pause_watch; the run's message is "
     "the Watch's task, its app context says what the message is.",
     "agent_watch.py:RUN_PROMPT, RUN_FINISH, RUN_NOTE, RUN_ONCE_PROMPT, RUN_ONCE_NOTE", _watch_run),
    ("audit_reviewer", "Agent: reviewers",
     "System prompt of each model the user chose, as a reviewer: it follows the agent's work log in rounds (each "
     "user message holds the new entries as JSON, up to two search rounds each) and reviews the fixed answer in a "
     "final round (the rest of the log and the answer, up to three search rounds); the message's files go along. "
     "The date line is filled in per request. Shown for an agent with the web_search tool; without it the "
     "sentence on its searches is agent_audit.py:REVIEW_SEARCH_INSIDE. An account's own instructions for the "
     "reviewers (Settings > Agent) stand in front of the reply's shape, framed by "
     "agent_audit.py:REVIEW_PROMPT_INSTRUCTIONS; without them the prompt is this text alone.",
     "agent_audit.py:review_system_prompt()", _reviewer),
    ("agent_vm", "Agent: Linux VM",
     "Appended to \"Agent: instructions\" before the memory instructions when the agent has its workspace "
     "(agent_vm_tools.py) and the chat has no Google data: the agent's own VM with vm_exec, vm_read_file, "
     "vm_write_file, vm_edit_file and vm_share_file.",
     "prompt_defaults.py:AGENT_VM_PROMPT", _vm),
    ("agent_plan", "Agent: plan",
     "Appended after \"Agent: Linux VM\" with the VM (agent_plan.py): update_plan keeps the agent's plan as a "
     "checklist in the activity and the work log, where the reviewers hold it against the work.",
     "prompt_defaults.py:AGENT_PLAN_PROMPT", _plan),
    ("agent_github", "Agent: GitHub",
     "Appended after \"Agent: plan\" with the VM (agent_github.py): github_import brings a repository the "
     "user connected through the GitHub app into the VM, prepare_pull_request proposes its changes on a card.",
     "prompt_defaults.py:AGENT_GITHUB_PROMPT", _github),
    ("agent_project", "Agent: project instructions",
     "Appended in front of the memory instructions in a chat of a project whose user wrote instructions "
     "(chat_projects.py); helpers and the reviewers' brief get the same block. When they cannot be read, "
     "AGENT_PROJECT_UNAVAILABLE_PROMPT stands here.",
     "prompt_defaults.py:AGENT_PROJECT_PROMPT", _project),
    ("agent_project_page", "Agent: new chat in a project",
     "App context of the first message of a chat in a project (chat_projects.page_note): the project's name and "
     "the newest chats its page shows, so that \"show me\" has something to point at. The page sends both; a "
     "computer's agent gets the same words from connect/guide.mjs.",
     "prompt_defaults.py:AGENT_PROJECT_PAGE_PROMPT", _project_page),
    ("agent_workspace_closed", "Agent: workspace on demand",
     "In place of \"Agent: Linux VM\", \"Agent: plan\" and \"Agent: GitHub\" while a message has not opened the "
     "workspace (AGENT_WORKSPACE_ON_DEMAND): only open_workspace is offered, and opening puts those three blocks "
     "and their tools here (DelegationLoop._open_workspace).",
     "prompt_defaults.py:AGENT_WORKSPACE_CLOSED_PROMPT", _workspace_closed),
    ("answers", "Consensus mode: individual answers",
     "Default instructions for each answering model in Consensus mode, after the date context. A user's "
     "personal instructions replace it.",
     "prompt_defaults.py:ANSWER_SYSTEM_PROMPT", lambda: _defaults("answers")),
    ("consensus", "Consensus mode: final answer",
     "Instructions for combining the model responses into the Consensus answer; question, answers, "
     "sources and date context are added at request time.",
     "prompt_defaults.py:CONSENSUS_SYSTEM_PROMPT", lambda: _defaults("consensus")),
    ("delegation_worker", "Delegation: helper",
     "System prompt of a helper the agent starts with delegate, after the date context; only used when "
     "delegation is enabled in the settings (off by default).",
     "agent_delegation_config.py:WORKER_PROMPT", lambda: _delegation("worker_prompt")),
)


def prompt_catalog():
    """Current prompt texts as read-only entries for the admin."""
    return [{"key": key, "label": label, "used_for": used_for, "source": source, "text": text()}
            for key, label, used_for, source, text in _ENTRIES]
