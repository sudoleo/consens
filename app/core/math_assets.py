"""Load KaTeX on public pages only when the page has a formula.

KaTeX is a render-blocking stylesheet plus ~270 KB of deferred JavaScript.
Share, Topic and Watch pages are where new visitors land, and almost none of
them contain math, so the templates include ``partials/katex.html``, which
emits the KaTeX tags only when ``page_has_math()`` finds a formula in the
template context.

The check is a deliberate superset of what ``static/js/math-render.js``
renders: a false positive only loads KaTeX needlessly. A miss is not fatal
either -- the partial always names the asset URLs, and math-render.js loads
KaTeX itself when it finds a formula on a page without it.

``formula_spans`` is the exact opposite: where a text holds a formula the
page will set, so that what rewrites the text around it (source numbers)
leaves the notation inside alone.
"""

from __future__ import annotations

import re

from jinja2 import pass_context

# Delimiters KaTeX's auto-render knows (see ``delimiters`` in math-render.js).
_DELIMITER = re.compile(r"\\\(|\\\[|\\begin\{")
# Same complete spans as withMathSegments in math-render.js. Opener and
# closer are looked up apart: one pattern with ".*?" between them reads to
# the end of the text again from every opener that is never closed, and an
# answer of many unclosed "\[" kept a share page busy for seconds.
_MATH_OPEN_RE = re.compile(
    r"\$\$+|\\\[|\\\(|\\begin\{(equation|align|alignat|gather|CD)\*?\}"
)
_MATH_CLOSE = {"\\[": "\\]", "\\(": "\\)"}
# "$$" is a price class too ("| Osteria | $$ | Pasta |"). Two of them hold a
# formula only as isDisplayMath in math-render.js says, three or more dollar
# signs never delimit one.
_DOLLAR_CLOSE = re.compile(r"(?<!\$)\$\$(?!\$)")
_TEX_COMMAND = re.compile(r"\\[A-Za-z]")
_LETTER = r"[^\W\d_]"
_TEXT_START = re.compile(r"[),.;:!?–—]")
_FORMULA_START = re.compile(r"[^\W_]|[(+\-−|\[{√∑∫∏∂∇∀∃¬∞]")
_TEXT_INSIDE = re.compile(
    r"^\|\s|\s\|$|[(–—]$|(?:^|[^\\])\$|\*\*|[`€£¥]|\n[ \t]*\n|\n[ \t]*[-*+•] +" + _LETTER + r"{3}|"
    + _LETTER + r"{2}\s+" + _LETTER + r"{2}"
)
_FORMULA_SIGNAL = re.compile(r"(?:[^\W_]|[)\]}])[\^_](?:[^\W_]|[{(+\-−])|[=<>≤≥≠≈]")
_MATH_END_RES = {
    name: re.compile(r"\\end\{" + name + r"\*?\}")
    for name in ("equation", "align", "alignat", "gather", "CD")
}
# An inline formula as math-render.js sets one (DOLLAR_INLINE_RE,
# LATEX_SIGNAL_RE, MAX_INLINE_MATH_CHARS): a "$" pair whose content touches
# both signs, stays on its line, is short and holds a LaTeX signal or is a
# plain formula ("$K$", "$n = 240$"; SIMPLE_MATH_RE). Every other "$" is
# text, a price above all. ASCII, as JavaScript's \w is.
_INLINE_FORMULA = re.compile(
    r"(^|[^\\$\w])\$(?!\s)((?:[^$\n\\]|\\[^\n])*?(?:[^$\s\\]|\\[^\s\\]))\$(?![\w$])", re.ASCII
)
_MAX_INLINE_FORMULA_CHARS = 200
# "$...$" on one line, at most 200 characters, with a formula inside --
# the form math-render.js converts to "\(...\)". The lookahead finds
# overlapping pairs, so "$5 and $x^2$" is still seen.
_DOLLAR_PAIR = re.compile(r"(?=\$((?:[^$\n\\]|\\[^\n]){1,200}?)\$)")
_LATEX_SIGNAL = re.compile(r"\\[A-Za-z]|[\^_{}]")
_SIMPLE_FORMULA = re.compile(
    r"^(?!.*[A-Za-z\u0391-\u03a9\u03b1-\u03c9]{2})(?=[^A-Za-z\u0391-\u03a9\u03b1-\u03c9=<>]*[A-Za-z\u0391-\u03a9\u03b1-\u03c9=<>]|\d[\d.,]*$)"
    r"[A-Za-z\u0391-\u03a9\u03b1-\u03c9\d(+\-−|[]"
    r"(?:[A-Za-z\u0391-\u03a9\u03b1-\u03c9\d .,:;()+\-−*\/=<>≤≥≠≈±·×|'!∈∞[\]]*[A-Za-z\u0391-\u03a9\u03b1-\u03c9\d)\]|'!∞])?$",
    re.ASCII,
)
# A TeX script with braces right after a base and without any delimiter
# ("O(2^{εn})"), which math-render.js sets as inline math.
_BARE_SCRIPT = re.compile(r"[\w)][\^_]\{")

