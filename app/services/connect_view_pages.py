"""What is different for a project of the user's own computer on the app host
(agent_app_proxy.py): it can stand in a frame of consens.io's page, that page
hears how it is doing, and a small script of ours comes along so that a part
of it can be pointed at (static/js/project-point.js, docs/connect.md
"Draufzeigen").
"""
from __future__ import annotations

import base64
import hashlib
import html
import json
import re
from functools import lru_cache
from pathlib import Path
from urllib.parse import urlsplit

from app.core import i18n
from app.services import agent_apps, connect_views
from app.services.connect_hub import hub
from app.services.connect_views import View

SCRIPT = Path(__file__).resolve().parents[2] / "static" / "js" / "project-point.js"
SCRIPT_PATH = "/__consens/point.js"
# A frame's cookies are a third party's to the browser. Marked so, each site
# that holds the frame has its own, and no browser counts them as tracking.
IN_A_FRAME = "SameSite=None; Partitioned"
# How much of a page may pass before its head has to be there.
HEAD_BYTES = 64 * 1024
# In the user's own folder nothing goes to an address they were not asked
# about, and a page can carry away what its server has read.
LIMITED = ("default-src 'self' data: blob: 'unsafe-inline' 'unsafe-eval'; connect-src 'self' data: blob: {sockets}; "
           "form-action 'self'; base-uri 'self'; object-src 'none'; webrtc 'block'")
# Up to the next "<" at most, so one pass over the page is enough.
_HEAD = re.compile(rb"<head(?:\s[^<>]*)?>", re.I)
# Without a head the browser makes one right behind these, or before the first other tag.
_DOCTYPE = re.compile(rb"\A(?:\xef\xbb\xbf)?\s*(?:<!--.*?-->\s*)*(?:<!doctype[^>]*>)?\s*(?:<html(?:\s[^>]*)?>)?", re.I | re.S)
_NONCE = re.compile(r"'nonce-([A-Za-z0-9+/_=-]{8,200})'")
_COOKIE_RULES = re.compile(rb"^\s*(?:samesite\s*=.*|secure|partitioned)\s*$", re.I)

PAGE = """<!doctype html>
<html lang="{lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>{title}</title>
<style>html{{color-scheme:light dark}}body{{margin:0;min-height:100vh;display:grid;place-items:center;
font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;background:Canvas;color:CanvasText}}
main{{max-width:28rem;padding:2rem}}h1{{font-size:1.125rem;font-weight:600;margin:0 0 .5rem}}
p{{margin:0;opacity:.72}}a{{color:inherit}}</style></head>
<body><main><h1>{title}</h1><p>{text}</p></main>{script}</body></html>"""


def _t(text: str, language: str, values=None) -> str:
    return i18n.t(text, language, values or {})


def _N(text: str) -> str:
    """Marks a text that ``_t`` gets later (scripts/i18n.py)."""
    return text


def _online(view: View):
    return lambda: hub.get(view.uid, view.device_id) is not None


async def stream(view: View, *, lasting: bool = False):
    return await connect_views.lines.open(view, _online(view), lasting=lasting)


# What stands there when a project does not show. The page around the frame
# says it in its own words, with a button; these are for a tab of its own.
_REASONS = {
    "offline": (503, _N("Your computer is not reachable"), _N("Once it is on and connected again, reload this page.")),
    "over": (410, _N("This view has ended"), _N("Open the project again from its chat.")),
    "ended": (503, _N("The project is not running"), _N("Start it again in its chat.")),
    "starting": (503, _N("The project is starting"), _N("Reload in a moment.")),
    "busy": (503, _N("The project does not answer"), _N("Too many requests at once. Reload in a moment.")),
    "much": (429, _N("Too much was loaded"), _N("This project has loaded more than fits in an hour. Try again later.")),
    "refused": (502, _N("The project does not answer"), _N("Reload in a moment. If it stays like this, start the project again in its chat.")),
}


def _respond(send, status, headers, body):
    async def run():
        await send({"type": "http.response.start", "status": status,
                    "headers": [*headers, (b"content-length", str(len(body)).encode())]})
        await send({"type": "http.response.body", "body": body})
    return run()


def _own_page(view: View, title: str, text: str, language: str, told: dict) -> tuple[list, bytes]:
    """A page of ours, ``text`` as HTML. In a frame it tells the page around it."""
    script, rule = "", "script-src 'none'"
    if view.site:
        say = f"top.postMessage({json.dumps({'consens': 'project', **told})}, {json.dumps(view.site)})".replace("<", "\\u003c")
        rule = f"script-src 'sha256-{_hash(say)}'"
        script = f"<script>{say}</script>"
    body = PAGE.format(lang=language, title=html.escape(title), text=text, script=script).encode("utf-8")
    return [(b"content-type", b"text/html; charset=utf-8"), (b"cache-control", b"private, no-store"),
            (b"x-robots-tag", b"noindex, nofollow"), (b"referrer-policy", b"no-referrer"), (b"x-content-type-options", b"nosniff"),
            (b"content-security-policy", f"default-src 'none'; style-src 'unsafe-inline'; {rule}; "
             f"frame-ancestors {_ancestors(view)}".encode())], body


def _hash(text: str) -> str:
    return base64.b64encode(hashlib.sha256(text.encode("utf-8")).digest()).decode("ascii")


async def refusal(scope, send, view: View, reason: str, language: str) -> None:
    reason, language = reason if reason in _REASONS else "refused", view.language or language
    status, title, text = _REASONS[reason]
    headers, body = _own_page(view, _t(title, language), html.escape(_t(text, language)), language, {"state": reason})
    await _respond(send, status, headers, b"" if scope.get("method") == "HEAD" else body)


