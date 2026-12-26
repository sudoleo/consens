"""Signing in to a user's MCP server: the authorization part of MCP 2026-07-28.

The server under the user's address names everything that follows: its
metadata, the sign-in service and that service's endpoints. All of it is
untrusted. Each address goes through ``mcp_client.send`` (public HTTPS only,
pinned IP), no answer is logged or shown, and tokens leave this module only
for ``mcp_connections`` to seal.
"""
from __future__ import annotations

import base64
import hashlib
import json
import re
import time
from urllib.parse import parse_qsl, quote_plus, urlencode, urljoin, urlsplit, urlunsplit

from app.core.site import SITE_URL
from app.services.mcp_client import (ADDRESS, INVALID, LARGE, UNREACHABLE, MCPError, Refused, Session, bounded, origin,
                                     send)

CALLBACK_PATH = "/agent/mcp/oauth/callback"
CLIENT_PATH = "/agent/mcp/oauth/client.json"
MAX_DOCUMENT = 128_000
REVOKE_SECONDS = 5
UNSUPPORTED = "This server’s sign-in doesn’t work with consens. If it offers a key, use that."
APPROVAL = "This service only accepts apps it has approved. If it offers a key, use that."
FAILED = "The sign-in didn’t work. Try again."
CANCELLED = "You didn’t finish signing in."

_METHODS = ("none", "client_secret_basic", "client_secret_post")


class Expired(MCPError):
    """The sign-in service no longer accepts this grant."""


def client_metadata():
    """The document our client ID points to. A sign-in service reads it to
    learn who asks and where it may send the person back."""
    return {"client_id": SITE_URL + CLIENT_PATH, **_client_fields(), "token_endpoint_auth_method": "none"}


def _client_fields():
    return {"client_name": "consens.io", "client_uri": SITE_URL, "logo_uri": SITE_URL + "/static/brand/logo-512.png",
            "policy_uri": SITE_URL + "/privacy", "tos_uri": SITE_URL + "/terms",
            "redirect_uris": [SITE_URL + CALLBACK_PATH], "application_type": "web",
            "grant_types": ["authorization_code", "refresh_token"], "response_types": ["code"]}


async def _json(transport, url, *, form=None, body=None, headers=None):
    """(status, object); an answer that is no JSON object is an empty one."""
    sending = {"data": form} if form is not None else {"json": body} if body is not None else {}
    # A POST carries a code, a token or a client secret: it follows no redirect.
    for _ in range(1 if sending else 4):
        response = await send(transport, "POST" if sending else "GET", url,
                              {"Accept": "application/json", **(headers or {})}, **sending)
        try:
            status = response.status_code
            if not sending and status in (301, 302, 303, 307, 308):
                url = urljoin(url, response.headers["location"])
                continue
            if response.headers.get("content-encoding", "identity") != "identity":
                raise MCPError(INVALID)
            raw = bytearray()
            async for chunk in response.aiter_raw():
                raw.extend(chunk)
                if len(raw) > MAX_DOCUMENT:
                    raise MCPError(LARGE)
        finally:
            await response.aclose()
        try:
            value = json.loads(raw)
        except ValueError:
            value = None
        return status, value if isinstance(value, dict) else {}
    raise MCPError(ADDRESS)


def challenge_fields(header):
    """The parameters of the Bearer challenge in a WWW-Authenticate header."""
    start = re.search(r"(?i)(?:^|,)\s*bearer(?=\s|$)", header)
    if not start:
        return {}
    fields = {}
    for name, quoted, plain in re.findall(r'([A-Za-z0-9_-]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^\s,"]+))',
                                          header[start.end():]):
        fields.setdefault(name.lower(), re.sub(r"\\(.)", r"\1", quoted) if quoted else plain)
    return fields


def scopes(value):
    """A space-separated scope as the RFC allows it, in order, each once."""
    names = value.split(" ") if isinstance(value, str) else value if isinstance(value, list) else []
    names = [n for n in names if isinstance(n, str) and re.fullmatch(r"[\x21\x23-\x5b\x5d-\x7e]+", n)]
    joined = " ".join(dict.fromkeys(names))
    return joined if len(joined) <= 4000 else ""


def _covers(resource, address):
    """Whether metadata for ``resource`` speaks for the user's address: the
    same origin, and the same path or one above it."""
    if not isinstance(resource, str) or origin(resource) != origin(address) or urlsplit(resource).query:
        return False
    own, asked = urlsplit(resource).path.rstrip("/"), urlsplit(address).path.rstrip("/")
    return asked == own or asked.startswith(own + "/")


async def _document(transport, urls, valid):
    down = False
    for url in dict.fromkeys(urls):
        status, value = await _json(transport, url)
        if status == 200 and valid(value):
            return value
        down = down or status >= 500 or status == 429
    if down:
        raise MCPError(UNREACHABLE)
    return None


def _issuer_documents(issuer):
    root, path = "https://" + urlsplit(issuer).netloc, urlsplit(issuer).path.rstrip("/")
    return [f"{root}/.well-known/oauth-authorization-server{path}", f"{root}/.well-known/openid-configuration{path}",
            f"{root}{path}/.well-known/openid-configuration"]


