"""Serverseitiges Markdown-Rendering für öffentliche Share-Seiten.

Die App rendert Markdown clientseitig mit marked + DOMPurify; auf der
öffentlichen Seite passiert beides serverseitig, damit Crawler den vollen
Inhalt sehen und kein unsanitisiertes LLM-HTML ausgeliefert wird:

  1. markdown-it-py mit html=False – rohes HTML im LLM-Text wird escaped,
     nie interpretiert.
  2. nh3 (ammonia) als zweite Schicht über dem erzeugten HTML; Links nur
     mit http(s)/mailto-Schema und rel="nofollow noopener noreferrer".

[S1]-Quellen-Tags werden vor dem Rendern zu Links auf die Anker der
Quellenliste (#src-1) umgeschrieben. Öffentliche Antworten nutzen nummerierte
Verweise: alte Domain-Labels bleiben nicht als Wortsalat im Lesetext stehen.
Gespeicherte Antworten und Quellenziele werden dabei nicht verändert.
"""

import re
from html import escape, unescape
from urllib.parse import quote, urlsplit

import nh3
from markdown_it import MarkdownIt
from markdown_it.token import Token

from app.core.math_assets import formula_spans, math_spans as _math_spans
from app.core.svg import is_svg
from app.services import quote_refs
from app.services.source_catalog import canonical_source_url

_MD = (
    MarkdownIt("commonmark", {"html": False, "linkify": False, "typographer": False})
    .enable("table")
    .enable("strikethrough")
)

_URL_SCHEMES = {"http", "https", "mailto"}
_LINK_REL = "nofollow noopener noreferrer"

# Läufe wie "[S1]", "[S1, S2]" oder "[1, 3]" (gleiches Muster wie im Frontend).
SOURCE_RUN_RE = re.compile(r"\[((?:S?\d+)(?:\s*,\s*S?\d+)*)\]", re.IGNORECASE)
# The whole group of markers before the sentence end moves behind the point,
# not only the last one, else "Claim [S1][S2]." becomes "Claim [1].[2]" with
# the point between the two. A group always matches whole, its
# point is optional (group 2 is None without one): with the point required,
# a long group without one is tried again from each of its markers and
# from each blank before it, quadratic (4,000 markers took 5.7 s on a
# share page).
_TERMINAL_SOURCE_ORDER_RE = re.compile(
    r"(?<![ \t])[ \t]*((?:\[(?:S?\d+)(?:\s*,\s*S?\d+)*\][ \t]*)*\[(?:S?\d+)(?:\s*,\s*S?\d+)*\])"
    r"(?:([.!?]+(?:[\"'”’)\]}]+)?)(?=\s|$))?",
    re.IGNORECASE,
)
# Fenced-Code-Blöcke (``` und ~~~) und Inline-Code: dort keine Quellen-Tags
# ersetzen und keine Formel-Trenner schützen.
_CODE_SEGMENT_RE = re.compile(r"(```.*?(?:```|$)|~~~.*?(?:~~~|$)|`[^`\n]*`)", re.DOTALL)
# Markdown interpretiert die LaTeX-Delimiter \[, \], \( und \) als Escapes.
# Verdoppeln erhaelt sie im HTML, damit KaTeX sie auf Share-Seiten findet.
_MATH_DELIMITER_RE = re.compile(r"\\([\[\]()])")
# Same CommonMark punctuation protection as math-render.js.
_MARKDOWN_PUNCTUATION_RE = re.compile(r"[!-/:-@\x5b-\x60{-~]")
# "[ P(\text{a}) = \frac12 ]" without the backslashes of \[ \] (some models
# write it so): same guards as bareBracketsToDisplay in math-render.js.
# The blanks inside the brackets belong to the brackets alone, the body
# starts and ends on a visible character. With a body that may also start or
# end on a blank, "[" before a long run of blanks and no "]" is tried in
# every split of that run (4,000 blanks held a share page for over a minute).
_BARE_DISPLAY_RE = re.compile(
    r"(^|[^\\\]\w])\[(\s+)(?=[^\s\[\]])"
    r"((?:[^\[\]\n]|\n(?![ \t]*\n))*?[^\s\[\]])(\s+)\](?![(\[:])"
)
_LATEX_COMMAND_RE = re.compile(r"\\[A-Za-z]")

# Second-Level-Suffixe wie in getSourceSiteName() im Frontend (z. B. bbc.co.uk).
_SLD_SUFFIXES = {"co", "com", "org", "net", "ac", "gov"}
# Nur harmlose Zeichen im Markdown-Link-Text (keine [, ], ( , ) usw.).
_LABEL_SAFE_RE = re.compile(r"[^A-Za-z0-9._äöü-]+")

# Geminis Grounding-Links zeigen auf einen signierten Google-Redirect; die echte
# Domain steckt dann im Titel der Quelle. Ohne diese Aufloesung traegt die halbe
# Quellenliste denselben nichtssagenden Host (und dasselbe Google-Favicon).
_INDIRECT_SOURCE_HOSTS = {"vertexaisearch.cloud.google.com"}
_BARE_DOMAIN_RE = re.compile(r"^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9-]+)+$")


