"""Signing in to an MCP server, against a sign-in service of our own on the loopback.

The peer plays the MCP server (tools.example) and its sign-in service
(login.example). It checks what a strict service checks: PKCE, the redirect,
the resource, one use per code, and it ends a grant whose refresh token comes
twice. No provider is contacted and nothing is registered anywhere.
"""
import asyncio
import base64
from concurrent.futures import ThreadPoolExecutor
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import secrets
import threading
import time
from types import SimpleNamespace
from urllib.parse import parse_qs, parse_qsl, unquote_plus, urlencode, urlsplit

from cryptography.fernet import Fernet
from fastapi.testclient import TestClient
import pytest

from app.api.routers import agent_mcp as router
from app.core import background_tasks, security
from app.core.site import OAUTH_CALLBACK_PATHS, SITE_URL
from app.services import (
    account_deletion, agent_mcp, mcp_client, mcp_connections, mcp_oauth, persistence_guard, source_documents,
)
from app.services.account_deletion import FirestoreAccountDeletion
from app.services.mcp_client import MCPError
from app.services.mcp_connections import Connections
from test_agent_runs import AUTH, UID, api, store  # noqa: F401
from test_remote_mcp import event_response, tool

URL = "https://tools.example/mcp"
ISSUER = "https://login.example"
PRM = "https://tools.example/.well-known/oauth-protected-resource/mcp"
STUDIO = "https://studio.example/mcp"
HOSTS = {"studio.example", "tools.example", "login.example", "evil.example"}


class Service:
    def __init__(self):
        self.calls, self.paths, self.registrations, self.revoked = [], [], [], []
        self.grants, self.codes = {}, {}
        self.tools = [tool("list", read=True), tool("save")]
        self.open = False  # The MCP server asks nobody to sign in.
        self.challenge = f'Bearer realm="x, y", resource_metadata="{PRM}", scope="tasks:read"'
        self.about = {"resource": URL, "authorization_servers": [ISSUER], "scopes_supported": ["tasks:all"]}
        self.meta = {"issuer": ISSUER, "authorization_endpoint": ISSUER + "/authorize?tenant=1",
                     "token_endpoint": ISSUER + "/token", "registration_endpoint": ISSUER + "/register",
                     "revocation_endpoint": ISSUER + "/revoke", "code_challenge_methods_supported": ["S256"],
                     "token_endpoint_auth_methods_supported": ["none", "client_secret_basic", "client_secret_post"],
                     "client_id_metadata_document_supported": True, "scopes_supported": ["tasks:read", "offline_access"],
                     "authorization_response_iss_parameter_supported": True}
        self.lifetime, self.rotate, self.refreshable = 3600, True, True
        self.token_status = self.call_refusal = None
        self.before_token = lambda form: None
        self.redirects = {}
        self.lock = threading.Lock()

    # What the person's browser would do on the sign-in page.
    def approve(self, url, **changes):
        parts = urlsplit(url)
        assert parts.scheme == "https" and parts.hostname == "login.example" and parts.path == "/authorize"
        asked = dict(parse_qsl(parts.query))
        assert asked["response_type"] == "code" and asked["code_challenge_method"] == "S256"
        assert asked["redirect_uri"] == SITE_URL + mcp_oauth.CALLBACK_PATH and asked["tenant"] == "1"
        code = "code-" + secrets.token_hex(8)
        self.codes[code] = asked
        answer = {"code": code, "state": asked["state"], "iss": self.meta["issuer"], **changes}
        return {key: value for key, value in answer.items() if value is not None}

    def token(self, form, client):
        self.before_token(form)
        if self.token_status:
            return self.token_status, {"error": "invalid_grant" if self.token_status == 400 else "down"}
        with self.lock:
            if form["grant_type"] == "authorization_code":
                asked = self.codes.pop(form["code"], None)
                challenge = base64.urlsafe_b64encode(hashlib.sha256(form["code_verifier"].encode()).digest())
                if (not asked or asked["code_challenge"] != challenge.decode().rstrip("=")
                        or asked["redirect_uri"] != form["redirect_uri"] or asked["client_id"] != client
                        or asked["resource"] != form["resource"]):
                    return 400, {"error": "invalid_grant"}
                grant = SimpleNamespace(live=True, access="", refresh="", spent=set(), scope=asked.get("scope", ""),
                                        client=client, until=0)
                self.grants[secrets.token_hex(4)] = grant
            else:
                grant = next((g for g in self.grants.values()
                              if form["refresh_token"] in {g.refresh, *g.spent}), None)
                if not grant or not grant.live or form["refresh_token"] in grant.spent or client != grant.client:
                    if grant:
                        grant.live = False
                    return 400, {"error": "invalid_grant"}
                assert form["resource"] == self.about.get("resource", URL)
                if self.rotate:
                    grant.spent.add(grant.refresh)
            grant.access = "access-" + secrets.token_hex(8)
            grant.until = time.time() + (self.lifetime or 3600)
            answer = {"access_token": grant.access, "token_type": "Bearer", "scope": grant.scope}
            if self.lifetime:
                answer["expires_in"] = self.lifetime
            if self.refreshable and (self.rotate or form["grant_type"] == "authorization_code"):
                grant.refresh = answer["refresh_token"] = "refresh-" + secrets.token_hex(8)
            return 200, answer

    def admits(self, header):
        return self.open or any(header == "Bearer " + g.access and g.live and g.until > time.time()
                                for g in self.grants.values())

    def secrets(self):
        return [value for g in self.grants.values() for value in (g.access, g.refresh, *g.spent) if value]


@pytest.fixture
def peer(monkeypatch):
    service = Service()

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def answer(self, status, value=None, headers=()):
            raw = value if isinstance(value, bytes) else json.dumps(value).encode() if value is not None else b""
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(raw)))
            for key, item in headers:
                self.send_header(key, item)
            self.end_headers()
            self.wfile.write(raw)

        def url(self):
            return f"https://{self.headers['Host']}{self.path}"

        def do_GET(self):
            url = self.url()
            service.paths.append(url)
            assert "Authorization" not in self.headers
            if url in service.redirects:
                return self.answer(302, headers=[("Location", service.redirects[url])])
            if url == PRM.replace("tools.example", "studio.example"):
                return self.answer(200, {**service.about, "resource": STUDIO})
            if url == PRM and service.about:
                return self.answer(200, service.about)
            if url == ISSUER + "/.well-known/oauth-authorization-server" and service.meta:
                return self.answer(200, service.meta)
            self.answer(404, {})

        def do_POST(self):
            url = self.url()
            service.paths.append(url)
            raw = self.rfile.read(int(self.headers["Content-Length"]))
            if url in (URL, STUDIO):
                return self.rpc(json.loads(raw))
            if url in service.redirects:
                return self.answer(307, headers=[("Location", service.redirects[url])])
            if url == ISSUER + "/register":
                fields = json.loads(raw)
                service.registrations.append(fields)
                made = {"client_id": f"client {len(service.registrations)}"}
                if fields["token_endpoint_auth_method"] != "none":
                    made["client_secret"] = "s:cret"
                return self.answer(201, made)
            form = dict(parse_qsl(raw.decode()))
            client = form.get("client_id")
            if self.headers.get("Authorization"):
                client, secret = map(unquote_plus, base64.b64decode(self.headers["Authorization"][6:]).decode().split(":"))
                assert secret == "s:cret"
            if url == ISSUER + "/token":
                return self.answer(*service.token(form, client))
            if url == ISSUER + "/revoke":
                service.revoked.append(form["token"])
                for grant in service.grants.values():
                    if form["token"] in (grant.refresh, grant.access):
                        grant.live = False
                return self.answer(200)
            raise AssertionError(url)

        def rpc(self, rpc):
            header = self.headers.get("Authorization")
            service.calls.append((rpc["method"], header))
            if not service.admits(header):
                challenge = service.challenge
                if self.url() == STUDIO:
                    challenge = challenge.replace("tools.example", "studio.example")
                return self.answer(401, headers=[("WWW-Authenticate", challenge)] if challenge else ())
            if rpc["method"] == "notifications/initialized":
                return self.answer(202)
            if rpc["method"] == "initialize":
                result = {"protocolVersion": "2025-11-25", "capabilities": {"tools": {}}}
            elif rpc["method"] == "tools/list":
                result = {"tools": service.tools}
            else:
                if service.call_refusal:
                    return self.answer(service.call_refusal[0], headers=[("WWW-Authenticate", service.call_refusal[1])])
                result = {"content": [{"type": "text", "text": "saved"}]}
            self.answer(200, {"jsonrpc": "2.0", "id": rpc["id"], "result": result})

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    worker = threading.Thread(target=lambda: server.serve_forever(.01), daemon=True)
    worker.start()
    original = source_documents.pinned_target

    async def pin(url, *, lookups=None):
        parts = urlsplit(url)
        # Anything but the invented hosts meets the real check of the address.
        if parts.hostname not in HOSTS:
            return await original(url, lookups=lookups)
        query = "?" + parts.query if parts.query else ""
        return f"http://127.0.0.1:{server.server_port}{parts.path or '/'}{query}", parts.hostname, parts.hostname

    monkeypatch.setattr(source_documents, "pinned_target", pin)
    monkeypatch.setenv("MCP_TOKEN_KEYS", Fernet.generate_key().decode())
    yield service
    server.shutdown()
    server.server_close()
    worker.join()