def _related(one, other):
    """Whether the hosts are the same or one lies under the other."""
    return one == other or one.endswith("." + other) or other.endswith("." + one)


def _login(issuer, data):
    """What the flow needs of the sign-in service's metadata, checked."""
    endpoints = {}
    for key, name in (("authorize", "authorization_endpoint"), ("token", "token_endpoint"),
                      ("register", "registration_endpoint"), ("revoke", "revocation_endpoint")):
        value = data.get(name)
        if value is None and key in {"register", "revoke"}:
            value = ""
        if not isinstance(value, str) or (value and not origin(value)):
            raise MCPError(UNSUPPORTED)
        endpoints[key] = value
    if not endpoints["authorize"] or not endpoints["token"]:
        raise MCPError(UNSUPPORTED)
    # Without the advertised S256 a code could be redeemed by whoever sees it.
    if "S256" not in (data.get("code_challenge_methods_supported") or []):
        raise MCPError(UNSUPPORTED)
    names_itself = data.get("authorization_response_iss_parameter_supported") is True
    if not names_itself and not _related(origin(endpoints["authorize"]), origin(issuer)):
        # A hostile service can name another one's sign-in page and collect
        # the code it returns. Where the answer won't say who sent it, the
        # page has to belong to the service itself. Where that page forwards
        # to cannot be seen from here: ``doubts`` leaves that to the person.
        raise MCPError(UNSUPPORTED)
    by_document = data.get("client_id_metadata_document_supported") is True
    if not by_document and not endpoints["register"]:
        raise MCPError(APPROVAL)
    methods = data.get("token_endpoint_auth_methods_supported")
    return {"issuer": issuer, "names_itself": names_itself, **endpoints,
            "documents": by_document,
            "methods": methods if isinstance(methods, list) else ["client_secret_basic"],
            "offline": "offline_access" in (data.get("scopes_supported") or [])}


async def _discover(transport, address, challenge):
    """How to sign in to this server, or None when it names no such way."""
    asked = challenge_fields(challenge)
    root, path = "https://" + urlsplit(address).netloc, urlsplit(address).path.rstrip("/")
    well_known = root + "/.well-known/oauth-protected-resource"
    named = asked.get("resource_metadata")
    about = await _document(transport, [named] if named else [well_known + path, well_known],
                            lambda data: "resource" in data)
    if about:
        if not _covers(about["resource"], address):
            raise MCPError(UNSUPPORTED)
        resource, issuers = about["resource"], about.get("authorization_servers")
    else:
        # Servers from before the metadata existed sign people in themselves.
        resource, issuers = root + path, None
    issuers = issuers if isinstance(issuers, list) and issuers else [root]
    for issuer in issuers[:3]:
        if not isinstance(issuer, str) or not origin(issuer) or urlsplit(issuer).query:
            continue
        data = await _document(transport, _issuer_documents(issuer), lambda data: data.get("issuer") == issuer)
        if data:
            login = _login(issuer, data)
            scope = scopes(asked.get("scope")) or scopes((about or {}).get("scopes_supported"))
            return {**login, "resource": resource, "scope": scope}
    if about:
        raise MCPError(UNSUPPORTED)
    return None


async def _named(work):
    try:
        return await work
    except ValueError as exc:
        # The user's own address was fine; one the server named is not.
        if str(exc) in {ADDRESS, "unsafe_url", "unsafe_address"}:
            raise MCPError(UNSUPPORTED) from None
        raise


def discover(address, challenge):
    return bounded(lambda transport: _named(_discover(transport, address, challenge)))


async def _register(transport, login):
    if login["documents"] and SITE_URL.startswith("https://"):
        return {"id": SITE_URL + CLIENT_PATH, "secret": "", "method": "none"}
    method = next((m for m in _METHODS if m in login["methods"]), None)
    if not login["register"] or not method:
        raise MCPError(APPROVAL)
    status, data = await _json(transport, login["register"], body={
        **_client_fields(), "token_endpoint_auth_method": method,
        **({"scope": login["scope"]} if login["scope"] else {})})
    if status >= 500 or status == 429:
        raise MCPError(UNREACHABLE)
    if status not in (200, 201):
        raise MCPError(APPROVAL)
    method = data.get("token_endpoint_auth_method", method)
    secret = data.get("client_secret") or ""
    if (not _opaque(data.get("client_id"), 2048) or method not in _METHODS
            or (method != "none" and not _opaque(secret, 4096))):
        raise MCPError(UNSUPPORTED)
    return {"id": data["client_id"], "secret": secret if method != "none" else "", "method": method}


def _opaque(value, limit):
    return isinstance(value, str) and bool(re.fullmatch(r"[ -~]+", value)) and len(value) <= limit