def source_host(url, title=""):
    """Die Domain, die eine Quelle tatsaechlich zeigt (Redirects aufgeloest)."""
    try:
        hostname = (urlsplit(str(url or "")).hostname or "").lower()
    except ValueError:
        hostname = ""
    hostname = re.sub(r"^www\.", "", hostname)
    if hostname in _INDIRECT_SOURCE_HOSTS:
        candidate = str(title or "").strip().lower().removeprefix("www.")
        if _BARE_DOMAIN_RE.fullmatch(candidate):
            return candidate
    return hostname


def source_site_name(url, title=""):
    """Kurzer, erkennbarer Site-Name einer Quelle ("en.wikipedia.org" → "wikipedia").

    Python-Pendant zu getSourceSiteName() in static/js/sources.js, damit Inline-
    Citations auf der Share-Seite genauso aussehen wie im Consensus-Bereich.
    """
    hostname = re.sub(r"^(www|m|amp)\.", "", source_host(url, title))
    parts = [p for p in hostname.split(".") if p]
    if len(parts) < 2:
        return parts[0] if parts else ""
    if len(parts) >= 3 and parts[-2] in _SLD_SUFFIXES:
        return parts[-3]
    return parts[-2]


def _source_labels(sources):
    """Map Quellen-Nummer → (Anzeige-Label) für die Inline-Citations."""
    labels = {}
    for source in sources or []:
        match = re.match(r"^S?(\d+)$", str(source.get("id") or ""), re.IGNORECASE)
        if not match:
            continue
        number = match.group(1).lstrip("0") or "0"
        label = source_site_name(source.get("url"), source.get("title"))
        labels[number] = _LABEL_SAFE_RE.sub("", label) if label else ""
    return labels


def _link_source_tags(md_text, labels, dropped=frozenset()):
    def replace_run(match):
        tokens = [token.strip() for token in match.group(1).split(",")]
        numbers = []
        for token in tokens:
            number = token[1:] if token[:1] in ("s", "S") else token
            number = number.lstrip("0") or "0"
            if number in dropped:
                continue  # source excluded by the topic's source rules
            if number not in labels:
                return match.group(0)  # unbekannte Referenz: Lauf unverändert lassen
            if number not in numbers:
                numbers.append(number)
        if not numbers:
            return ""
        return " ".join(
            "[[%s]](#src-%s)" % (n, n) for n in numbers
        )

    def replace_outside_code(segment):
        # Fussnoten am Satzende folgen dem Satzzeichen: `Aussage.[S1]`.
        # A "!" right before a link would turn it into Markdown image syntax.
        segment = _TERMINAL_SOURCE_ORDER_RE.sub(
            lambda match: re.sub(r"!$", r"\\!", match[2]) + match[1] if match[2] else match[0], segment
        )
        return SOURCE_RUN_RE.sub(
            lambda match: match[0] if segment[match.end():match.end() + 1] == "("
            else replace_run(match), segment,
        )

    # "[0, 1]" in a formula is notation, never a citation.
    def replace_outside_formulas(segment):
        pieces = []
        cursor = 0
        for start, end in formula_spans(segment):
            pieces.append(replace_outside_code(segment[cursor:start]))
            pieces.append(segment[start:end])
            cursor = end
        pieces.append(replace_outside_code(segment[cursor:]))
        return "".join(pieces)

    parts = _CODE_SEGMENT_RE.split(md_text)
    return "".join(
        part if index % 2 else replace_outside_formulas(part)
        for index, part in enumerate(parts)
    )


def _bare_brackets_to_display(text):
    def wrap(match):
        before, opening, body, closing = match.groups()
        if len(body) > 2000 or not _LATEX_COMMAND_RE.search(body):
            return match[0]
        return before + "\\[" + opening + body + closing + "\\]"

    return _BARE_DISPLAY_RE.sub(wrap, text)


def _preserve_math_delimiters(md_text):
    def protect_segment(segment):
        segment = _bare_brackets_to_display(segment)
        pieces = []
        cursor = 0
        for start, end in _math_spans(segment):
            pieces.append(_MATH_DELIMITER_RE.sub(r"\\\\\1", segment[cursor:start]))
            pieces.append(_MARKDOWN_PUNCTUATION_RE.sub(lambda char: "\\" + char[0], segment[start:end]))
            cursor = end
        pieces.append(_MATH_DELIMITER_RE.sub(r"\\\\\1", segment[cursor:]))
        return "".join(pieces)

    parts = _CODE_SEGMENT_RE.split(md_text)
    return "".join(
        part if index % 2 else protect_segment(part)
        for index, part in enumerate(parts)
    )


def render_public_markdown(md_text, sources=None, excluded_sources=None, site_links=None, source_pills=False, allowed_link=None):
    """Markdown → sanitisiertes HTML (sicher für `| safe` im Template).

    ``excluded_sources`` are sources removed by source rules: citations to
    them are dropped instead of showing as raw ``[S3]`` text. ``site_links``
    (``source_links.site_mentions``, Watch-Seiten) turns the first mention of a
    source's name into a link to it -- navigation, not a citation -- and gives
    every outbound link in the answer the same look: favicon, new tab.
    ``source_pills`` (shared Agent answers) shows links to the answer's
    sources as the app does: words, then the source's pill. ``allowed_link``
    gives the address a link may lead to, "" where only its words stay.
    """
    text = str(md_text or "")
    labels = _source_labels(sources)
    dropped = frozenset(_source_labels(excluded_sources)) - frozenset(labels)
    if labels or dropped:
        text = _link_source_tags(text, labels, dropped)
    text = _preserve_math_delimiters(text)
    tokens = _MD.parse(text)
    if source_pills:
        _pill_source_links(tokens, sources)
    _normalize_citation_links(tokens, sources)
    if allowed_link is not None:
        _drop_links(tokens, allowed_link)
    _mark_task_items(tokens)
    _neutralize_remote_images(tokens)
    _mark_code_blocks(tokens, text)
    if site_links is not None:
        _link_site_mentions(tokens, site_links)
    html = _MD.renderer.render(tokens, _MD.options, {})
    return nh3.clean(html, url_schemes=_URL_SCHEMES, link_rel=_LINK_REL, attributes=_ALLOWED_ATTRIBUTES,
                     tag_attribute_values=_CLASS_VALUES, attribute_filter=_same_origin_images_only)