@pytest.fixture
def web(api, peer, monkeypatch):
    client, store, _ = api
    monkeypatch.setattr(router, "db_firestore", store.db)
    client.app.include_router(router.router)
    # The cookie is Secure: the browser is on the site's own origin.
    browser = TestClient(client.app, base_url=SITE_URL, follow_redirects=False)
    return SimpleNamespace(client=browser, peer=peer, store=store, service=Connections(store.db, UID),
                           again=lambda: TestClient(client.app, base_url=SITE_URL, follow_redirects=False))


def start(web, **fields):
    response = web.client.post("/agent/mcp/oauth/start", headers=AUTH, json=fields or {"address": URL})
    assert response.status_code == 200, response.text
    return response.json()["url"]


def finish(web, answer, client=None, headers=None):
    return (client or web.client).post("/agent/mcp/oauth/finish", json=answer, headers=headers)


def connect(web, **fields):
    response = finish(web, web.peer.approve(start(web, **fields)))
    assert response.status_code == 200, response.text
    return response.json()["id"]


def grant(web):
    return list(web.peer.grants.values())[-1]


def auth_of(web, identifier):
    return web.service._open(web.service.get(identifier)["sealed"], identifier)["auth"]


def expire(web, identifier):
    server = web.service.get(identifier)
    private = web.service._open(server["sealed"], identifier)
    private["auth"]["expires"] = int(time.time()) - 5
    web.service.collection.document(identifier).set({**server, "sealed": web.service._seal(identifier, private)})


# ---- The flow ----------------------------------------------------------------

def test_the_address_alone_decides_between_nothing_a_key_and_a_sign_in(web):
    def add():
        response = web.client.post("/agent/mcp", headers=AUTH, json={"address": URL})
        assert response.status_code == 200, response.text
        return response.json()
    assert add() == {"needs": "sign_in"}
    assert not web.peer.registrations and not web.service.index()
    web.peer.challenge = web.peer.about = web.peer.meta = None
    assert add() == {"needs": "key"}
    web.peer.open = True
    assert add()["name"] == "Tools"
    assert add()["name"] == "Tools 2"


def test_sign_in_by_document_stores_sealed_tokens_and_calls_with_them(web, caplog):
    url = start(web)
    asked = dict(parse_qsl(urlsplit(url).query))
    assert asked["client_id"] == SITE_URL + mcp_oauth.CLIENT_PATH and asked["resource"] == URL
    # The challenge's scope wins over everything the metadata lists.
    assert asked["scope"] == "tasks:read offline_access"
    assert not web.peer.registrations
    response = finish(web, web.peer.approve(url))
    assert response.status_code == 200 and response.json()["mode"] == "window"
    identifier = response.json()["id"]
    assert not web.client.cookies
    current = web.client.get("/agent/mcp/" + identifier, headers=AUTH)
    assert current.json()["name"] == "Tools" and "sign_in" not in current.json()
    server = web.service.get(identifier)
    session = web.service.session(server)
    server = web.service.refresh(server, session)
    assert web.service.call(server, session, "save", {})["data"] == "saved"
    seen = str(web.store.db.documents) + caplog.text + response.text + current.text + json.dumps(web.service.index())
    for secret in web.peer.secrets():
        assert secret not in seen
    # Tokens go to the MCP server and nowhere else: the peer refuses a GET with one.
    assert {header for _, header in web.peer.calls if header} == {"Bearer " + grant(web).access}


def test_our_client_document_says_what_the_flow_uses(web):
    response = web.client.get(mcp_oauth.CLIENT_PATH)
    document = response.json()
    assert document["client_id"] == SITE_URL + mcp_oauth.CLIENT_PATH and response.status_code == 200
    assert document["redirect_uris"] == [SITE_URL + mcp_oauth.CALLBACK_PATH]
    assert document["token_endpoint_auth_method"] == "none" and "refresh_token" in document["grant_types"]


@pytest.mark.parametrize("methods,used", [(["none"], "none"), (["client_secret_basic"], "client_secret_basic"),
                                          (["client_secret_post"], "client_secret_post"), (None, "client_secret_basic")])
def test_registration_is_the_fallback_and_its_secret_authenticates_every_request(web, methods, used):
    web.peer.meta.update(client_id_metadata_document_supported=False, token_endpoint_auth_methods_supported=methods)
    if methods is None:
        del web.peer.meta["token_endpoint_auth_methods_supported"]
    identifier = connect(web)
    assert [(r["token_endpoint_auth_method"], r["application_type"]) for r in web.peer.registrations] == [(used, "web")]
    expire(web, identifier)
    web.service.session(web.service.get(identifier))
    assert grant(web).client == "client 1" and len(grant(web).spent) == 1
    assert "s:cret" not in str(web.store.db.documents)
    assert web.client.delete("/agent/mcp/" + identifier, headers=AUTH).json()["revoked"]


def test_metadata_is_found_without_a_hint_and_through_openid_discovery(web):
    web.peer.challenge = "Bearer"
    web.peer.redirects[ISSUER + "/.well-known/oauth-authorization-server"] = "https://login.example/nowhere"
    web.peer.redirects[ISSUER + "/.well-known/openid-configuration"] = "https://login.example/meta"
    web.peer.redirects["https://login.example/meta"] = "https://login.example/.well-known/oauth-authorization-server"
    assert web.client.post("/agent/mcp", headers=AUTH, json={"address": URL}).json() == {
        "needs": "key", "note": mcp_oauth.UNSUPPORTED}
    del web.peer.redirects[ISSUER + "/.well-known/oauth-authorization-server"]
    connect(web)
    assert PRM in web.peer.paths
    # With no scope in the challenge the metadata's list counts.
    assert grant(web).scope == "tasks:all offline_access"


def test_a_server_may_sign_people_in_itself_and_speak_for_its_whole_origin(web):
    web.peer.about["resource"] = "https://tools.example"
    connect(web)
    assert web.peer.grants and web.service.index()


# ---- What a hostile server or answer may not do --------------------------------

@pytest.mark.parametrize("change", [
    {"issuer": "https://honest.example"},
    {"issuer": ISSUER + "/"},
    {"code_challenge_methods_supported": None},
    {"code_challenge_methods_supported": ["plain"]},
    {"authorization_endpoint": "javascript:alert(1)"},
    {"authorization_endpoint": "http://login.example/authorize"},
    {"token_endpoint": "http://login.example/token"},
    {"token_endpoint": "https://login.example:8443/token"},
    {"revocation_endpoint": "https://user@login.example/revoke"},
    # A page of someone else's, by a service that won't say who answers.
    {"authorization_endpoint": "https://honest.example/authorize",
     "authorization_response_iss_parameter_supported": False},
])
def test_unsafe_metadata_is_refused_before_anyone_is_sent_anywhere(web, change):
    web.peer.meta.update(change)
    response = web.client.post("/agent/mcp/oauth/start", headers=AUTH, json={"address": URL})
    assert response.status_code == 422 and response.json()["detail"] == mcp_oauth.UNSUPPORTED
    assert not web.client.cookies and not web.peer.registrations