def prepare(address, scope=""):
    """Ask the server how to sign in and make us known to its sign-in
    service. ``scope`` adds what a tool was refused for."""
    async def work(transport):
        try:
            await Session(address, {"type": "none"}).hello(transport)
            challenge = ""
        except Refused as refused:
            challenge = refused.challenge
        login = await _named(_discover(transport, address, challenge))
        if not login:
            raise MCPError(UNSUPPORTED)
        wanted = scopes(" ".join(filter(None, (login["scope"], scope))))
        # Without it some services issue no refresh token.
        login["scope"] = scopes(wanted + " offline_access") if wanted and login["offline"] else wanted
        client = await _named(_register(transport, login))
        return {**{k: login[k] for k in ("issuer", "names_itself", "authorize", "token", "revoke", "resource", "scope")},
                "client": client}
    return bounded(work)


def doubts(login, address):
    """What only the person can judge before signing in, or None. ``foreign``:
    the page belongs to another host than the server that gets the access.
    ``unnamed``: a page it forwards to could answer without our noticing."""
    at, to = origin(login["authorize"]), origin(address)
    foreign, unnamed = not _related(at, to), not login["names_itself"]
    return {"at": at, "to": to, "foreign": foreign, "unnamed": unnamed} if foreign or unnamed else None


def authorization_url(login, state, verifier):
    parts = urlsplit(login["authorize"])
    digest = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")
    ours = {"response_type": "code", "client_id": login["client"]["id"], "redirect_uri": SITE_URL + CALLBACK_PATH,
            "state": state, "code_challenge": digest, "code_challenge_method": "S256", "resource": login["resource"],
            **({"scope": login["scope"]} if login["scope"] else {})}
    if "offline_access" in login["scope"].split():
        ours["prompt"] = "consent"
    # The endpoint may carry a query of its own, but never one of our fields.
    query = [(k, v) for k, v in parse_qsl(parts.query, keep_blank_values=True) if k not in ours]
    return urlunsplit((parts.scheme, parts.netloc, parts.path, urlencode([*query, *ours.items()]), ""))


def _identified(client, form):
    if client["method"] == "client_secret_basic":
        pair = quote_plus(client["id"]) + ":" + quote_plus(client["secret"])
        return form, {"Authorization": "Basic " + base64.b64encode(pair.encode()).decode()}
    extra = {"client_secret": client["secret"]} if client["method"] == "client_secret_post" else {}
    return {**form, "client_id": client["id"], **extra}, {}


async def _tokens(transport, login, form):
    form, headers = _identified(login["client"], {**form, "resource": login["resource"]})
    status, data = await _json(transport, login["token"], form=form, headers=headers)
    if data.get("error") in {"temporarily_unavailable", "server_error"}:
        raise MCPError(UNREACHABLE)
    if status in (400, 401) or (status in (200, 201) and "error" in data):
        raise Expired(FAILED)
    if status not in (200, 201):
        raise MCPError(UNREACHABLE)
    access, refresh = data.get("access_token"), data.get("refresh_token")
    # These go into a header and the store: nothing but visible ASCII.
    if (not isinstance(access, str) or not re.fullmatch(r"[!-~]{1,16384}", access)
            or str(data.get("token_type", "bearer")).lower() != "bearer"
            or (refresh is not None and not _opaque(refresh, 16_384))):
        raise MCPError(FAILED)
    try:
        seconds = min(int(data.get("expires_in") or 0), 10 * 365 * 86_400)
    except (TypeError, ValueError, OverflowError):
        seconds = 0
    return {"access": access, "refresh": refresh or "", "expires": int(time.time()) + seconds if seconds > 0 else 0,
            "advance": min(60, max(0, seconds // 2)),
            **({"scope": scopes(data["scope"])} if scopes(data.get("scope")) else {})}


def exchange(login, code, verifier):
    """Trade the code for this connection's credentials."""
    tokens = bounded(lambda transport: _tokens(transport, login, {
        "grant_type": "authorization_code", "code": code, "redirect_uri": SITE_URL + CALLBACK_PATH,
        "code_verifier": verifier}))
    return {"type": "oauth", **{k: login[k] for k in ("issuer", "token", "revoke", "client", "resource", "scope")}, **tokens}


def renew(auth):
    """New credentials for the same grant. ``Expired`` when only the person
    can bring it back; any other error leaves the old ones in place."""
    tokens = bounded(lambda transport: _tokens(transport, auth, {
        "grant_type": "refresh_token", "refresh_token": auth["refresh"]}))
    # A service that does not rotate the refresh token sends none.
    return {**auth, **tokens, "refresh": tokens["refresh"] or auth["refresh"]}


def revoke(auth):
    """End the grant at the sign-in service. True only if it said so."""
    token = auth["refresh"] or auth["access"]
    if not token or not auth["revoke"]:
        return False
    form, headers = _identified(auth["client"], {"token": token, "token_type_hint":
                                                 "refresh_token" if auth["refresh"] else "access_token"})

    async def work(transport):
        status, _ = await _json(transport, auth["revoke"], form=form, headers=headers)
        return status == 200
    try:
        return bounded(work, REVOKE_SECONDS)
    except MCPError:
        return False