# The classes a code block may keep. The page draws ```mermaid as a diagram
# and ```svg as a picture (diagram-render.js) and gives a block in one of
# these languages its syntax tones (code-highlight.js);
# app/core/answer_assets.py loads either script only for a page with such a
# block. The names are those highlight.js's common build knows, with their
# usual short forms.
CODE_LANGUAGES = frozenset("""
    bash c c++ cc console cpp cs csharp css diff go golang graphql h hpp html ini java javascript js json jsonc
    jsx kotlin kt less lua makefile markdown md objc objectivec patch perl php pl py python r rb rs ruby rust
    scss sh shell sql svg swift toml ts tsx typescript vb vbnet xml yaml yml zsh
""".split())
# The only other classes are the footnotes' (_footnote_definition).
_CLASS_VALUES = {
    "code": {"class": {"language-mermaid"} | {f"language-{name}" for name in CODE_LANGUAGES}},
    "p": {"class": {"md-footnote"}},
    "sup": {"class": {"md-footnote-ref", "md-footnote-label"}},
}

_SVG_ELEMENT_START = re.compile(r" {0,3}<svg[\s>]")
# No "<" outside quotes: a line of "<svg <svg <svg …" was otherwise read from
# each of them to its end.
_SVG_TAG = re.compile(r"""<(/?)svg\b(?:"[^"]*"|'[^']*'|[^'"<>])*?(/?)>""", re.IGNORECASE)


def _svg_closings(state):
    """{line: the line of the tag that closes an <svg> element whose count
    starts there}, for the whole text at once (_svg_element counts as
    below, line by line: depth up at <svg>, down at </svg>, closed at 0).
    Every line of a paragraph asks whether an element starts on it, and
    counting from each to the end of the text made a share page of unclosed
    "<svg>" lines take seconds per thousand lines."""
    cached = state.env.get("_svg_closings")
    if cached is not None and cached[0] is state.src:
        return cached[1]
    tag_lines, levels = [], [0]
    for number, text in enumerate(state.src.split("\n")):
        for tag in _SVG_TAG.finditer(text):
            tag_lines.append(number)
            levels.append(levels[-1] + (-1 if tag.group(1) else 0 if tag.group(2) else 1))
    # closes[i]: the first tag at or after tag i where the depth counted from
    # just before tag i is 0 or less (the next level at or below levels[i]).
    closes, waiting = [None] * len(tag_lines), []
    for index in range(len(levels) - 1, -1, -1):
        while waiting and levels[waiting[-1]] > levels[index]:
            waiting.pop()
        if index < len(tag_lines):
            closes[index] = waiting[-1] - 1 if waiting else None
        waiting.append(index)
    closings, line_count = {}, state.src.count("\n") + 1
    first = 0
    for line in range(line_count):
        while first < len(tag_lines) and tag_lines[first] < line:
            first += 1
        if first < len(tag_lines) and closes[first] is not None:
            closings[line] = tag_lines[closes[first]]
    state.env["_svg_closings"] = (state.src, closings)
    return closings


def _svg_element(state, start_line, end_line, silent):
    """An <svg> element standing in the text is the code block of a picture,
    as in the app (markdown-stream.js svgElement): from its line to the one
    with its matching </svg>, inner <svg> elements nested; words after
    </svg> on that line are the paragraph below it. Raw HTML stays text here
    (html=False), so without this the reader saw its markup. One the answer
    never closed stays that text."""
    if state.sCount[start_line] - state.blkIndent >= 4:
        return False
    start = state.bMarks[start_line] + state.tShift[start_line]
    # Its line break included: "<svg" may stand alone, its attributes below.
    if not _SVG_ELEMENT_START.match(state.src, start, state.eMarks[start_line] + 1):
        return False
    closing = _svg_closings(state).get(start_line)
    if closing is None or closing >= end_line:
        return False
    lines, depth = [], 0
    for line in range(start_line, closing + 1):
        # Indented as far as the line goes beyond the element's own start.
        text = state.getLines(line, line + 1, state.sCount[start_line], False)
        for tag in _SVG_TAG.finditer(text):
            depth += -1 if tag.group(1) else 0 if tag.group(2) else 1
            if depth <= 0:
                if not silent:
                    token = state.push("fence", "code", 0)
                    token.info, token.markup, token.map = "svg", "```", [start_line, line + 1]
                    token.content = "\n".join([*lines, text[:tag.end()]]) + "\n"
                    token.meta = {"svg_element": True}
                    after = text[tag.end():].strip()
                    if after:
                        state.push("paragraph_open", "p", 1).map = [line, line + 1]
                        inline = state.push("inline", "", 0)
                        inline.content, inline.map, inline.children = after, [line, line + 1], []
                        state.push("paragraph_close", "p", -1)
                    state.line = line + 1
                return True
        lines.append(text)
    return False