@pytest.mark.parametrize("place", ["hint", "hint redirect", "issuer", "metadata redirect", "register", "resource"])
def test_every_address_a_server_names_meets_the_same_public_address_check(web, place, monkeypatch):
    private = "https://169.254.169.254/latest"
    web.peer.meta["client_id_metadata_document_supported"] = False
    if place == "hint":
        web.peer.challenge = f'Bearer resource_metadata="{private}"'
    elif place == "hint redirect":
        web.peer.redirects[PRM] = private
    elif place == "issuer":
        web.peer.about["authorization_servers"] = [private]
    elif place == "metadata redirect":
        web.peer.redirects[ISSUER + "/.well-known/oauth-authorization-server"] = private
    elif place == "register":
        web.peer.meta["registration_endpoint"] = private
    else:
        web.peer.about["resource"] = "https://other.example/mcp"
    response = web.client.post("/agent/mcp/oauth/start", headers=AUTH, json={"address": URL})
    assert response.status_code == 422 and response.json()["detail"] == mcp_oauth.UNSUPPORTED


@pytest.mark.parametrize("endpoint", ["token", "revoke"])
def test_an_endpoint_that_turns_private_or_redirects_never_gets_a_secret(web, endpoint):
    elsewhere = "https://evil.example/collect"
    name = "token_endpoint" if endpoint == "token" else "revocation_endpoint"
    web.peer.redirects[web.peer.meta[name]] = elsewhere
    response = finish(web, web.peer.approve(start(web)))
    if endpoint == "token":
        assert response.status_code == 422
    else:
        identifier = response.json()["id"]
        assert web.client.delete("/agent/mcp/" + identifier, headers=AUTH).json() == {"removed": True, "revoked": False}
    assert elsewhere not in web.peer.paths
    web.peer.redirects.clear()
    web.peer.meta[name] = "https://127.0.0.1/collect"
    answer = web.peer.approve(start(web))
    if endpoint == "token":
        assert finish(web, answer).status_code == 422 and not web.service.index()


def test_oversized_documents_stop_the_sign_in(web, monkeypatch):
    monkeypatch.setattr(mcp_oauth, "MAX_DOCUMENT", 300)
    web.peer.about["padding"] = "x" * 400
    response = web.client.post("/agent/mcp/oauth/start", headers=AUTH, json={"address": URL})
    assert response.status_code == 422 and response.json()["detail"] == mcp_client.LARGE


@pytest.mark.parametrize("changes,promised,passes", [
    ({"iss": "https://evil.example"}, True, False), ({"iss": "https://evil.example"}, False, False),
    ({"iss": ISSUER + "/"}, True, False), ({"iss": ""}, False, False),
    ({"iss": None}, True, False), ({"iss": None}, False, True)])
def test_an_answer_from_another_service_never_reaches_the_token_endpoint(web, changes, promised, passes):
    web.peer.meta["authorization_response_iss_parameter_supported"] = promised
    response = finish(web, web.peer.approve(start(web), **changes))
    assert (response.status_code == 200) == passes
    assert (ISSUER + "/token" in web.peer.paths) == passes


def test_a_foreign_error_is_not_believed_and_a_real_one_stays_our_sentence(web):
    foreign = web.peer.approve(start(web), iss="https://evil.example", code=None, error="access_denied")
    assert finish(web, foreign).json()["detail"] == mcp_oauth.FAILED
    declined = web.peer.approve(start(web), code=None, error="access_denied")
    assert finish(web, declined).json()["detail"] == mcp_oauth.CANCELLED
    odd = web.peer.approve(start(web), code=None, error="<script>alert(1)</script>")
    assert finish(web, odd).json()["detail"] == mcp_oauth.FAILED
    assert not web.service.index()


def test_an_attempt_is_good_once_for_its_browser_its_account_and_ten_minutes(web, monkeypatch):
    answer = web.peer.approve(start(web))
    # Someone else's browser holds no cookie: nothing is used up by trying.
    stranger = finish(web, answer, client=web.again())
    assert stranger.status_code == 422 and stranger.json()["detail"] == mcp_connections.LATE
    other = finish(web, answer, headers={"Authorization": "Bearer someone"})
    assert other.status_code == 422
    fresh = web.peer.approve(start(web))
    kept = dict(web.client.cookies)
    assert finish(web, fresh).status_code == 200
    replay = web.again()
    for name, value in kept.items():
        replay.cookies.set(name, value)
    assert finish(web, fresh, client=replay).json()["detail"] == mcp_connections.LATE
    late = web.peer.approve(start(web))
    now = time.time
    monkeypatch.setattr(mcp_connections.time, "time", lambda: now() + mcp_connections.STATE_SECONDS + 1)
    assert finish(web, late).json()["detail"] == mcp_connections.LATE
    assert len(web.service.index()) == 1


def test_two_sign_ins_side_by_side_do_not_disturb_each_other(web):
    first, second = start(web, address=URL, name="One"), start(web, address=URL, name="Two")
    assert finish(web, web.peer.approve(first)).status_code == 200
    assert finish(web, web.peer.approve(second)).status_code == 200
    assert {s["name"] for s in web.service.index().values()} == {"One", "Two"}
    # A double click on the same answer connects once.
    third = web.peer.approve(start(web, address=URL, name="Three"))
    with ThreadPoolExecutor(2) as pool:
        codes = sorted(r.status_code for r in pool.map(lambda _: finish(web, third), range(2)))
    assert codes == [200, 422] and len(web.service.index()) == 3


@pytest.mark.parametrize("page,promised,expected", [
    (ISSUER, True, {"foreign": True, "unnamed": False}), (ISSUER, False, {"foreign": True, "unnamed": True}),
    ("https://login.tools.example", True, None), ("https://login.tools.example", False, {"foreign": False, "unnamed": True})])
def test_the_person_hears_who_gets_the_access_where_only_they_can_judge(page, promised, expected):
    asked = mcp_oauth.doubts({"authorize": page + "/authorize", "names_itself": promised}, "https://tools.example/mcp")
    hosts = {"at": urlsplit(page).hostname, "to": "tools.example"}
    assert asked == (expected and {**hosts, **expected})


def test_the_hosts_come_with_the_sign_in_page(web):
    started = web.client.post("/agent/mcp/oauth/start", headers=AUTH, json={"address": URL}).json()
    assert started["ask"] == {"at": "login.example", "to": urlsplit(URL).hostname, "foreign": True, "unnamed": False}


def test_signing_out_drops_the_open_sign_ins_of_this_browser_only(web):
    mine = [web.peer.approve(start(web, address=URL, name=name)) for name in ("One", "Two")]
    elsewhere = web.again()
    kept = elsewhere.post("/agent/mcp/oauth/start", headers=AUTH, json={"address": URL, "name": "Three"}).json()["url"]
    cookies = dict(web.client.cookies)
    web.client.cookies.set("consens_mcp_0000000000000000", "forged", path="/agent/mcp/oauth", domain=urlsplit(SITE_URL).hostname)
    assert web.client.delete("/agent/mcp/oauth").status_code == 200
    assert not dict(web.client.cookies)
    # A copy of the cookies is worth nothing either.
    copy = web.again()
    for name, value in cookies.items():
        copy.cookies.set(name, value)
    for answer in mine:
        assert finish(web, answer, client=copy).json()["detail"] == mcp_connections.LATE
    assert finish(web, web.peer.approve(kept), client=elsewhere).status_code == 200


def test_tokens_that_cannot_be_kept_are_given_back(web):
    url = start(web, address=URL, name="Studio")
    connect(web, address=URL, name="Studio")
    assert finish(web, web.peer.approve(url)).json()["detail"] == mcp_connections.NAME
    assert web.peer.revoked == [grant(web).refresh] and len(web.service.index()) == 1



