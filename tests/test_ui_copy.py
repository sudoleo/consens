"""What /app says: one name for the thing, one style, no internal names.

The copy rules, in short:

- The thing is a **chat** (New chat · Chats · Chat | Watches), for guests too.
  "Bookmark" stays an internal name (ids, classes, API fields), never a word on
  the page; "comparison" is no name for it, "Consensus" names a mode, never
  the product ("Consensus Watch", "Auto Consensus").
- **Sentence case** for titles, buttons and labels ("Send feedback", not
  "Send Feedback"); proper names and the named features keep their capitals.
- **"Log in"** is the verb ("Log in to share this answer"); "login",
  "logout" and "sign in" are not used. Only accounts with other services
  use "sign in" (SIGN_IN_ELSEWHERE), so nobody takes them for the consens account.
  **"email"**, never "e-mail".
- Typographic **’** in contractions and possessives, **…** for an ellipsis.
- No internal names: the model behind Memory ("Luna"), "judges", "drawers",
  no build hash in Settings.
- Tokens and dollar costs are the operator's figures: only inside elements
  marked ``admin-only`` (style.css shows them only to admins).

``tests/ui_text.py`` finds the strings: the template's text and readable
attributes, and the prose string literals of every /app script.
"""

from __future__ import annotations

import re

import pytest

from tests import ui_text
from tests.ui_text import ROOT


TEXTS = ui_text.all_texts()


def offenders(pattern: re.Pattern, *, allow=()) -> list[str]:
    return [str(text) for text in TEXTS if pattern.search(text.text) and text.text not in allow]


def test_the_scanner_sees_the_words_of_the_app():
    # Guards the rules below against a scanner that silently finds nothing.
    assert len(TEXTS) > 1000
    words = {text.text for text in TEXTS}
    assert "Search chats" in words  # an attribute of the template
    assert "Your session could not be refreshed. Check your connection and reload." in words  # a literal in firebase.js
    assert "Your question stays here. We’ll send it once you’re logged in and have given consent." in words
    sources = {text.source for text in TEXTS}
    assert {"templates/index.html", "static/firebase.js", "static/js/agent-chat.js", "static/js/app-text.js"} <= sources


@pytest.mark.parametrize("name, pattern", [
    ("bookmark", re.compile(r"\bbookmarks?\b", re.I)),
    ("comparison as the thing", re.compile(r"\b(new|start a new|this|your|the saved) comparisons?\b(?! model)", re.I)),
    ("Consensus as the product", re.compile(r"\bConsensus (Watch|Button|Model)\b|\bAuto Consensus\b")),
])
def test_the_thing_is_a_chat(name, pattern):
    assert offenders(pattern) == [], name