_MD.block.ruler.before("paragraph", "svg_element", _svg_element, {"alt": ["paragraph"]})

# Footnotes as in the app (markdown-stream.js ensureFootnotes): "[^1]" a
# raised number with the model's label, "[^1]: …" a quiet line of its own.
# Before "reference": there "[^1]: url" was a link definition and vanished.
_FOOTNOTE_LABEL = r"[^\]\s]{1,64}"
_FOOTNOTE_DEFINITION_RE = re.compile(rf"\[\^({_FOOTNOTE_LABEL})\]:[ \t]*")
_FOOTNOTE_REFERENCE_RE = re.compile(rf"\[\^({_FOOTNOTE_LABEL})\]")


def _footnote_definition(state, start_line, end_line, silent):
    if state.sCount[start_line] - state.blkIndent >= 4:
        return False
    start = state.bMarks[start_line] + state.tShift[start_line]
    match = _FOOTNOTE_DEFINITION_RE.match(state.src, start, state.eMarks[start_line])
    if not match:
        return False
    if silent:
        return True
    texts = [state.src[match.end():state.eMarks[start_line]].strip()]
    line = start_line + 1
    while line < end_line and not state.isEmpty(line) and state.sCount[line] - state.blkIndent >= 2:
        texts.append(state.src[state.bMarks[line] + state.tShift[line]:state.eMarks[line]].strip())
        line += 1
    opening = state.push("paragraph_open", "p", 1)
    opening.attrSet("class", "md-footnote")
    opening.map = [start_line, line]
    state.push("footnote_label", "", 0).meta = {"label": match[1]}
    inline = state.push("inline", "", 0)
    inline.content, inline.map, inline.children = "\n".join(text for text in texts if text), [start_line, line], []
    state.push("paragraph_close", "p", -1)
    state.line = line
    return True


def _footnote_ref(state, silent):
    match = _FOOTNOTE_REFERENCE_RE.match(state.src, state.pos, state.posMax)
    if not match:
        return False
    if not silent:
        state.push("footnote_ref", "", 0).meta = {"label": match[1]}
    state.pos = match.end()
    return True


def _render_footnote(css_class, after=""):
    # A plain-text render (markdown_to_plaintext) leaves the numbers out:
    # "65 %.1" in a search snippet reads as a different figure.
    def render(self, tokens, idx, options, env):
        if env.get("plain"):
            return ""
        return f'<sup class="{css_class}">{escape(tokens[idx].meta["label"])}</sup>{after}'
    return render


_MD.block.ruler.before("reference", "footnote_definition", _footnote_definition, {"alt": ["paragraph", "reference"]})
_MD.inline.ruler.before("link", "footnote_ref", _footnote_ref)
_MD.add_render_rule("footnote_label", _render_footnote("md-footnote-label", " "))
_MD.add_render_rule("footnote_ref", _render_footnote("md-footnote-ref"))


def _mark_code_blocks(tokens, text):
    """Only a block with its closing fence keeps its language, as in the app
    (markdown-stream.js fenceClosed): an answer cut off inside a ```mermaid
    block would be drawn half. A block in any other language than the ones
    above loses it, so its code carries no class. An ```xml block or one
    without a language whose code is an <svg> element is named "svg", as the
    app reads it; an <svg> element in the text is one already."""
    lines = text.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    for token in tokens:
        if token.type != "fence" or (token.meta or {}).get("svg_element"):
            continue
        first, after = token.map or (0, 0)
        # The fence's last line, without the marks of a quote or list around it.
        closing = re.sub(r"^[\s>]+", "", lines[after - 1]).strip() if first < after - 1 < len(lines) else ""
        closed = len(closing) >= len(token.markup) >= 3 and closing == token.markup[0] * len(closing)
        language = (token.info.split() or [""])[0].lower()
        if closed and language in {"", "xml"} and is_svg(token.content):
            language = "svg"
        token.info = language if closed and (language == "mermaid" or language in CODE_LANGUAGES) else ""


def _drop_links(tokens, allowed):
    for token in tokens:
        kept, dropped = [], []
        for child in token.children or ():
            if child.type == "link_open":
                href = allowed(child.attrGet("href"))
                dropped.append(not href)
                child.attrSet("href", href)
            closing = child.type == "link_close" and dropped
            if not (dropped.pop() if closing else child.type == "link_open" and dropped[-1]):
                kept.append(child)
        if token.children:
            token.children = kept


_PICTURE_REF = re.compile(r"^picture:[A-Za-z0-9_-]{1,64}$")


def _same_origin_image(src) -> bool:
    """A path on this site, the page's own favicons included; "//host" and
    "/\\host" name another host."""
    value = str(src or "").strip()
    return value.startswith("/") and not value.startswith(("//", "/\\"))