def test_separate_browsers_keep_only_the_approved_service_and_its_attempt(web):
    def begin(browser, address):
        res = browser.post("/agent/mcp/oauth/start", headers=AUTH, json={"address": address})
        assert res.status_code == 200
        return res.json()

    other = web.again()
    first, second = begin(web.client, URL), begin(other, STUDIO)
    assert first["attempt"] != second["attempt"]
    result = finish(web, web.peer.approve(second["url"]), client=other)
    assert result.status_code == 200
    declined = finish(web, web.peer.approve(first["url"], code=None, error="access_denied"))
    assert declined.json()["detail"] == mcp_oauth.CANCELLED
    only, = web.client.get("/agent/mcp", headers=AUTH).json()["servers"]
    assert (only["host"], only["attempt"], only["id"]) == ("studio.example", second["attempt"], result.json()["id"])
    assert web.client.get("/agent/mcp", headers={"Authorization": "Bearer other"}).json()["servers"] == []


# ---- Staying signed in ---------------------------------------------------------


def due_query(web, monkeypatch):
    from test_memory_edit import GroupQuery

    db = web.store.db
    scans = []

    class DueQuery(GroupQuery):
        after = None

        def select(self, fields):
            assert fields == ["renew_at"]
            return self

        def start_after(self, snapshot):
            self.after = snapshot
            return self

        def stream(self):
            def order(snapshot):
                return snapshot.to_dict()["renew_at"], snapshot.reference.path

            scans.append(time.time())
            limit, self.max = self.max, None
            rows = sorted(super().stream(), key=order)
            if self.after:
                rows = [row for row in rows if order(row) > order(self.after)]
            return rows[:limit]

    monkeypatch.setattr(db, "collection_group", lambda name: DueQuery(db, name), raising=False)
    return scans


def due_clock(web, monkeypatch, identifier):
    db = web.store.db
    due_query(web, monkeypatch)
    due = web.service.get(identifier)["renew_at"]
    assert due == auth_of(web, identifier)["expires"] - 60
    assert mcp_connections.renew_due(db).due == 0
    monkeypatch.setattr(time, "time", lambda: due + 1)
    return db


def run_clock(web, monkeypatch, duration):
    scans = due_query(web, monkeypatch)
    now = start = time.time()
    monkeypatch.setattr(time, "time", lambda: now)
    monkeypatch.setattr(background_tasks, "_health", {})

    async def advance(event, seconds):
        nonlocal now
        assert 0 < seconds <= 300
        assert not event.is_set()
        now += seconds
        if now > start + duration:
            raise asyncio.CancelledError

    monkeypatch.setattr(mcp_connections, "_wait_for_renewal", advance)
    with pytest.raises(asyncio.CancelledError):
        asyncio.run(mcp_connections.renewal_loop(web.store.db))
    return [at - start for at in scans]


def test_empty_day_backs_off_to_one_query_per_five_minutes(web, monkeypatch):
    scans = run_clock(web, monkeypatch, 86_399)
    assert scans[:6] == [0, 20, 60, 140, 300, 600]
    assert len(scans) == 291


@pytest.mark.parametrize("sealed", [False, True])
def test_unreadable_page_retries_only_every_five_minutes(web, monkeypatch, sealed):
    now = int(time.time())
    monkeypatch.setattr(time, "time", lambda: now)
    data = {"renew_at": 1, **({"sealed": "unreadable"} if sealed else {})}
    collection = Connections(web.store.db, "broken").collection
    refs = [collection.document(f"{n:032x}") for n in range(10)]
    for ref in refs:
        ref.set(data)
    batches = []
    scan = mcp_connections.renew_due

    def observe(db, after):
        batch = scan(db, after)
        if batch.due:
            batches.append((time.time() - now, batch.due, batch.failures))
        return batch

    monkeypatch.setattr(mcp_connections, "renew_due", observe)
    scans = run_clock(web, monkeypatch, 3599)
    assert batches == [(at, 10, 10) for at in range(0, 3600, 300)]
    assert len(scans) <= 27
    for ref in refs:
        assert ref.get().to_dict() == {**data, "renew_at": now + 3600}


@pytest.mark.parametrize("deadline", [0, 450])
def test_unreadable_page_does_not_delay_a_healthy_deadline(web, monkeypatch, deadline):
    now = int(time.time())
    monkeypatch.setattr(time, "time", lambda: now)
    web.peer.lifetime = 510
    identifier = connect(web)
    if not deadline:
        now += 450
    collection = Connections(web.store.db, "broken").collection
    for n in range(10):
        collection.document(f"{n:032x}").set({"renew_at": 1, "sealed": "unreadable"})
    attempts = []
    web.peer.before_token = lambda form: attempts.append(time.time() - now)
    run_clock(web, monkeypatch, deadline)
    assert attempts == [deadline]
    assert web.service.get(identifier)["renew_at"] == now + deadline + 450
    if not deadline:
        health = background_tasks.task_health_snapshot()[mcp_connections.RENEWAL_TASK]
        assert health["state"] == "degraded"
        assert health["details"] == {"due": 11, "failures": 10}


def test_restoring_the_key_recovers_the_grant_at_the_retry_deadline(web, monkeypatch):
    identifier = connect(web)
    db = due_clock(web, monkeypatch, identifier)
    original = web.service.get(identifier)
    now = time.time()
    with monkeypatch.context() as missing:
        missing.setenv("MCP_TOKEN_KEYS", Fernet.generate_key().decode())
        assert mcp_connections.renew_due(db).failures == 1
        assert web.service.get(identifier) == {**original, "renew_at": now + 300}
        assert mcp_connections.renew_due(db).due == 0
    monkeypatch.setattr(time, "time", lambda: now + 300)
    assert mcp_connections.renew_due(db).failures == 0
    assert len(grant(web).spent) == 1


def test_retry_of_unreadable_claim_preserves_a_concurrent_sign_in(web, monkeypatch):
    from test_chat_history import FakeTransaction

    identifier = connect(web)
    db = web.store.db
    due_query(web, monkeypatch)
    ref = web.service.collection.document(identifier)
    fresh = web.service.get(identifier)
    ref.set({"renew_at": 1, "sealed": "unreadable"})
    run = db.run_transaction

    def conflict(operation):
        # Firestore discards the staged write and reruns the claim against
        # the winning sign-in, even though the query still saw the old one.
        tx = FakeTransaction(db)
        operation(tx)
        assert tx.writes_started
        ref.set(fresh)
        return run(operation)

    monkeypatch.setattr(db, "run_transaction", conflict)
    assert mcp_connections.renew_due(db).failures == 0
    assert web.service.get(identifier) == fresh
    assert not grant(web).spent


def test_one_second_grant_renews_on_use_and_at_most_twice_in_ten_idle_minutes(web, monkeypatch):
    now = int(time.time())
    monkeypatch.setattr(time, "time", lambda: now)
    web.peer.lifetime = 1
    identifier = connect(web)
    server = web.service.get(identifier)
    assert server["renew_at"] == now + 300
    now += 2
    assert web.service.session(server).auth["key"] == grant(web).access
    assert len(grant(web).spent) == 1
    assert web.service.get(identifier)["renew_at"] == now + 300
    attempts = []
    web.peer.before_token = lambda form: attempts.append(time.time() - now)
    run_clock(web, monkeypatch, 600)
    assert attempts == [300, 600]
    assert len(grant(web).spent) == 3


