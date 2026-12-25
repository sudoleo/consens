"""Sign-in details in the addresses of a text that becomes public.

An address may bring them before its host (``user:password@``), in its query
and behind its ``#``. ``strip`` takes them out of a text: the address stays
with "…" in their place, a Markdown link that carried them keeps its words and
"…". ``strip_address`` does it for an address on its own. A plain jump mark
(``#section``, ``#:~:text=``), a page of an app (``#/docs``) and a placeholder
(``YOUR_API_KEY``) are none and stay.

The browser draws its preview by the same rule (static/js/link-credentials.js).
SIGNS and the cases in tests/fixtures/link_credentials.json hold both together.
"""

from __future__ import annotations

import re

# Read by Python and JavaScript alike, so only what both understand. The names
# are matched in small letters with "_" between their words.
SIGNS = {
    "strong": r"token(?![si])|secret|passw|passphrase|api_?key|access_?key|private_?key|credential|signature|(?:^|[^a-z])(?:pass|pwd|pw|otp|jwt|sig|auth|bearer)(?:$|[^a-z])",
    "weak": r"(?:^|[^a-z])(?:key|code|session|sessionid|sid|ticket|state|nonce|hash|invite|magic)(?:$|[^a-z])",
    "door": r"(?:^|[^a-z])(?:token|auth|login|signin|reset|password|invite|invitation|verify|confirm|magic|activate|session)(?:$|[^a-z])",
    "behind": r"^(?=[^0-9]*[0-9])(?:[A-Za-z0-9]{16,}|[0-9A-Fa-f]{8}(?:-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12})$",
    "shape": r"eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}|(?:^|[^A-Za-z0-9])(?:gh[pousr]_[A-Za-z0-9]{20}|github_pat_[A-Za-z0-9]{10}|glpat-[A-Za-z0-9_-]{10}|xox[abprs]-[A-Za-z0-9]{8}|AKIA[A-Z0-9]{16}|AIza[A-Za-z0-9_-]{30}|ya29\.[A-Za-z0-9_-]{10}|[sr]k[-_](?:live|test|proj|ant|or)[-_][A-Za-z0-9_-]{10})",
    "opaque": r"(?:^|[^A-Za-z0-9])(?=[A-Za-z0-9]*[A-Z])(?=[A-Za-z0-9]*[a-z])(?=[A-Za-z0-9]*[0-9][A-Za-z]+[0-9])[A-Za-z0-9]{16}",
    "sample": r"^(?:[<{\[$%*…].*|\.{3}.*|x{3,}.*|(?:your|my|dein|mein)[-_a-z].*|[A-Z]+(?:_[A-Z]+)+|TOKEN|SECRET|PASSWORD|KEY|user|username|pass|password|passwort|secret|token|key|example|changeme|true|false|yes|no|none|null|[0-9]{1,5})$",
    "inner": r"//([^/\s@:]*):([^/\s@]+)@",
}
_STRONG, _WEAK, _DOOR, _BEHIND, _SHAPE, _OPAQUE, _SAMPLE, _INNER = (re.compile(sign) for sign in SIGNS.values())

_ESCAPED = re.compile(r"%([0-7][0-9A-Fa-f])")
_BACKSLASH = re.compile(r"\\(?=[!-/:-@\[-`{-~])")
_CAMEL = re.compile(r"([a-z0-9])(?=[A-Z])")
_PARTS = re.compile(r"[&;?#!,|\s]+")
_HOST = re.compile(r"(?:https?:[\\/]*|[A-Za-z][A-Za-z0-9+.-]*:[\\/]{2}|[\\/]{2})([^\\/?#]*)", re.IGNORECASE | re.ASCII)
_AT = re.compile(r"@|%(?:25)?40")
_TAIL = re.compile(r"[?#]|%(?:25)?(?:23|3[Ff])")
_HASH = re.compile(r"#|%(?:25)?23")

_TARGET = re.compile(r"\]\([ \t]*(<[^>\n]{0,2000}>|(?:[^\s()\\]|\\.|\([^\s()]*\)){1,2000})(?:[ \t]+(?:\"[^\"\n]{0,1000}\"|'[^'\n]{0,1000}'))?[ \t]*\)")
_DEFINED = re.compile(r"^( {0,3}\[[^\]\n]{1,1000}\]:[ \t]*<?)([^\s<>]+)", re.MULTILINE)
_ADDRESS = re.compile(r"[A-Za-z][A-Za-z0-9+.-]{0,30}://[^\s<>\"'`|]+")
_LOOSE = re.compile(r"(?:[?#]|%(?:25)?(?:23|3[Ff]))[^\s<>\"'`|]+")


def _decoded(part: str) -> str:
    for _ in range(2):
        part = _ESCAPED.sub(lambda found: chr(int(found[1], 16)), part)
    return _BACKSLASH.sub("", part)