def _answer_image(src) -> bool:
    """A picture an answer may load, like isInlineImageSource in
    markdown-stream.js: a file of this site, its path read as the browser
    will (tabs and newlines dropped, "\\" as "/", "." and ".." resolved, also
    as %2e). Every other path is an endpoint that acts on the request."""
    value = re.sub(r"[\t\n\r]", "", str(src or "").strip()).replace("\\", "/")
    if not value.startswith("/") or value.startswith("//"):
        return False
    segments = []
    for segment in re.split(r"[?#]", value, maxsplit=1)[0].split("/")[1:]:
        dots = re.sub(r"%2e", ".", segment, flags=re.IGNORECASE)
        if dots == "..":
            if segments:
                segments.pop()
        elif dots != ".":
            segments.append(segment)
    return len(segments) > 1 and segments[0] == "static"


def _neutralize_remote_images(tokens):
    """An image of the answer that would load from elsewhere is the note the
    app shows instead (markdown-stream.js neutralizeRemoteMedia): loaded on a
    public page, a model's or an injected picture would tell its host who
    read the page, and when. A picture the agent placed
    in its answer (``picture:p2``, a file of the private chat the app shows
    there) leaves nothing, and a line of only those leaves no paragraph. A
    table cell of only those stays, empty: the row keeps its columns."""
    for position, token in enumerate(tokens):
        if token.type != "inline" or not token.children:
            continue
        pictures = [child.type == "image" and _PICTURE_REF.match(str(child.attrGet("src") or "").strip())
                    for child in token.children]
        if any(pictures):
            token.children = [child for child, picture in zip(token.children, pictures) if not picture]
            if all(child.type == "softbreak" or (child.type == "text" and not child.content.strip())
                   for child in token.children):
                token.children = []
                if (0 < position < len(tokens) - 1
                        and tokens[position - 1].type in {"paragraph_open", "heading_open"}):
                    tokens[position - 1].hidden = tokens[position + 1].hidden = True
        for index, child in enumerate(token.children):
            if child.type != "image" or _answer_image(child.attrGet("src")):
                continue
            src = str(child.attrGet("src") or "").strip()
            alt = " ".join(str(child.content or "").split())
            local = "" if re.match(r"^(?:https?:)?//", src, re.IGNORECASE) else " is-local-ref"
            note = Token("html_inline", "", 0)
            note.content = (f'<span class="blocked-remote-image{local}">'
                            f'{escape(f"[Image not loaded: {alt}]" if alt else "[External image not loaded]")}</span>')
            token.children[index] = note


def _same_origin_images_only(element, attribute, value):
    """nh3's last word: an image source off this site never reaches the page."""
    if element == "img" and attribute == "src" and not _same_origin_image(value):
        return None
    return value


_INLINE_TAGS = {"strong", "em", "code", "del", "s", "sub", "sup"}


def render_inline_markdown(md_text):
    """One line of a model's Markdown (a stance, a quote) as safe inline HTML,
    like renderInlineMarkdown in the app: "**Board**" is bold, not starred.
    Links, images and blocks are dropped to their text."""
    html = nh3.clean(_MD.renderInline(str(md_text or "")), tags=_INLINE_TAGS, attributes={}).strip()
    # A quote cut out of the middle of a bold run keeps one "**" without its
    # partner ("Dr. Reddemann**, CEO"): a mark, not text -- outside code.
    parts = re.split(r"(<code>.*?</code>)", html)
    return "".join(part if part.startswith("<code>") else part.replace("**", "") for part in parts)


# Die Site-Links tragen Klasse, Favicon und öffnen in neuem Tab. Modell-
# Markdown kann keine Attribute setzen (html=False), Klassen kommen nur von hier.
_ALLOWED_ATTRIBUTES = {
    **nh3.ALLOWED_ATTRIBUTES,
    "a": set(nh3.ALLOWED_ATTRIBUTES.get("a", set())) | {"class", "target"},
    "img": set(nh3.ALLOWED_ATTRIBUTES.get("img", set())) | {"class", "loading"},
    "li": set(nh3.ALLOWED_ATTRIBUTES.get("li", set())) | {"class"},
    "ul": set(nh3.ALLOWED_ATTRIBUTES.get("ul", set())) | {"class"},
    "span": set(nh3.ALLOWED_ATTRIBUTES.get("span", set())) | {"class", "role", "aria-label", "data-checked"},
}

_TASK_MARKER_RE = re.compile(r"\[([ xX])\][ \t]+")


def _mark_task_items(tokens):
    """Checklist items ("- [ ] item") show a box instead of their brackets,
    as in the app (markdown-stream.js); a public page cannot tick it."""
    lists = []
    for index, token in enumerate(tokens):
        if token.type in {"bullet_list_open", "ordered_list_open"}:
            lists.append(token)
        elif token.type in {"bullet_list_close", "ordered_list_close"} and lists:
            lists.pop()
        if token.type != "list_item_open" or index + 2 >= len(tokens):
            continue
        paragraph, inline = tokens[index + 1], tokens[index + 2]
        if paragraph.type != "paragraph_open" or inline.type != "inline" or not inline.children:
            continue
        first = inline.children[0]
        match = _TASK_MARKER_RE.match(first.content) if first.type == "text" else None
        # An item needs words after its box to be one.
        if not match or (match.end() == len(first.content) and len(inline.children) == 1):
            continue
        first.content = first.content[match.end():]
        checked = match[1] in "xX"
        box = Token("html_inline", "", 0)
        box.content = (
            f'<span class="md-task-box" role="img" aria-label="{"Done" if checked else "Open"}" '
            f'data-checked="{"true" if checked else "false"}"></span>'
        )
        inline.children.insert(0, box)
        token.attrSet("class", "md-task-item")
        if lists and lists[-1].type == "bullet_list_open":
            lists[-1].attrSet("class", "md-task-list")