def test_active_rotation_during_slow_scan_keeps_the_next_idle_deadline(web, monkeypatch):
    start = now = int(time.time())
    monkeypatch.setattr(time, "time", lambda: now)
    identifier = connect(web)
    server = web.service.get(identifier)
    scans = due_query(web, monkeypatch)
    monkeypatch.setattr(background_tasks, "_health", {})
    scan = mcp_connections.renew_due

    def busy(db, after):
        nonlocal now
        batch = scan(db, after)
        if now == start + 300:
            # The active connection wasn't in this snapshot. Its provider
            # rejects the old token early and now issues shorter grants.
            web.peer.lifetime = 360
            grant(web).until = 0
            web.service.refresh(server, web.service.session(server))
            assert web.service.get(identifier)["renew_at"] == start + 600
            assert web.service.index()[identifier]["attempt"] == server["revision"]
            now += 80  # Other accounts keep the scan busy.
        return batch

    async def tick(event, seconds):
        nonlocal now
        if now >= start + 600:
            raise asyncio.CancelledError
        assert 0 < seconds <= 300
        now += seconds

    monkeypatch.setattr(mcp_connections, "renew_due", busy)
    monkeypatch.setattr(mcp_connections, "_wait_for_renewal", tick)
    with pytest.raises(asyncio.CancelledError):
        asyncio.run(mcp_connections.renewal_loop(web.store.db))
    assert scans[-1] == start + 600
    assert len(grant(web).spent) == 2
    assert web.service.get(identifier)["renew_at"] == start + 900
    assert "sign_in" not in web.service.index()[identifier]


def test_idle_worker_honors_upcoming_deadline_and_skips_broken_record(web, monkeypatch):
    now = int(time.time())
    monkeypatch.setattr(time, "time", lambda: now)
    web.peer.lifetime = 510
    identifier = connect(web)
    broken = Connections(web.store.db, "broken").collection.document("a" * 32)
    broken.set({"renew_at": now + 450, "sealed": "unreadable"})
    scans = run_clock(web, monkeypatch, 450)
    assert scans == [0, 20, 60, 140, 300, 450]
    assert len(grant(web).spent) == 1
    assert web.service.get(identifier)["renew_at"] == now + 900
    health = background_tasks.task_health_snapshot()[mcp_connections.RENEWAL_TASK]
    assert health["state"] == "degraded"
    assert health["details"] == {"due": 2, "failures": 1}


def test_deadline_passing_during_batch_cannot_spin_or_renew_early(web, monkeypatch):
    now = int(time.time())
    monkeypatch.setattr(time, "time", lambda: now)
    first = connect(web)
    web.peer.lifetime += 10
    second = connect(web)
    now = web.service.get(first)["renew_at"]
    assert web.service.get(second)["renew_at"] == now + 10
    scans = due_query(web, monkeypatch)
    monkeypatch.setattr(background_tasks, "_health", {})

    def slow_provider(form):
        nonlocal now
        now += 30

    async def tick(event, seconds):
        nonlocal now
        if len(scans) == 2:
            raise asyncio.CancelledError
        assert seconds == 20
        assert not grant(web).spent
        now += seconds

    web.peer.before_token = slow_provider
    monkeypatch.setattr(mcp_connections, "_wait_for_renewal", tick)
    with pytest.raises(asyncio.CancelledError):
        asyncio.run(mcp_connections.renewal_loop(web.store.db))
    assert scans[1] - scans[0] == 50
    assert [len(g.spent) for g in web.peer.grants.values()] == [1, 1]


def test_sign_in_and_reconnect_from_worker_thread_wake_idle_scan(web, monkeypatch):
    now = int(time.time())
    monkeypatch.setattr(time, "time", lambda: now)
    scans = due_query(web, monkeypatch)
    monkeypatch.setattr(background_tasks, "_health", {})
    wait = mcp_connections._wait_for_renewal
    identifier = None

    async def sign_in(event, seconds):
        nonlocal identifier, now
        assert not event.is_set()
        if len(scans) < 5:
            now += seconds
            return
        assert seconds == 300
        if identifier is None:
            identifier = await asyncio.to_thread(connect, web)
            grant(web).live = False
        elif not grant(web).live:
            server = web.service.get(identifier)
            with pytest.raises(MCPError, match="Sign in again"):
                await asyncio.to_thread(web.service.refresh, server, web.service.session(server))
            assert web.service.index()[identifier]["sign_in"] == "expired"
            assert web.service.get(identifier)["renew_at"] is None
            assert await asyncio.to_thread(connect, web, id=identifier) == identifier
        else:
            raise asyncio.CancelledError
        await asyncio.wait_for(wait(event, seconds), timeout=1)
        assert event.is_set()

    monkeypatch.setattr(mcp_connections, "_wait_for_renewal", sign_in)
    with pytest.raises(asyncio.CancelledError):
        asyncio.run(mcp_connections.renewal_loop(web.store.db))
    assert scans[-3:] == [now, now, now]
    assert "sign_in" not in web.service.index()[identifier]
    assert web.service.get(identifier)["renew_at"] == now + 3540
    assert mcp_connections._renewal_waiter is None


def test_idle_refresh_and_revocation_keep_chat_choices_and_permissions(web, monkeypatch):
    identifier = connect(web)
    saved = json.loads(web.service.get(identifier)["catalog"])["save"]
    web.service.change(identifier, tool="save", right="off", digest=saved["hash"])
    chat = web.store.create_chat(UID, execution_mode="agent", mcp_servers=[identifier])["id"]
    other = web.store.create_chat(UID, execution_mode="agent", mcp_servers=[])["id"]
    db = due_clock(web, monkeypatch, identifier)
    web.peer.calls.clear()
    assert mcp_connections.renew_due(db).due == 1
    assert mcp_connections.renew_due(db).due == 0
    assert not web.peer.calls and len(grant(web).spent) == 1
    assert auth_of(web, identifier)["refresh"] == grant(web).refresh
    due_clock(web, monkeypatch, identifier)
    grant(web).live = False
    assert mcp_connections.renew_due(db).due == 1
    assert mcp_connections.renew_due(db).due == 0
    assert web.service.index()[identifier]["sign_in"] == "expired"
    assert connect(web, id=identifier) == identifier
    assert json.loads(web.service.get(identifier)["catalog"])["save"]["right"] == "off"
    assert web.service.chat(chat) == [identifier] and web.service.chat(other) == []


@pytest.mark.parametrize("remove", [False, True])
def test_cancelled_waiter_and_parallel_call_share_one_renewal(web, monkeypatch, remove):
    identifier = connect(web)
    db = due_clock(web, monkeypatch, identifier)
    server = web.service.get(identifier)
    started, waiting, release, completed = (threading.Event() for _ in range(4))

    def pause(form):
        started.set()
        assert release.wait(5)

    def checking(store):
        try:
            store.session(server)
        finally:
            completed.set()

    def call():
        store = Connections(db, UID)
        transaction = store.store._transaction

        def observe(operation):
            result = transaction(operation)
            if operation.__name__ == "claim" and result == (None, None):
                waiting.set()
            return result
        store.store._transaction = observe
        return store.call(server, store.session(server), "save", {})

    async def race():
        pending = asyncio.create_task(router.remote(None, checking, manage=True, uid=UID))
        try:
            assert await asyncio.to_thread(started.wait, 5)
            other = asyncio.create_task(asyncio.to_thread(call))
            assert await asyncio.to_thread(waiting.wait, 5)
            assert mcp_connections.renew_due(db).due == 0
            pending.cancel()
            with pytest.raises(asyncio.CancelledError):
                await pending
            if remove:
                await asyncio.to_thread(web.service.remove, identifier)
        finally:
            release.set()
        assert await asyncio.to_thread(completed.wait, 5)
        if remove:
            with pytest.raises(MCPError, match="no longer connected"):
                await other
        else:
            assert (await other)["data"] == "saved"

    web.peer.paths.clear()
    web.peer.before_token = pause
    asyncio.run(race())
    assert web.peer.paths.count(ISSUER + "/token") == 1
    assert sum(method == "tools/call" for method, _ in web.peer.calls) == (0 if remove else 1)
    if remove:
        assert not web.service.index() and not grant(web).live
    else:
        assert grant(web).live and grant(web).refresh == auth_of(web, identifier)["refresh"]


def test_disconnect_after_rotation_before_saving_revokes_the_new_grant(web, monkeypatch):
    identifier = connect(web)
    db = due_clock(web, monkeypatch, identifier)
    rotate = mcp_oauth.renew

    def disconnect(auth):
        updated = rotate(auth)
        web.service.remove(identifier)
        return updated

    monkeypatch.setattr(mcp_oauth, "renew", disconnect)
    assert mcp_connections.renew_due(db).due == 1
    assert not grant(web).live and grant(web).refresh in web.peer.revoked
    assert not web.service.index() and mcp_connections.renew_due(db).due == 0


