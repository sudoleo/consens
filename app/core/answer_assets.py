"""Load the scripts for an answer's blocks on public pages only when needed.

A shared answer shows a ```mermaid block as its diagram, an SVG as its
picture, a code block with its syntax tones and its tables and numbered
lists in their shapes,
like the app (static/js/diagram-render.js, code-highlight.js,
answer-shapes.js). Most pages need few of them, so the templates include
``partials/answer_blocks.html``, which emits each script only when the
rendered answer carries the mark ``public_markdown`` leaves on such a block
(for the shapes: a table, a numbered list or two headed bullet lists).
"""

from __future__ import annotations

import re

from jinja2 import pass_context

# What public_markdown.render_public_markdown writes for a diagram or
# picture block and for a code block in a language it lets through.
DIAGRAM_MARKS = ('class="language-mermaid"', 'class="language-svg"')
_CODE_MARK = re.compile(r'class="language-(?!mermaid"|svg")')

_HEADING = re.compile(r"<h[1-6][\s>]")

_MAX_DEPTH = 8


def _contains(value, found, depth: int = 0) -> bool:
    """True when ``found`` holds for a string anywhere in ``value``."""

    if isinstance(value, str):
        return found(value)
    if depth >= _MAX_DEPTH:
        return False
    if isinstance(value, dict):
        return any(_contains(item, found, depth + 1) for item in value.values())
    if isinstance(value, (list, tuple, set, frozenset)):
        return any(_contains(item, found, depth + 1) for item in value)
    return False


def contains_diagram(value) -> bool:
    return _contains(value, lambda text: any(mark in text for mark in DIAGRAM_MARKS))


def contains_code(value) -> bool:
    return _contains(value, lambda text: bool(_CODE_MARK.search(text)))


# Arabic, Hebrew and their kin, as RTL_LETTER in static/js/answer-shapes.js.
_RTL_LETTER = re.compile("[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff]")


def _has_shapes(text: str) -> bool:
    if "<table" in text or "<ol" in text or ("<p" in text and _RTL_LETTER.search(text)):
        return True
    return "<ul" in text and len(_HEADING.findall(text)) >= 2


def contains_shapes(value) -> bool:
    """A table, a numbered list or two headed bullet lists (for and against,
    side by side): what static/js/answer-shapes.js may draw. Also words that
    run from the right, which it sets there."""

    return _contains(value, _has_shapes)


@pass_context
def page_has_diagram(context) -> bool:
    """Jinja global: scan the variables the route passed to the template."""

    return contains_diagram(dict(context.parent)) or contains_diagram(dict(context.vars))


@pass_context
def page_has_code(context) -> bool:
    """Jinja global: a code block in a language the page can highlight."""

    return contains_code(dict(context.parent)) or contains_code(dict(context.vars))


@pass_context
def page_has_shapes(context) -> bool:
    """Jinja global: something in the rendered answer the shapes may draw."""

    return contains_shapes(dict(context.parent)) or contains_shapes(dict(context.vars))


def register_answer_globals(templates) -> None:
    templates.env.globals["page_has_diagram"] = page_has_diagram
    templates.env.globals["page_has_code"] = page_has_code
    templates.env.globals["page_has_shapes"] = page_has_shapes