def _favicon_token(domain):
    icon = Token("html_inline", "", 0)
    icon.content = (
        f'<img class="wp-ref-icon" src="/api/topics/favicon?d={quote(str(domain), safe=".-")}" '
        'alt="" width="14" height="14" loading="lazy">'
    )
    return icon


def _site_link_tokens(link):
    opening = Token("link_open", "a", 1)
    opening.attrs = {"href": link["url"], "class": "wp-ref", "target": "_blank"}
    label = Token("text", "", 0)
    label.content = link["name"]
    return [opening, _favicon_token(link["domain"]), label, Token("link_close", "a", -1)]


def _link_site_mentions(tokens, site_links):
    """Wege zu den Quellen im Fließtext.

    Ausgehende Links der Antwort bekommen Favicon, Stil und neuen Tab; die
    erste Nennung je Quelle (``site_links``) wird zum Link auf sie -- nur in
    Textknoten außerhalb von Links und Code. Der Wortlaut bleibt unverändert.
    """
    pending = [link for link in site_links if link.get("name") and link.get("url")]
    for token in tokens:
        if token.type != "inline" or not token.children:
            continue
        children, depth = [], 0
        for child in token.children:
            if child.type == "link_open":
                depth += 1
                href = str(child.attrGet("href") or "")
                domain = source_host(href)
                if href.startswith(("https://", "http://")) and domain and domain not in _INDIRECT_SOURCE_HOSTS:
                    child.attrSet("class", "wp-ref")
                    child.attrSet("target", "_blank")
                    children.extend((child, _favicon_token(domain)))
                    continue
            elif child.type == "link_close":
                depth = max(0, depth - 1)
            if child.type != "text" or depth or not pending:
                children.append(child)
                continue
            content = child.content
            while pending:
                hits = []
                for link in pending:
                    match = re.search(
                        r"(?<![\w.-])" + re.escape(link["name"]) + r"(?![\w-])", content,
                    )
                    if match:
                        hits.append((match.start(), match.end(), link))
                if not hits:
                    break
                start, end, link = min(hits, key=lambda hit: hit[0])
                if start:
                    before = Token("text", "", 0)
                    before.content = content[:start]
                    children.append(before)
                children.extend(_site_link_tokens(link))
                pending.remove(link)
                content = content[end:]
            if content:
                rest = Token("text", "", 0)
                rest.content = content
                children.append(rest)
        token.children = children


_PILL_POINT_RE = re.compile(r"([.!?]+)(?=\s|$)")
_PILL_GAP_RE = re.compile(r"[\s,;]*")


def _bare_host(label):
    value = str(label or "").strip().lower()
    return re.sub(r"/$", "", re.sub(r"^www\.", "", re.sub(r"^https?://", "", value)))


def _text_token(content):
    token = Token("text", "", 0)
    token.content = content
    return token


def _pill_html(href, host, label="", more=0):
    count = f'<span class="src-ref-more">+{more}</span>' if more else ""
    return (
        f'<a class="src-ref" href="{escape(href, quote=True)}" target="_blank">'
        f'<img class="src-ref-favicon site-icon" src="/api/topics/favicon?d={quote(host, safe=".-")}" '
        'alt="" width="14" height="14" loading="lazy">'
        f'<span class="src-ref-label">{escape(label or host)}</span>{count}</a>'
    )


def _pill_token(href, host, label=""):
    token = Token("html_inline", "", 0)
    token.meta = {"pill": (href, host, label), "more": 0}
    token.content = _pill_html(href, host, label)
    return token


_CITATION_MARK = chr(0xFFFC)  # one link or pill in the text of a line
_AFTER_CITATION_RE = re.compile(rf"(?:[\s,;]*{_CITATION_MARK})*[\s,;]*")
_CITED_SENTENCE_END_RE = re.compile(r"""[.!?:…]["'”“’»«)\]]*\s*$""")


def _flow_text(tokens):
    """The tokens of one line as text, every link or pill to a source in it
    as one mark."""
    parts, index = [], 0
    while index < len(tokens):
        token = tokens[index]
        if (token.meta or {}).get("pill"):
            parts.append(_CITATION_MARK)
        elif token.type == "link_open":
            close = index + 1
            while close < len(tokens) and tokens[close].type != "link_close":
                close += 1
            inner = tokens[index + 1:close]
            cited = (canonical_source_url(str(token.attrGet("href") or ""))
                     and not any(part.type == "image" for part in inner))
            parts.append(_CITATION_MARK if cited else "".join(part.content for part in inner))
            index = close
        elif token.type in {"text", "code_inline", "image"}:
            parts.append(token.content)
        elif token.type == "softbreak":
            parts.append(" ")
        index += 1
    return "".join(parts)


def _said_before_citations(line):
    """``line`` without the marks at its end, the blanks, commas and
    semicolons between them and the blanks before the first (sources.js
    saidBeforeCitations). Read once from the end: a pattern for that tail tried
    every split of the blanks between two marks wherever words followed the
    marks, twice the time per link (24 links held a share page 10 s)."""
    start = first = len(line)
    while start and (line[start - 1] in ",;" or line[start - 1] == _CITATION_MARK or line[start - 1].isspace()):
        start -= 1
        if line[start] == _CITATION_MARK:
            first = start
    if first == len(line):
        return line
    while first > start and line[first - 1].isspace():
        first -= 1
    return line[:first]


