"""The page a provider's OAuth redirect lands on (Google, GitHub, a user's MCP server).

``page`` hands code and state to the window that started the connection
(or to the iPhone app's sign-in sheet, ``to_app``),
``finishing_page`` redeems them itself. The policy allows no script but
its own, so the i18n middleware passes it by (``OAUTH_CALLBACK_PATHS``) and
the page writes the reader's language itself.
"""

from __future__ import annotations

import html
import json
import secrets

from urllib.parse import urlencode

from fastapi import Request
from fastapi.responses import HTMLResponse, RedirectResponse

from app.core import i18n
from app.core.i18n_middleware import request_language


# The iPhone app's sign-in sheet (ios/Consens/WebSignIn.swift) ends at this
# scheme. Nothing registers it: outside that sheet it opens no app.
APP_SCHEME = "consens-sign-in"
# A ``state`` with it belongs to a sign-in the app started.
APP_STATE = "app."


def to_app(request: Request) -> RedirectResponse | None:
    """The answer for the app's sheet, None for a browser. The app's own web
    view holds the cookie, so only there can the answer be redeemed."""
    query = request.query_params
    if not query.get("state", "").startswith(APP_STATE):
        return None
    fields = {key: query[key] for key in ("state", "code", "iss", "error") if key in query}
    return RedirectResponse(f"{APP_SCHEME}://callback?{urlencode(fields)}", 302,
                            headers={"Cache-Control": "no-store", "Referrer-Policy": "no-referrer"})


def _t(text: str, language: str, service: str, *, context: str = "") -> str:
    return i18n.t(text, language, {"service": service}, context=context)


def page(request: Request, *, service: str, message: str) -> HTMLResponse | RedirectResponse:
    """``message`` is the ``type`` the opener listens for."""
    if answer := to_app(request):
        return answer
    language = request_language(request)
    nonce = secrets.token_urlsafe(24)
    title = _t("{service} connection", language, service, context="oauth callback")
    waiting = _t("Completing {service} connection…", language, service, context="oauth callback")
    words = {
        "done": _t("Return to Consens to finish connecting. You may close this window.", language, service),
        "orphan": _t("This window has no active Consens session. Return to Consens and connect {service} again.",
                     language, service, context="oauth callback"),
        "type": message,
    }
    # Inside <script>, "</" would end it early.
    data = json.dumps(words, ensure_ascii=False).replace("</", "<\\/")
    body = f"""<!doctype html><html lang="{language}"><meta charset="utf-8"><title>{html.escape(title)}</title>
<p id="status">{html.escape(waiting)}</p><script nonce="{nonce}">
const words = {data};
const params = new URLSearchParams(location.search);
history.replaceState(null, '', location.pathname);
if (window.opener) {{
  window.opener.postMessage({{type:words.type,code:params.get('code'),state:params.get('state'),error:params.get('error')}}, location.origin);
  document.getElementById('status').textContent=words.done;
}} else {{ document.getElementById('status').textContent=words.orphan; }}
</script></html>"""
    return HTMLResponse(body, headers={"Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
        "Content-Security-Policy": f"default-src 'none'; script-src 'nonce-{nonce}'; base-uri 'none'; frame-ancestors 'none'"})


def finishing_page(request: Request, *, finish: str) -> HTMLResponse:
    """For a service nobody here vetted: its page gets no handle on the app's
    window, so there is no opener to hand anything to. This page posts the
    answer to ``finish``, which knows the browser by its cookie, then closes
    or returns to the app. Nothing from the address is ever written into it.
    """
    language = request_language(request)
    nonce = secrets.token_urlsafe(24)
    words = {
        "finish": finish,
        "done": i18n.t("Connected. You can close this window.", language),
        "failed": i18n.t("The sign-in didn’t work. Try again.", language),
    }
    data = json.dumps(words, ensure_ascii=False).replace("</", "<\\/")
    title = html.escape(i18n.t("Sign in", language))
    waiting = html.escape(i18n.t("Finishing the sign-in…", language))
    back = html.escape(i18n.t("Back to consens", language))
    body = f"""<!doctype html><html lang="{language}"><meta charset="utf-8">
<meta name="viewport" content="width=device-width"><title>{title}</title>
<style nonce="{nonce}">:root {{ color-scheme: light dark }}
body {{ font: 16px/1.5 system-ui, sans-serif; margin: 30vh auto 0; max-width: 24em; padding: 0 24px; text-align: center }}
a {{ color: inherit }}</style>
<p id="status" role="status">{waiting}</p><p><a id="back" href="/app" hidden>{back}</a></p><script nonce="{nonce}">
const words = {data};
const params = new URLSearchParams(location.search);
history.replaceState(null, '', location.pathname);
const answer = {{}};
for (const key of ['state', 'code', 'iss', 'error']) if (params.has(key)) answer[key] = params.get(key);
(async () => {{
  let text = words.failed, mode = '';
  try {{
    const response = await fetch(words.finish, {{method: 'POST', credentials: 'same-origin',
      headers: {{'Content-Type': 'application/json'}}, body: JSON.stringify(answer)}});
    const result = await response.json();
    if (response.ok) {{ text = words.done; mode = result.mode; }}
    else if (typeof result.detail === 'string') text = result.detail;
  }} catch (_) {{ /* the sentence above says it */ }}
  document.getElementById('status').textContent = text;
  if (mode) try {{ new BroadcastChannel('consens-mcp').postMessage('signed-in'); }} catch (_) {{ /* the app also looks on focus */ }}
  if (mode === 'page') return location.replace('/app');
  document.getElementById('back').hidden = false;
  if (mode) window.close();
}})();
</script></html>"""
    return HTMLResponse(body, headers={"Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
        "Content-Security-Policy": f"default-src 'none'; script-src 'nonce-{nonce}'; style-src 'nonce-{nonce}'; "
                                   "connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"})