def test_account_deleted_while_background_rotation_is_returning(web, monkeypatch):
    identifier = connect(web)
    start(web)
    old = grant(web).refresh
    db = due_clock(web, monkeypatch, identifier)
    monkeypatch.setattr(security, "_auth_tombstone_cache", {})
    monkeypatch.setattr(account_deletion.auth, "revoke_refresh_tokens", lambda uid: None)
    monkeypatch.setattr(account_deletion.auth, "delete_user", lambda uid: None)
    deletion = FirestoreAccountDeletion(db)
    rotated, release = threading.Event(), threading.Event()
    rotate = mcp_oauth.renew

    def pause(auth):
        updated = rotate(auth)
        rotated.set()
        assert release.wait(5)
        return updated

    monkeypatch.setattr(mcp_oauth, "renew", pause)
    with ThreadPoolExecutor(max_workers=1) as pool:
        running = pool.submit(mcp_connections.renew_due, db)
        try:
            assert rotated.wait(5)
            deletion.start(UID)
            with pytest.raises(persistence_guard.AccountDeletionInProgress):
                web.service.session(web.service.get(identifier))
            assert deletion.cleanup_uid(UID) == []
            assert web.peer.revoked == [old]
            db.write_log.clear()
        finally:
            release.set()
        running.result()
    assert not db.write_log and not grant(web).live
    assert web.peer.revoked == [old, grant(web).refresh]
    assert not web.service.index() and not list(web.service.states.stream())
    assert deletion._job_ref(UID).get().to_dict()["status"] == "completed"


def test_missing_renewal_index_degrades_only_background_until_ready(web, monkeypatch):
    from google.api_core.exceptions import FailedPrecondition
    from test_memory_edit import GroupQuery

    identifier = connect(web)
    db = due_clock(web, monkeypatch, identifier)
    original = GroupQuery.stream
    health = []
    monkeypatch.setattr(background_tasks, "_health", {})

    def missing(query):
        raise FailedPrecondition("The query requires a COLLECTION_GROUP_ASC index. Private URL")

    async def tick(event, seconds):
        if not health:
            assert seconds == 20
        health.append(background_tasks.task_health_snapshot()[mcp_connections.RENEWAL_TASK])
        if len(health) == 2:
            raise asyncio.CancelledError
        assert not grant(web).spent
        server = web.service.get(identifier)
        await asyncio.to_thread(web.service.session, server)
        monkeypatch.setattr(GroupQuery, "stream", original)

    monkeypatch.setattr(GroupQuery, "stream", missing)
    monkeypatch.setattr(mcp_connections, "_wait_for_renewal", tick)
    with pytest.raises(asyncio.CancelledError):
        asyncio.run(mcp_connections.renewal_loop(db))
    failed, recovered = health
    assert failed["state"] == "degraded" and "renew_at" in str(failed["details"])
    assert "Private URL" not in str(failed)
    assert recovered["state"] == "running" and recovered["consecutive_failures"] == 0
    assert len(grant(web).spent) == 1


def test_unrelated_firestore_failure_still_reaches_the_supervisor(web, monkeypatch):
    from google.api_core.exceptions import FailedPrecondition
    from test_memory_edit import GroupQuery

    db = due_clock(web, monkeypatch, connect(web))

    def fail(query):
        raise FailedPrecondition("database unavailable")

    monkeypatch.setattr(GroupQuery, "stream", fail)
    with pytest.raises(FailedPrecondition):
        mcp_connections.renew_due(db)
    assert not grant(web).spent


def test_pending_deletions_cannot_starve_other_accounts(web, monkeypatch):
    identifier = connect(web)
    db = due_clock(web, monkeypatch, identifier)
    fence = persistence_guard.deletion_ref(db, "blocked")
    fence.set({"status": "pending"})
    for n in range(10):
        Connections(db, "blocked").collection.document(f"{n:032x}").set({"renew_at": 1})
    ticks = []

    async def tick(event, seconds):
        if not ticks:
            assert seconds == 20
        ticks.append(background_tasks.task_health_snapshot()[mcp_connections.RENEWAL_TASK]["details"]["due"])
        if len(ticks) == 2:
            raise asyncio.CancelledError

    monkeypatch.setattr(background_tasks, "_health", {})
    monkeypatch.setattr(mcp_connections, "_wait_for_renewal", tick)
    with pytest.raises(asyncio.CancelledError):
        asyncio.run(mcp_connections.renewal_loop(db))
    assert ticks == [10, 1]
    assert len(grant(web).spent) == 1


@pytest.mark.parametrize("first", [True, False])
def test_agent_route_binds_legacy_sign_in_before_the_model_request(api, web, monkeypatch, first):
    from test_agent_first_request import opening

    client, db_store, calls = api
    key = connect(web)
    revision = web.service.get(key)["revision"]
    index = web.service.index()
    del index[key]["attempt"]
    web.service.control.set({"servers": index})
    if first:
        body = opening(client)
        body["new_chat"]["mcp_servers"] = [key]
    else:
        chat = db_store.create_chat(UID, execution_mode="agent", mcp_servers=[key])["id"]
        body = {"chat_id": chat, "question": "Hello", "client_request_id": "mcp1", "bookmark_id": "mcp"}
    seen = []
    init = agent_mcp.RemoteTools.__init__

    def observe(self, loop, servers):
        seen.append((len(calls), servers["Tools"].get("attempt")))
        init(self, loop, servers)

    monkeypatch.setattr(agent_mcp.RemoteTools, "__init__", observe)
    response = client.post("/agent", json=body, headers=AUTH)
    assert response.status_code == 200, response.text
    assert seen == [(0, revision)] and calls
    assert "attempt" not in web.service.index()[key]


@pytest.mark.parametrize("legacy", [False, True])
def test_a_turn_keeps_its_grant_across_renewal_but_never_changes_sign_in(web, monkeypatch, legacy):
    identifier = connect(web)
    if legacy:
        index = web.service.index()
        del index[identifier]["attempt"]
        web.service.control.set({"servers": index})
    chat = web.store.create_chat(UID, execution_mode="agent", mcp_servers=[identifier])["id"]
    loop = SimpleNamespace(store=web.store, uid=UID, chat_id=chat)
    selected = web.service.turn_index([identifier])
    tools = agent_mcp.RemoteTools(loop, agent_mcp.enabled(selected, [identifier]))
    args = agent_mcp.Describe(server="Tools")
    db = due_clock(web, monkeypatch, identifier)
    assert mcp_connections.renew_due(db).due == 1
    assert tools.describe(args, cancellation=None)["tools"] == ["list", "save"]
    connect(web, id=identifier)
    with pytest.raises(MCPError, match="changed"):
        tools.describe(args, cancellation=None)


def test_matching_access_text_cannot_spend_a_second_refresh_token(web, monkeypatch):
    identifier = connect(web)
    old = web.service.session(web.service.get(identifier))
    db = due_clock(web, monkeypatch, identifier)
    server = web.service.get(identifier)
    rotate = mcp_oauth.renew

    def keep_access(auth):
        updated = rotate(auth)
        grant(web).access = updated["access"] = auth["access"]
        return updated

    monkeypatch.setattr(mcp_oauth, "renew", keep_access)
    assert mcp_connections.renew_due(db).due == 1
    assert web.service.session(server).auth["key"] == grant(web).access
    assert len(grant(web).spent) == 1
    web.service._flag(identifier, old.auth, "expired")
    assert "sign_in" not in web.service.index()[identifier]


def test_failing_background_renewal_backs_off_without_blocking_a_foreground_retry(web, monkeypatch):
    identifier = connect(web)
    db = due_clock(web, monkeypatch, identifier)
    web.peer.token_status = 503
    assert mcp_connections.renew_due(db).due == 1
    assert mcp_connections.renew_due(db).due == 0
    assert "sign_in" not in web.service.index()[identifier]
    web.peer.token_status = None
    assert web.service.session(web.service.get(identifier)).auth["key"] == grant(web).access
    assert len(grant(web).spent) == 1