def _only_cites(before, after):
    """Links that only follow a finished sentence, to the end of their line
    ("... behind Kimi. [Artificial Analysis](url), [Trending Topics](url)"),
    name the sources of what was said and are part of no sentence (sources.js
    onlyCites). So do two or more links that are all their line holds. One
    link alone in its line keeps its words, and so does a link inside a
    sentence. ``before`` and ``after`` are the tokens on either side of the
    link; a hard break ends the line."""
    breaks = [index for index, token in enumerate(before) if token.type == "hardbreak"]
    line_before = _flow_text(before[breaks[-1] + 1:] if breaks else before)
    end = next((index for index, token in enumerate(after) if token.type == "hardbreak"), len(after))
    line_after = _flow_text(after[:end])
    if not _AFTER_CITATION_RE.fullmatch(line_after):
        return False
    said = _said_before_citations(line_before)
    if said.strip():
        return bool(_CITED_SENTENCE_END_RE.search(said))
    return _CITATION_MARK in line_before + line_after


def _pill_source_links(tokens, sources):
    """A shared Agent answer cites as the app does (sources.js
    linkifyAgentSources): a link to one of the answer's sources keeps its
    words as plain text and the source follows as a pill -- site icon and
    domain, after the point when the link ends a sentence. A link whose words
    are just its address or its domain becomes the pill. A link alone in
    brackets ("([WSJ](url))") is a citation: the brackets go, and the pill
    shows its words in place of the domain. So is a link that only follows
    its finished sentence or shares a line of only links (_only_cites).
    Pills that stand side by side (only spaces, commas or semicolons between)
    are one pill with "+N". Links to anything else stay links."""
    known = {}
    for source in sources or []:
        url = canonical_source_url(source.get("url"))
        if url and url not in known:
            known[url] = source
    if not known:
        return
    for token in tokens:
        if token.type != "inline" or not token.children:
            continue
        children, out, index = token.children, [], 0
        while index < len(children):
            child = children[index]
            close = index + 1
            while child.type == "link_open" and close < len(children) and children[close].type != "link_close":
                close += 1
            href = str(child.attrGet("href") or "") if child.type == "link_open" else ""
            source = known.get(canonical_source_url(href)) if href else None
            inner = children[index + 1:close]
            host = source_host(source.get("url"), source.get("title")) if source else ""
            if not host or close >= len(children) or any(part.type == "image" for part in inner):
                out.append(child)
                index += 1
                continue
            label = "".join(part.content for part in inner if part.type in {"text", "code_inline"}).strip()
            raw_url = canonical_source_url(label) == canonical_source_url(href)
            host_label = not raw_url and _bare_host(label) == host
            before = out[-1] if out and out[-1].type == "text" else None
            after = children[close + 1] if close + 1 < len(children) and children[close + 1].type == "text" else None
            bracketed = bool(before and after and before.content.endswith("(") and after.content.startswith(")"))
            named = not raw_url and not host_label
            cited = named and (bracketed or _only_cites(out, children[close + 1:]))
            if bracketed:
                before.content = re.sub(r"[ \t]*\($", "", before.content)
                after.content = after.content[1:]
            elif raw_url and before:
                before.content = before.content.rstrip(" \t")
            if named and not cited:
                out.extend(inner)
            # A domain that stands in the sentence itself keeps its place.
            point = _PILL_POINT_RE.match(after.content) if after and not (host_label and not bracketed) else None
            if point:
                out.append(_text_token(point[1]))
                after.content = after.content[len(point[1]):]
            out.append(_pill_token(href, host, " ".join(label.split()) if cited else ""))
            index = close + 1
        token.children = _merge_adjacent_pills(out)


def _merge_adjacent_pills(children):
    merged = []
    for child in children:
        if (child.meta or {}).get("pill"):
            gap = []
            while merged and merged[-1].type == "text" and _PILL_GAP_RE.fullmatch(merged[-1].content):
                gap.append(merged.pop())
            previous = merged[-1] if merged else None
            if previous is not None and (previous.meta or {}).get("pill"):
                previous.meta["more"] += 1
                previous.content = _pill_html(*previous.meta["pill"], more=previous.meta["more"])
                continue
            merged.extend(reversed(gap))
        merged.append(child)
    return merged


def _normalize_citation_links(tokens, sources, *, strip=False):
    """Normalize legacy source links without touching prose, code or destinations.

    Work on parsed links, not domain-looking words: a mention of GitHub or
    Glitchwire in an actual sentence must survive. Only short source labels,
    raw URL labels and already-numbered references are citation candidates.
    """
    known = {}
    for source in sources or []:
        match = re.fullmatch(r"S?(\d+)", str(source.get("id") or ""), re.I)
        if not match:
            continue
        number = str(int(match[1]))
        label = source_site_name(source.get("url"), source.get("title"))
        entry = (number, label)
        known.setdefault(str(source.get("url") or ""), entry)
        known["#src-" + number] = entry
    for token in tokens:
        children = token.children or []
        omitted = set()
        for index, child in enumerate(children[:-2]):
            if child.type != "link_open":
                continue
            href = child.attrGet("href") or ""
            entry = known.get(href)
            label, close = children[index + 1:index + 3]
            if not entry or label.type != "text" or close.type != "link_close":
                continue
            number, site = entry
            value = label.content.strip().lower()
            if href.startswith("#src-") or value in {
                site.lower(), (site + site).lower(), href.lower(),
                source_host(href), "s" + number, number, "[" + number + "]",
            }:
                child.attrSet("href", "#src-" + number)
                label.content = "[" + number + "]"
                if strip:
                    omitted.update((index, index + 1, index + 2))
        if omitted:
            token.children = [child for index, child in enumerate(children) if index not in omitted]