async def without_cookie(scope, send, language: str) -> None:
    """A frame whose browser did not keep the session, or no longer has it.
    Whose it was is unknown, so the page around it hears just that, whoever it is."""
    title, text = _N("This link is no longer valid"), _N("Open the project again from its chat.")
    headers, body = _own_page(View("", "", "", "", "*"), _t(title, language), html.escape(_t(text, language)), language, {"state": "cookie"})
    await _respond(send, 403, headers, b"" if scope.get("method") == "HEAD" else body)


async def away(send, view: View, address: str, language: str) -> None:
    """The project leads to another address. The frame does not go there: what
    is shown in it would then no longer be the project."""
    language, link = view.language or language, html.escape(urlsplit(address).netloc)
    # A view that is locked in may not open windows either.
    if not view.limited:
        link = f'<a href="{html.escape(address)}" target="_blank" rel="noopener noreferrer">{link}</a>'
    text = html.escape(_t("This page leads to another address: {address}", language, {"address": "\0"})).replace("\0", link)
    headers, body = _own_page(view, _t("This leads out of the project", language), text, language, {"state": "away"})
    await _respond(send, 200, headers, body)


@lru_cache(maxsize=1)
def _script_source() -> str:
    return SCRIPT.read_text(encoding="utf-8")


async def script(send, view: View) -> None:
    body = _script_source().replace("__CONSENS_SITE__", view.site).encode("utf-8")
    await _respond(send, 200, [(b"content-type", b"text/javascript; charset=utf-8"), (b"cache-control", b"private, max-age=300"),
                               (b"x-content-type-options", b"nosniff")], body)


def _ancestors(view: View) -> str:
    # A project may frame pages of its own.
    return f"'self' {view.site}" if view.site else "'self'"


def _cookie(value: bytes, view: View) -> bytes:
    """A cookie of the project's. In a frame the browser would drop it unless
    it is marked like ours."""
    if not view.site:
        return value
    first, *rest = value.split(b";")
    kept = [part for part in rest if not _COOKIE_RULES.match(part)]
    return b";".join([first, *kept]) + b"; Secure; " + IN_A_FRAME.encode("ascii")


def _without_ancestors(value: bytes) -> bytes:
    kept = [part.strip() for part in value.split(b";") if part.strip() and not part.strip().lower().startswith(b"frame-ancestors")]
    return b"; ".join(kept)


def response_headers(headers, view: View):
    """Only what says who may show the page in a frame is ours to decide. Every
    other rule of the project's stays."""
    kept = []
    for name, value in headers:
        if name == b"x-frame-options":
            continue
        if name == b"content-security-policy":
            value = _without_ancestors(value)
            if not value:
                continue
        elif name == b"set-cookie":
            value = _cookie(value, view)
        kept.append((name, value))
    kept.append((b"content-security-policy", f"frame-ancestors {_ancestors(view)}".encode("ascii")))
    if view.limited:
        host = agent_apps.host()
        kept.append((b"content-security-policy", LIMITED.format(sockets=f"wss://{host} ws://{host}").encode("ascii")))
    return kept


class Page:
    """One answer of the project on its way into the frame. Into a page that is
    shown there goes one line for our script; it takes itself out again."""

    def __init__(self, view: View, scope):
        self.view = view
        headers = {name.lower(): value for name, value in scope.get("headers") or ()}
        self.whole = bool(view.site) and scope.get("method") == "GET" and (
            headers.get(b"sec-fetch-mode") == b"navigate" or (b"sec-fetch-mode" not in headers and b"text/html" in headers.get(b"accept", b"")))
        self.waiting: bytes | None = None
        self.tag = b""

    def leads_away(self, status: int, headers) -> str:
        """The other address a page in the frame would go to now, or ""."""
        if not self.whole or status not in (301, 302, 303, 307, 308):
            return ""
        target = next((value for name, value in headers if name == b"location"), b"").decode("latin-1")
        try:
            parts = urlsplit(target)
        except ValueError:
            return ""
        return target if parts.scheme in ("http", "https") and parts.netloc and parts.netloc.lower() != agent_apps.host() else ""

    def begin(self, status: int, headers):
        said = dict(headers)
        if not self.whole or not said.get(b"content-type", b"").lower().startswith(b"text/html") or b"content-encoding" in said or status in (204, 304):
            return headers
        self.waiting = b""
        # A page whose rules name its scripts one by one gets ours under the same name.
        nonce = next((found[1] for name, value in headers if name == b"content-security-policy"
                      and (found := _NONCE.search(value.decode("latin-1")))), "")
        self.tag = f'<script src="{SCRIPT_PATH}"{f" nonce={json.dumps(nonce)}" if nonce else ""}></script>'.encode("ascii")
        return [(name, value) for name, value in headers if name != b"content-length"]

    def add(self, data: bytes) -> bytes:
        if self.waiting is None:
            return data
        # Of what was searched before, only its last tag can still become one.
        start = max(0, self.waiting.rfind(b"<"))
        self.waiting += data
        found = _HEAD.search(self.waiting, start)
        if found is None and len(self.waiting) < HEAD_BYTES:
            return b""
        return self._put(found)

    def _put(self, found) -> bytes:
        text, self.waiting = self.waiting, None
        at = (found or _DOCTYPE.match(text)).end()
        return text[:at] + self.tag + text[at:]

    def rest(self) -> bytes:
        return self._put(_HEAD.search(self.waiting)) if self.waiting else b""