def _secret(name: str, value: str) -> bool:
    if not value or _SAMPLE.search(value):
        return False
    name = _CAMEL.sub(r"\1_", name).lower()
    if _STRONG.search(name):
        return True
    return bool(_WEAK.search(name) and len(value) >= 16 and re.search("[0-9]", value) and re.search("[A-Za-z]", value))


def _carries(part: str, fragment: bool) -> bool:
    """Whether a query or, with ``fragment``, what stands behind the "#" signs somebody in."""
    plain = _decoded(part)
    inner = _INNER.search(plain)
    if _SHAPE.search(plain) or (inner and not _SAMPLE.search(inner[2])):
        return True
    for piece in _PARTS.split(plain):
        name, sign, value = piece.partition("=")
        if sign:
            if _secret(name.rsplit("/", 1)[-1], value):
                return True
        elif fragment:
            before = ""
            for step in piece.split("/"):
                if _OPAQUE.search(step) or (_DOOR.search(before) and _BEHIND.search(step)):
                    return True
                before = step.lower()
    return False


def _signs_in(fragment: str) -> bool:
    # The words of a text to jump to are words of a public page.
    mark, _, jump = fragment.partition(":~:")
    return _carries(mark, True) or any(
        bool(_SHAPE.search(_decoded(piece))) if piece.startswith("text=") else _carries(piece, True) for piece in jump.split("&"))


def _cut(address: str, mark: str) -> str:
    """The address without sign-in details, ``mark`` in the place of each."""
    host = _HOST.match(address)
    start = 0
    if host:
        places = list(_AT.finditer(host[1]))
        if places:
            who = _decoded(host[1][:places[-1].start()])
            _, sign, word = who.partition(":")
            if not _SAMPLE.search(word if sign else who) and (sign or address[:4].lower() == "http"):
                address = address[:host.start(1)] + (f"{mark}@" if mark else "") + address[host.start(1) + places[-1].end():]
                host = _HOST.match(address)
        start = host.end()
    tail = _TAIL.search(address, start)
    if not tail:
        return address
    at = _HASH.search(address, tail.start())
    middle = at.start() if at else len(address)
    query, fragment = address[tail.start():middle], address[middle:]
    if query and _carries(query, False):
        query = f"?{mark}" if mark else ""
    if fragment and _signs_in(fragment):
        fragment = f"#{mark}" if mark else ""
    return address[:tail.start()] + query + fragment


def strip_address(address: str) -> str:
    return _cut(address, "")


def strip_fragment(address: str) -> str:
    """Only what stands behind the "#", for a caller who turns away the rest."""
    at = _HASH.search(address)
    return address[:at.start()] if at and _signs_in(address[at.start():]) else address


def _within(text: str, pattern: re.Pattern, mark: str) -> str:
    def cut(found: re.Match) -> str:
        # What closes the sentence around it is no part of it.
        address = found[0].rstrip(".,;:!*_)]")
        return _cut(address, mark) + found[0][len(address):]
    return pattern.sub(cut, text)


def _opening(text: str, close: int, floor: int) -> int:
    """The "[" that belongs to the "]" at ``close``, on its line, or -1."""
    depth = 0
    for index in range(close, max(floor, close - 1000) - 1, -1):
        if text[index] == "\n":
            return -1
        depth += (text[index] == "]") - (text[index] == "[")
        if depth == 0:
            return index
    return -1


def _links(text: str, mark: str) -> str:
    written, done = "", 0
    for found in _TARGET.finditer(text):
        target = found[1][1:-1] if found[1].startswith("<") else found[1]
        if _cut(target, "") == target:
            continue
        start = _opening(text, found.start(), done)
        if start < 0:
            continue
        words = text[start + 1:found.start()]
        if start > done and text[start - 1] == "!":
            start -= 1
        written += text[done:start] + (f"{words} {mark}" if words.strip() else mark)
        done = found.end()
    return written + text[done:]


def strip(text: str, mark: str = "…") -> str:
    if not re.search(r"[?#@]|%(?:25)?(?:23|3[Ff]|40)", text):
        return text
    text = _links(text, mark)
    text = _DEFINED.sub(lambda found: found[1] + _cut(found[2], ""), text)
    return _within(_within(text, _ADDRESS, mark), _LOOSE, mark)


def strip_all(value, name: str = ""):
    """``strip`` for every text of a JSON-like value; a field that holds an
    address (``url``, ``source``) stays one."""
    if isinstance(value, str):
        return strip_address(value) if name in {"url", "source"} else strip(value)
    if isinstance(value, dict):
        return {key: strip_all(item, key) for key, item in value.items()}
    if isinstance(value, list):
        return [strip_all(item, name) for item in value]
    return value