def test_late_failure_cannot_release_another_grants_lease(web, monkeypatch):
    identifier = connect(web)
    expire(web, identifier)
    server = web.service.get(identifier)

    def late(auth):
        connect(web, id=identifier)
        web.service.collection.document(identifier).update({"lease_until": 123, "lease": "other"})
        raise MCPError("unavailable")

    monkeypatch.setattr(mcp_oauth, "renew", late)
    with pytest.raises(MCPError, match="unavailable"):
        web.service.session(server)
    assert web.service.get(identifier)["lease_until"] == 123
    with pytest.raises(MCPError, match="changed"):
        web.service.session(server)


def test_refresh_does_not_repeat_a_refused_write(web):
    identifier = connect(web)
    server = web.service.get(identifier)
    session = web.service.session(server)
    web.service.refresh(server, session)
    web.peer.call_refusal = (401, 'Bearer error="invalid_token"')
    with pytest.raises(MCPError, match="Try it again"):
        web.service.call(server, session, "save", {})
    assert len(grant(web).spent) == 1
    assert sum(method == "tools/call" for method, _ in web.peer.calls) == 1


def test_near_expiry_without_a_refresh_token_keeps_working_until_expiry(web, monkeypatch):
    web.peer.refreshable = False
    identifier = connect(web)
    auth = auth_of(web, identifier)
    server = web.service.get(identifier)
    assert server["renew_at"] is None
    monkeypatch.setattr(time, "time", lambda: auth["expires"] - 10)
    assert web.service.session(server).auth["key"] == grant(web).access
    monkeypatch.setattr(time, "time", lambda: auth["expires"])
    with pytest.raises(MCPError, match="Sign in again"):
        web.service.session(server)


def test_an_expired_token_is_renewed_once_for_everyone_who_needs_it(web):
    identifier = connect(web)
    expire(web, identifier)
    server = web.service.get(identifier)
    first = threading.Event()

    def slow(form):
        first.set()
        time.sleep(.6)
    web.peer.before_token = slow
    with ThreadPoolExecutor(3) as pool:
        sessions = list(pool.map(lambda _: Connections(web.store.db, UID).session(server), range(3)))
    assert {s.auth["key"] for s in sessions} == {grant(web).access}
    assert grant(web).live and len(grant(web).spent) == 1
    saved = auth_of(web, identifier)
    assert saved["refresh"] == grant(web).refresh and web.service.get(identifier)["lease_until"] == 0
    assert all(secret not in str(web.store.db.documents) for secret in web.peer.secrets())


def test_a_service_without_rotation_keeps_its_refresh_token(web):
    web.peer.rotate = False
    identifier = connect(web)
    before = auth_of(web, identifier)["refresh"]
    expire(web, identifier)
    web.service.session(web.service.get(identifier))
    assert auth_of(web, identifier)["refresh"] == before


def test_a_token_revoked_early_is_renewed_on_the_first_refusal(web):
    web.peer.lifetime = None
    identifier = connect(web)
    assert auth_of(web, identifier)["expires"] == 0
    grant(web).until = 0
    server = web.service.get(identifier)
    session = web.service.session(server)
    assert web.service.refresh(server, session)["id"] == identifier
    assert session.auth["key"] == grant(web).access
    assert web.service.call(server, session, "save", {})["data"] == "saved"


def test_an_unreachable_service_costs_nobody_their_sign_in(web):
    identifier = connect(web)
    expire(web, identifier)
    for status in (503, 429, 403):
        web.peer.token_status = status
        with pytest.raises(MCPError, match="reach"):
            web.service.session(web.service.get(identifier))
    web.peer.token_status = None
    assert "sign_in" not in web.service.get(identifier)
    assert web.service.session(web.service.get(identifier)).auth["key"] == grant(web).access


@pytest.mark.parametrize("refreshable", [True, False])
def test_a_dead_grant_asks_for_a_new_sign_in_that_keeps_rights_and_place(web, refreshable):
    web.peer.refreshable = refreshable
    identifier = connect(web)
    saved = json.loads(web.service.get(identifier)["catalog"])["save"]
    web.service.change(identifier, tool="save", right="off", digest=saved["hash"])
    grant(web).live = False
    response = web.client.post(f"/agent/mcp/{identifier}/test", headers=AUTH)
    assert response.status_code == 422 and response.json()["detail"] == mcp_connections.SIGN_IN
    assert web.service.index()[identifier]["sign_in"] == "expired"
    assert auth_of(web, identifier)["access"] == auth_of(web, identifier)["refresh"] == ""
    web.peer.calls.clear()
    with pytest.raises(MCPError, match="Sign in again"):
        web.service.session(web.service.get(identifier))
    assert not web.peer.calls
    assert connect(web, id=identifier) == identifier
    assert "sign_in" not in web.service.index()[identifier]
    assert json.loads(web.service.get(identifier)["catalog"])["save"]["right"] == "off"
    assert web.service.session(web.service.get(identifier)).auth["key"] == grant(web).access


def test_a_renewal_that_meets_a_removal_or_a_deletion_leaves_no_live_grant(web):
    identifier = connect(web)
    expire(web, identifier)
    server = web.service.get(identifier)
    web.peer.before_token = lambda form: Connections(web.store.db, UID).remove(identifier)
    with pytest.raises(MCPError):
        web.service.session(server)
    assert not web.service.index() and grant(web).refresh in web.peer.revoked
    web.peer.before_token = lambda form: None
    identifier = connect(web)
    expire(web, identifier)
    fence = persistence_guard.deletion_ref(web.store.db, UID)
    web.peer.before_token = lambda form: fence.set({"status": "pending"})
    with pytest.raises(persistence_guard.AccountDeletionInProgress):
        web.service.session(web.service.get(identifier))
    assert grant(web).refresh in web.peer.revoked


@pytest.mark.parametrize(("lost", "stored"), [(1, True), (3, True), (3, False)])
def test_a_store_that_does_not_answer_costs_no_renewed_sign_in(web, monkeypatch, lost, stored):
    """Stored without a word of it is stored; never stored is given back."""
    identifier = connect(web)
    expire(web, identifier)
    server, transaction, failures = web.service.get(identifier), web.service.store._transaction, []
    monkeypatch.setattr(mcp_connections.time, "sleep", lambda _: None)

    def unsure(operation):
        if operation.__name__ != "save" or len(failures) == lost:
            return transaction(operation)
        failures.append(1)
        if stored:
            transaction(operation)
        raise ConnectionError("no answer")
    monkeypatch.setattr(web.service.store, "_transaction", unsure)
    if lost == 1:
        assert web.service.session(server).auth["key"] == grant(web).access and not web.peer.revoked
    else:
        with pytest.raises(ConnectionError):
            web.service.session(server)
        assert web.peer.revoked == [grant(web).refresh]


def test_a_tool_that_needs_more_access_asks_for_exactly_that_and_only_once(web):
    identifier = connect(web)
    server = web.service.get(identifier)
    session = web.service.session(server)
    web.peer.call_refusal = (403, 'Bearer error="insufficient_scope", scope="tasks:write"')
    with pytest.raises(MCPError, match="more access"):
        web.service.call(server, session, "save", {})
    assert web.service.index()[identifier]["sign_in"] == "access"
    # Everything already allowed keeps working meanwhile.
    web.peer.call_refusal = None
    assert web.service.call(server, session, "save", {})["data"] == "saved"
    before = grant(web).refresh
    assert connect(web, id=identifier) == identifier
    assert web.peer.revoked == [before] and grant(web).live
    assert set(grant(web).scope.split()) == {"tasks:read", "tasks:write", "offline_access"}
    web.peer.call_refusal = (403, 'Bearer error="insufficient_scope", scope="tasks:write"')
    server = web.service.get(identifier)
    with pytest.raises(MCPError, match="refused access"):
        web.service.call(server, web.service.session(server), "save", {})
    assert "sign_in" not in web.service.get(identifier)