# The accounts at OpenAI, Anthropic, Google and the services under "Your tools",
# never the one at consens.
CLAUDE_ACCOUNT = "Open Claude Code on this computer and sign in with a paid plan. To change accounts, use /login there."
SIGN_IN_ELSEWHERE = {
    CLAUDE_ACCOUNT,
    "Finish signing in on the computer.",
    "The program couldn’t identify the account. Sign in again.",
    "Your sign-in has expired.",
    "Sign-in was canceled.",
    "To switch accounts with this version of Connect, sign out of ChatGPT first and then sign in again.",
    "Check the default browser on your computer, then sign in again.",
    "On this computer, sign out in Antigravity CLI, then sign in with the other account.",
    "consens is signed in to ChatGPT as {account}.",
    "Sign in to {provider} on {computer}, then send your message again.",
    "Claude Code still can’t confirm your models. Sign in to Claude once more, then reload the models.",
    "Sign in with your ChatGPT account, then you can start.",
    "You sign in directly with OpenAI. consens never sees your password.",
    "Already verified? Give Google a moment, then sign in again with the same account. If you haven’t finished, open verification below.",
    "Open Google’s verification page on {computer}. After verification, come back here and sign in again.",
    "consens opens a terminal window on {computer} so Claude Code can open the browser there for you to sign in directly with Anthropic.",
    "Sign in to Claude in the browser on {computer}. This window updates automatically after you sign in.",
    "Sign-in wasn’t confirmed. Open the window on {computer} again.",
    "Sign in with a command",
    "Sign in again to get a new verification link from Google.",
    "Sign in to Google again. If Google asks you to verify your account, finish that step first.",
    "Then come back here and sign in again with the same Google account.",
    "Sign-in open on your Mac", "Sign-in open on your PC", "Sign-in open on the computer",
    "Sign in", "Signed in", "Not signed in yet", "Waiting for your sign-in",
    "Sign in again", "The sign-in has expired.", "The sign-in didn’t work. Try again.",
    "You didn’t finish signing in.",
    "Finish signing in to {service} for {account} in the other window, then return here.",
    "Finish signing in to {service} in the other window, then return here.",
    "Sign in to Claude", "After you sign in, this window updates automatically.",
    "Sign in to ChatGPT", "Cancel sign-in", "Show sign-in", "Close and cancel sign-in",
    "You’re signed in to Claude Code. The models couldn’t be confirmed yet.",
    "Claude Code is signed in, but Connect can’t confirm a paid Claude plan. Check your plan or choose another account.",
    "Sign in with OpenAI", "consens opens OpenAI’s sign-in page on {computer}. Your chats stay here.",
    "Sign in with OpenAI on {computer}.", "{provider} sign-in changed",
    "No reply yet. Cancel the sign-in and try again.",
    "Couldn’t confirm the cancellation. Open the sign-in and try again.",
    "Signed in, but nothing’s happening?", "Claude isn’t signed in on this computer yet.",
    "Connect hasn’t reported a Claude sign-in yet.",
    "Paste this line into PowerShell on {computer}. Press Enter and sign in with your Claude plan in the browser.",
    "Paste this line into Terminal on {computer}. Press Enter and sign in with your Claude plan in the browser.",
    "The sign-in didn’t work. On the computer, this line in Terminal does it too.",
    "The sign-in didn’t work. On the computer, this line in PowerShell does it too.",
    "Opening the sign-in page…", "This server wants you to sign in.",
    "A tool needs more access. Sign in again to allow it.",
    "Update the app to sign in here, or do it in your browser.",
    "You sign in at {at}, and {to} gets the access. Continue only if the two belong together.",
    "Needs a sign-in", "Needs a sign-in for {provider}", "{tool} needs a sign-in", "{tool} needs a sign-in.",
    "The sign-in didn’t work.", "The sign-in to {tool} didn’t work.", "You’re signed in to {tool}. Your next message can use it.",
    "If another service’s sign-in page opens, close it: {to} would get the access there.",
    "{provider} on {computer} may be signed in with another account now. Resume the task if it is to run with that one.",
    "It was unclear which account is signed in to {provider} on {computer}. Resume the task if it is to go on.",
    "Another account may have been signed in to {provider}.",
    "It was unclear which account is signed in to {provider}.",
    "Another account may be signed in on {computer} now. Resume the task if it is to run with that one.",
    "It is unclear right now which account is signed in on {computer}. Try again in a moment.",
    "Your plan is signed out on {computer}. Sign in there first.",
    "{program} on {computer} doesn’t say which account is signed in. Sign out there and in again.",
}


def test_one_style_for_logging_in_and_email():
    # Exact names in the desktop app and System Settings.
    startup = {
        "In System Settings → General → Login Items & Extensions, allow consens to run in the background.",
        "Check “Start at login” in the consens menu.",
        "On the Mac, choose “Start at login” in the consens menu. Check System Settings → General → Login Items & Extensions.",
        "Choose “Start at login” in the consens menu. Check Settings → Apps → Startup in Windows.",
    }
    # Commands must keep the spelling of the provider's CLI.
    claude = {'& "$HOME/.local/bin/claude.exe" auth login', "~/.local/bin/claude auth login"}
    assert offenders(re.compile(r"\b(log(in|out))\b(?<!\bagy login)", re.I), allow=claude | startup | {CLAUDE_ACCOUNT}) == []
    assert offenders(re.compile(r"\bsign(ed|ing)?[ -]?in\b", re.I), allow=SIGN_IN_ELSEWHERE) == []
    assert offenders(re.compile(r"\be-mail", re.I)) == []


def test_typographic_apostrophes_and_ellipses():
    # "don't" -> "don’t", "..." -> "…" (a straight quote inside markup or
    # code is not prose and never reaches this list).
    assert offenders(re.compile(r"[A-Za-z]\\?'[A-Za-z]")) == []
    assert offenders(re.compile(r"\.\.\.")) == []


def test_no_internal_names_in_what_a_reader_sees():
    # The judges' run titles are keys the activity panel folds into one
    # "Answer check" row (agent-delegation.js checkNames), never shown.
    keys = {"Differences judge", "Coverage judge"}
    assert offenders(re.compile(r"(?<!GPT-\d )(?<!GPT-\d\.\d )\bLuna\b|\bjudges?\b|\bdrawers?\b", re.I), allow=keys) == []
    template = (ROOT / "templates/index.html").read_text(encoding="utf-8")
    settings = template[template.index('<dialog id="systemPromptModal"'):template.index('<dialog id="helpModal"')]
    assert "app_commit" not in settings  # the build stays in the source link's tooltip