_MAX_DEPTH = 8


def is_inline_formula(body: str) -> bool:
    """Whether what stands between two "$" is a formula (isInlineMath in math-render.js)."""
    return len(body) <= _MAX_INLINE_FORMULA_CHARS and bool(
        _LATEX_SIGNAL.search(body) or _SIMPLE_FORMULA.search(body))


def is_display_formula(body: str) -> bool:
    """Whether what stands between two "$$" is a formula (isDisplayMath in math-render.js)."""
    inner = body.strip()
    if _TEXT_START.match(inner):
        return False
    if _TEX_COMMAND.search(inner):
        return True
    if not _FORMULA_START.match(inner) or not re.search(r"[^\W_]", inner) or _TEXT_INSIDE.search(inner):
        return False
    return bool(_FORMULA_SIGNAL.search(inner)) or not (
        re.search(_LETTER + "{3}", inner) or re.fullmatch(_LETTER + "{2}", inner) and inner.islower())


def math_spans(text):
    """Yield (start, end) of each complete delimited formula, left to right."""
    unclosed = set()
    position = 0
    while True:
        opening = _MATH_OPEN_RE.search(text, position)
        if opening is None:
            return
        kind = opening[1] or opening[0]
        if kind.startswith("$$$"):
            position = opening.end()
            continue
        end = -1
        if kind not in unclosed:
            if opening[1]:
                closing = _MATH_END_RES[kind].search(text, opening.end())
                end = closing.end() if closing else -1
            elif kind == "$$":
                closing = _DOLLAR_CLOSE.search(text, opening.end())
                end = closing.end() if closing else -1
                if closing and not is_display_formula(text[opening.end():closing.start()]):
                    # The second "$$" of a refused pair may open a formula itself.
                    position = opening.end()
                    continue
            else:
                closer = _MATH_CLOSE[kind]
                found = text.find(closer, opening.end())
                end = found + len(closer) if found >= 0 else -1
        if end < 0:
            # No closer from here on means none for any later opener either.
            unclosed.add(kind)
            position = opening.start() + (2 if kind == "$$" else 1)
            continue
        yield opening.start(), end
        position = end


def formula_spans(text):
    """Yield (start, end) of each formula, left to right: the delimited ones
    and, between them, each inline "$...$" (math-render.js outsideMath reads
    the same). "[0, 1]" in "$x \\in [0, 1]$" is an interval, not a citation."""
    cursor = 0
    for start, end in [*math_spans(text), (len(text), len(text))]:
        for match in _INLINE_FORMULA.finditer(text[cursor:start]):
            body = match[2]
            if is_inline_formula(body):
                yield cursor + match.start(2) - 1, cursor + match.end()
        if start < end:
            yield start, end
        cursor = end


def contains_math(value, _depth: int = 0) -> bool:
    """True when a string anywhere in ``value`` may hold a formula."""

    if isinstance(value, str):
        if _BARE_SCRIPT.search(value):
            return True
        if "$" not in value and "\\" not in value:
            return False
        if _DELIMITER.search(value) or "$$" in value and next(math_spans(value), None):
            return True
        return any(
            is_inline_formula(match.group(1))
            for match in _DOLLAR_PAIR.finditer(value)
        )
    if _depth >= _MAX_DEPTH:
        return False
    if isinstance(value, dict):
        return any(contains_math(item, _depth + 1) for item in value.values())
    if isinstance(value, (list, tuple, set, frozenset)):
        return any(contains_math(item, _depth + 1) for item in value)
    return False


@pass_context
def page_has_math(context) -> bool:
    """Jinja global: scan the variables the route passed to the template."""

    # ``context.vars`` holds template-local {% set %}s, ``parent`` the route
    # context plus the env globals (functions and site-wide JSON-LD).
    return contains_math(_page_values(context.parent)) or contains_math(_page_values(context.vars))


def _page_values(variables) -> dict:
    # JSON-LD repeats page text JSON-escaped: "für" and a literal "\n"
    # look like LaTeX commands, so "$5 für $10" would count as a
    # formula. The same text is in the HTML fields, which are scanned.
    return {key: value for key, value in variables.items() if not key.endswith("jsonld")}


def register_math_globals(templates) -> None:
    templates.env.globals["page_has_math"] = page_has_math
