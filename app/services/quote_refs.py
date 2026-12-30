"""Which part of an answer belongs to which quoted passage.

A message can comment on several numbered passages of an answer
(static/js/composer-quote.js). The model is asked to begin what answers one of
them with its number, and the page shows the quote there
(static/js/quote-refs.js). Whatever else shows an answer leaves the marks out.
The same words as connect/quote_refs.mjs.
"""
from __future__ import annotations

import re

_PASSAGES = re.compile(
    "(?:^|\n\n)(?:Quoted from the previous answer|Please comment on this passage from the previous answer):\n"
    r"“\[1\] [\s\S]*\n\[2\] ")
NOTE = (
    "The passages in the user's message are numbered. Begin each paragraph, heading or list item of your "
    "answer that answers one of them with its number, as in `↳ [2]`, or `↳ [1] [3]` where it answers two. "
    "The app turns that into a line that shows the user the quoted words. Mark each passage once, where its "
    "answer begins, and nothing that belongs to no passage in particular."
)
_MARKS = re.compile(
    r"^([ \t]*(?:>[ \t]*)*(?:(?:[-*+]|\d{1,9}[.)]|#{1,6})[ \t]+)*(?:\*\*|__)?)"
    r"↳(?: ?,? ?\[\d{1,2}\])+[ \t]*(?:[:.–—-][ \t]+)?(?:\n(?=\S))?", re.MULTILINE)


def numbered(question: object) -> bool:
    return isinstance(question, str) and bool(_PASSAGES.search(question))


def strip(text: object) -> str:
    """An answer without its marks."""
    text = str(text or "")
    return _MARKS.sub(r"\1", text) if "↳" in text else text