# Words that keep their capitals inside a sentence-case title.
PROPER = {
    "Google", "Gmail", "Calendar", "Drive", "Telegram", "OpenRouter", "API", "Agent", "Watch", "Watches",
    "Pro", "Plus", "Free", "Compare", "Consensus", "Reasoning", "Memory", "PDF", "PDFs", "Word", "Docs",
    "Sheets", "Slides", "GitHub", "Morning", "Brief", "Beta", "UTC", "AI", "I", "Settings", "Display",
    "Claude", "ChatGPT",
}
# Names of documents, kept as their pages title them, and of products.
TITLED = {"Privacy Policy", "Terms of Use", "Privacy Notice", "Claude Code"}
TITLE_TAGS = {"h1", "h2", "h3", "h4", "button", "label", "legend", "summary", "option", "th", "@title", "@aria-label"}


def test_titles_buttons_and_labels_are_in_sentence_case():
    found = []
    for text in ui_text.template_texts():
        if text.context not in TITLE_TAGS or text.text in TITLED or len(text.text) > 60:
            continue
        # Each sentence starts with a capital, a second one in a label too.
        for sentence in re.split(r"(?<=[.?!])\s+|\s+·\s+", text.text):
            words = re.findall(r"[A-Za-z][A-Za-z’'-]*", sentence)
            capitals = [word for word in words[1:] if word[0].isupper() and word not in PROPER and not word.isupper()]
            if capitals:
                found.append(f"{text}: {capitals}")
    assert found == []


def test_tokens_and_costs_are_for_admins_only():
    style = (ROOT / "static/style.css").read_text(encoding="utf-8")
    assert "body:not(.viewer-is-admin) .admin-only { display: none !important; }" in style
    firebase = (ROOT / "static/firebase.js").read_text(encoding="utf-8")
    assert 'document.body.classList.toggle("viewer-is-admin", data.is_admin === true);' in firebase
    activity = (ROOT / "static/js/agent-activity.js").read_text(encoding="utf-8")
    assert 'usageEl.className = "agent-usage admin-only";' in activity
    delegation = (ROOT / "static/js/agent-delegation.js").read_text(encoding="utf-8")
    for part in ('"agent-sidebar-usage admin-only"', "'agent-session-tokens admin-only'", "'agent-token-breakdown admin-only'"):
        assert part in delegation
    # Everywhere else the words a reader sees speak of the allowance.
    admin_parts = {"static/js/agent-activity.js", "static/js/agent-delegation.js", "static/js/quota-panel.js"}
    # The page Usage counts what the user's own plans used; of the allowance it says no sum of money
    # (tests/test_usage_overview.py).
    admin_parts.add("static/js/usage-page.js")
    # Access tokens (Settings › Memory) and the bearer token for a user's
    # own MCP server are credentials. Still check the rest of the MCP copy.
    template = (ROOT / "templates/index.html").read_text(encoding="utf-8")

    def lines(start, end):
        first = template.index(start)
        return range(template.count("\n", 0, first) + 1, template.count("\n", 0, template.index(end, first)) + 2)

    access = {*lines('<section id="memorySettingsSection"', '<section id="connectionsSettingsSection"'),
              *lines('<dialog id="memoryConnectDialog"', "</dialog>")}

    def usage(text):
        copy = re.sub(r"\bbearer token\b", "", text.text) if text.source == "static/js/agent-mcp.js" else text.text
        return re.search(r"\btokens?\b|\$\d", copy, re.I)

    assert [str(text) for text in TEXTS
            if usage(text) and text.source not in admin_parts
            and text.source != "static/js/memory-connections.js"
            and not (text.source == "templates/index.html" and text.line in access)] == []


def test_dates_and_numbers_have_one_locale():
    # A German browser read "19. Okt. 2026" and "48.213 tokens"
    # next to "Oct 19". Every date, time, number and span goes through
    # App.format (app-text.js), which has the one locale of the interface.
    browser_locale = re.compile(r"\.toLocale(?:Date|Time)?String\(\s*(?:\)|\[\]|undefined\b)")
    own_formatter = re.compile(r"\bIntl\.(?:DateTimeFormat|NumberFormat|RelativeTimeFormat)\(\s*(?!\)\.resolvedOptions)")
    found = []
    for relative in ui_text.app_scripts():
        source = (ROOT / relative).read_text(encoding="utf-8")
        for number, line in enumerate(source.splitlines(), 1):
            code = line.split("//")[0]
            if browser_locale.search(code):
                found.append(f"{relative}:{number}: {line.strip()}")
            if relative != "static/js/app-text.js" and own_formatter.search(code):
                found.append(f"{relative}:{number}: {line.strip()}")
    assert found == []


def test_the_account_menu_says_log_out():
    # One-word labels in markup built by a script are no prose for the
    # scanner above; the account menu's entry is checked directly.
    firebase = (ROOT / "static/firebase.js").read_text(encoding="utf-8")
    assert ">Log out</span></button>" in firebase
    assert not re.search(r">\s*Log(in|out)\s*<", firebase)