def test_removal_and_account_deletion_end_the_grants_and_the_open_attempts(web):
    identifier = connect(web)
    first = grant(web).refresh
    response = web.client.delete("/agent/mcp/" + identifier, headers=AUTH)
    assert response.json() == {"removed": True, "revoked": True} and web.peer.revoked == [first]
    connect(web)
    start(web)
    assert any("mcp_oauth_states" in path for path in web.store.db.documents)
    FirestoreAccountDeletion(web.store.db)._delete_user_subcollections(UID)
    assert web.peer.revoked == [first, grant(web).refresh]
    assert not any("mcp_" in path for path in web.store.db.documents)


# ---- The agent -----------------------------------------------------------------

def test_the_agent_hears_of_an_expired_sign_in_before_anyone_approves_a_call(web, monkeypatch):
    import test_agent_audit
    from app.services.agent_delegation import DelegationLoop
    from test_agent_audit import Audit, audit_loop
    monkeypatch.setattr(test_agent_audit, "DelegationLoop", lambda **kw: DelegationLoop(**kw, mcp_servers=servers))
    identifier = connect(web)
    servers = agent_mcp.enabled(web.service.index(), [identifier])
    assert "save" in agent_mcp.context(servers)
    script = Audit(tool_steps=1, step_tools={0: agent_mcp.CALL}, live={},
                   step_args={0: {"server": "Tools", "tool": "save", "arguments": {}}})
    loop = audit_loop(web.store, script)
    web.service.select(loop.chat_id, [identifier])
    web.service._flag(identifier, web.service.session(web.service.get(identifier)).auth, "expired")
    web.peer.calls.clear()
    assert not [frame for frame in loop.run() if frame["type"] == "hold"]
    assert not web.peer.calls
    assert any(mcp_connections.SIGN_IN in m["content"] for m in loop.messages if m["role"] == "tool")
    assert mcp_connections.SIGN_IN in agent_mcp.context(agent_mcp.enabled(web.service.index(), [identifier]))
    assert all(secret not in str(loop.messages) for secret in web.peer.secrets())


@pytest.mark.parametrize("change", ["rotation", "before_approval", "during_discovery"])
def test_open_card_accepts_token_rotation_only_within_the_same_sign_in(web, monkeypatch, change):
    import test_agent_audit
    from app.services.agent_delegation import DelegationLoop
    from test_agent_audit import Audit, audit_loop

    identifier = connect(web)
    servers = agent_mcp.enabled(web.service.index(), [identifier])
    send = mcp_client.send

    async def late_catalog(transport, method, url, headers, **body):
        rpc = body.get("json", {})
        if rpc.get("method") != "tools/list":
            return await send(transport, method, url, headers, **body)
        monkeypatch.setattr(mcp_client, "send", send)
        reply = {"jsonrpc": "2.0", "id": rpc["id"], "result": {"tools": web.peer.tools}}
        await asyncio.to_thread(connect, web, id=identifier)
        return event_response([b"event: ping\r\ndata: keepalive\r", b"\n\r\ndata: " + json.dumps(reply).encode(), b"\r\r"])

    monkeypatch.setattr(test_agent_audit, "DelegationLoop", lambda **kw: DelegationLoop(**kw, mcp_servers=servers))
    script = Audit(tool_steps=1, step_tools={0: agent_mcp.CALL}, live={},
                   step_args={0: {"server": "Tools", "tool": "save", "arguments": {}}})
    loop = audit_loop(web.store, script)
    web.service.select(loop.chat_id, [identifier])
    cards = []
    for frame in loop.run():
        if frame.get("type") != "hold" or not frame.get("hold"):
            continue
        card = frame["hold"]
        cards.append(card)
        if change == "during_discovery":
            monkeypatch.setattr(mcp_client, "send", late_catalog)
        elif change == "before_approval":
            assert connect(web, id=identifier) == identifier
        else:
            expire(web, identifier)
            web.service.session(web.service.get(identifier))
        loop.remote_tools.servers = agent_mcp.enabled(web.service.index(), [identifier])
        web.peer.calls.clear()
        web.store.decide_hold(UID, loop.chat_id, loop.turn_id, card["id"], "continue", mcp_hash=card["mcp"]["hash"])
        loop._receive_hold(web.store.receipt_ref(UID, loop.chat_id, loop.turn_id).get().to_dict())
    assert len(cards) == 1
    if change != "rotation":
        assert web.service.index()[identifier]["attempt"] != servers["Tools"]["attempt"]
        assert not [method for method, _ in web.peer.calls if method == "tools/call"]
        if change == "before_approval":
            assert not web.peer.calls
        assert any(mcp_connections.CHANGED in m["content"] for m in loop.messages if m["role"] == "tool")
    else:
        assert [header for method, header in web.peer.calls if method == "tools/call"] == ["Bearer " + grant(web).access]


# ---- Coming back ---------------------------------------------------------------

def test_the_callback_page_carries_nothing_of_its_address_and_allows_only_itself(web):
    evil = "</script><img src=x onerror=alert(1)>"
    response = web.client.get(mcp_oauth.CALLBACK_PATH, params={"state": evil, "code": evil, "error": evil})
    assert response.status_code == 200 and "onerror" not in response.text
    policy = response.headers["content-security-policy"]
    assert "default-src 'none'" in policy and "'unsafe" not in policy and "connect-src 'self'" in policy
    assert response.headers["cache-control"] == "no-store" and response.headers["referrer-policy"] == "no-referrer"
    assert "window.opener" not in response.text
    # Its query stays out of the access log.
    assert mcp_oauth.CALLBACK_PATH in OAUTH_CALLBACK_PATHS


def test_the_iphone_app_gets_the_answer_from_its_sheet_and_redeems_it_signed_in(web):
    answer = web.peer.approve(start(web, address=URL, mode="app"))
    response = web.again().get(mcp_oauth.CALLBACK_PATH, params={**answer, "extra": "no"})
    assert response.status_code == 302
    target = urlsplit(response.headers["location"])
    assert (target.scheme, target.netloc) == ("consens-sign-in", "callback")
    handed = {key: value[0] for key, value in parse_qs(target.query).items()}
    assert handed == answer
    assert finish(web, handed, headers=AUTH).json()["mode"] == "app"


def test_the_finishing_page_speaks_german(web):
    web.client.cookies.set("consens_lang", "de")
    page = web.client.get(mcp_oauth.CALLBACK_PATH)
    assert "Anmeldung wird abgeschlossen" in page.text and 'lang="de"' in page.text
    refused = finish(web, {"state": "x" * 43, "code": "y"})
    assert "abgelaufen" in refused.json()["detail"]


def test_without_a_key_on_the_server_nothing_starts(web, monkeypatch):
    monkeypatch.delenv("MCP_TOKEN_KEYS")
    assert web.client.post("/agent/mcp/oauth/start", headers=AUTH, json={"address": URL}).status_code == 422
    assert finish(web, {"state": "x" * 43, "code": "y"}).status_code == 422
    assert not web.peer.paths


@pytest.mark.parametrize("header,fields", [
    ("", {}), ("Basic realm=\"x\"", {}), ("Bearer", {}),
    ('Basic realm="a", Bearer scope="a b", error=invalid_token', {"scope": "a b", "error": "invalid_token"}),
    ('bearer resource_metadata="https://a.example/x?y=\\"z", scope=one', {
        "resource_metadata": 'https://a.example/x?y="z', "scope": "one"}),
])
def test_challenges_are_read_as_the_rfc_writes_them(header, fields):
    assert mcp_oauth.challenge_fields(header) == fields


def test_our_fields_win_over_whatever_the_sign_in_address_brings_along():
    login = {"authorize": "https://login.example/a?client_id=evil&state=x&keep=1", "client": {"id": "ours"},
             "resource": URL, "scope": ""}
    asked = parse_qs(urlsplit(mcp_oauth.authorization_url(login, "state", "verifier")).query)
    assert asked["client_id"] == ["ours"] and asked["state"] == ["state"] and asked["keep"] == ["1"]
    assert "scope" not in asked and urlencode({"resource": URL}) in mcp_oauth.authorization_url(login, "s", "v")