def markdown_to_plaintext(md_text, limit=None, sources=None):
    """Reiner Text (für Meta-Descriptions/Anrisse): rendert und strippt alle Tags.

    Quellen-Marker wie "[S1]" werden entfernt – in einem SEO-Snippet sind sie
    nur technisches Rauschen.
    """
    text = SOURCE_RUN_RE.sub("", quote_refs.strip(md_text))
    tokens = _MD.parse(text)
    _normalize_citation_links(tokens, sources, strip=True)
    html = _MD.renderer.render(tokens, _MD.options, {"plain": True})
    # nh3 leaves the entities of the rendered HTML ("AT&amp;T"); the templates
    # escape the text themselves.
    text = unescape(nh3.clean(html, tags=set()))
    text = re.sub(r"\s+", " ", text).strip()
    if limit is not None and len(text) > limit:
        text = text[: limit - 1].rstrip() + "…"
    return text


# Chat framing around an answer that is published as a page: an opening line
# that announces the answer ("Here's the current picture ...:"), a "Short
# answer" heading right after it, and a closing offer ("If you want, I can
# also ..."). On a page that is updated every week nobody can take the offer,
# and the opening line ended up as the page's search snippet.
_FRAMING_OPENER_RE = re.compile(
    r"^(?:here(?:'|’)s|here is|below is|based on)\b[^\n]*:\s*$", re.IGNORECASE
)
_FRAMING_HEADING_RE = re.compile(
    r"^(?:#{1,6}\s*)?\**\s*(?:short answer|short version|quick answer|tl;?\s?dr|in short)\s*\**:?\s*$",
    re.IGNORECASE,
)
_FRAMING_OFFER_RE = re.compile(
    r"^\W*(?:would you like|want me to|let me know|i can also|i could also)\b",
    re.IGNORECASE,
)
# "If you want ..." opens an offer ("If you want, I can also ...") as often as
# advice ("If you want the cheapest option, use X."): it only counts as
# framing with the offer itself in the same paragraph.
_FRAMING_CONDITIONAL_RE = re.compile(
    r"^\W*(?:if you(?:'|’)?d like|if you would like|if you want)\b", re.IGNORECASE
)
_OFFER_MARKER_RE = re.compile(
    r"\b(?:i can|i could|i(?:'|’)ll|i will|i(?:'|’)d be happy|let me|want me to)\b|\?\s*$",
    re.IGNORECASE,
)


def _is_offer(block: str) -> bool:
    if _FRAMING_OFFER_RE.match(block):
        return True
    return bool(_FRAMING_CONDITIONAL_RE.match(block) and _OFFER_MARKER_RE.search(block))


def strip_chat_framing(md_text) -> str:
    """The answer without the chat around it; the answer itself is untouched.

    Only whole paragraphs at the very start or end are dropped, and only when
    they are pure framing. Anything else stays as written.
    """
    blocks = re.split(r"\n\s*\n", str(md_text or "").strip())
    if len(blocks) > 1 and _FRAMING_OPENER_RE.match(blocks[0].strip()):
        blocks = blocks[1:]
    # The heading is its own paragraph or the first line of the answer's --
    # at the start, or right after a one-paragraph lead-in ("...: ## Short
    # answer", when-will-agi-arrive).
    for index in range(min(2, len(blocks))):
        first, _, rest = blocks[index].strip().partition("\n")
        if not _FRAMING_HEADING_RE.match(first.strip()):
            continue
        if rest.strip():
            blocks[index] = rest.strip()
        elif len(blocks) > 1:
            blocks = blocks[:index] + blocks[index + 1:]
        break
    while len(blocks) > 1 and _is_offer(blocks[-1].strip()):
        blocks = blocks[:-1]
    return "\n\n".join(blocks)


_SENTENCE_END_RE = re.compile(r"([.!?][”\"’')]?)\s")


def lead_sentences(md_text, limit=160, min_sentence=None) -> str:
    """The opening of an answer as plain text, cut at a sentence end if one
    fits: what a search snippet or a hub card shows of it. A sentence end
    counts from ``min_sentence`` characters on (default a third of the limit);
    a card prefers one short whole sentence to a longer cut one."""
    # Headings label a section; the snippet wants its first sentences.
    body = re.sub(r"^\s{0,3}#{1,6}\s.*$", "", strip_chat_framing(md_text), flags=re.MULTILINE)
    text = markdown_to_plaintext(body)
    if len(text) <= limit:
        return text
    cut = text[:limit]
    # A sentence ends at . ? or ! -- also inside a closing quote: “solved.”
    ends = [match.end(1) for match in _SENTENCE_END_RE.finditer(cut + " ")]
    end = ends[-1] if ends else -1
    if end >= (limit // 3 if min_sentence is None else min_sentence):
        return cut[:end]
    return cut[: limit - 1].rsplit(" ", 1)[0].rstrip(",;:") + "…"
