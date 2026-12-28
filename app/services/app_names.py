"""What the things of the app are called where the user reads it.

The agent hears every name in English, and a chat is often in another language
than the app. Translated by the model, a name sends the user to a page or a
switch that is not there.
"""

from __future__ import annotations

from app.core import i18n

NAMES = (
    "Settings", "Agent", "Memory", "Connections", "Account", "Reviewers", "Always", "Only in the workspace", "Off",
    "Pass notes to the agent", "Apply corrections automatically", "Apply now", "Instructions for the reviewers",
    "Let Agent update memory", "Delete account", "Temporary chat", "Share", "Stop", "Undo", "Image",
)


def shown(name: str, language: str) -> str:
    """The name on the page, also of a switch whose entry carries its explanation."""
    catalog = i18n.catalog(language)
    if catalog is None:
        return name
    if name in catalog.exact:
        return catalog.exact[name]
    start = f"<0>{name}</0>"
    for source, text in catalog.exact.items():
        if source.startswith(start) and text.startswith("<0>"):
            return text[3:text.index("</0>")]
    return name


def told(language: str) -> dict | str:
    if i18n.catalog(language) is None:
        return ("The app is set to English: everything in it has the names given here, also when you answer in "
                "another language.")
    return {"language": "The app is set to German and shows these names. Use them instead of the English ones.",
            **{name: shown(name, language) for name in NAMES}}
