"""GitHub for the agent's VM through a GitHub App each user installs
(agent_github.py, routers/agent_github.py). GitHub is httpx.MockTransport,
the VM is FakeVM (test_agent_vm.py); nothing calls GitHub, Sprites or a model.

What matters most: a user can only ever use the repositories GitHub itself
says they may access, never an installation named in a URL; tokens are minted
per operation for one repository and stay in the backend; nothing goes to
GitHub before the user confirms the card.
"""
import base64
import io
import json
import shutil
import subprocess
import tarfile
from pathlib import Path

import httpx
import jwt
import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa

from app.api.routers import agent_github as github_router
from app.services import agent_github, agent_vm, agent_vm_tools, prompt_defaults
from app.services.agent_github import (NO_ACCESS, NO_PUSH, NOT_CONNECTED, NOT_SET_UP, WORKFLOWS_REFUSED, GitHubApp,
                                       GitHubConnections, GithubImportArgs, PullRequests, blob_sha, changes_command,
                                       parse_changes, unpack_command)
from test_agent_runs import AUTH, UID, api, store  # noqa: F401  (fixtures)
from test_agent_vm import chat_path, NO_NOTES, SETUP, Agent, _admin_allowance, fake_vm, results, tool_events, vm_loop  # noqa: F401  (fixtures)

SHA = "a1b2c3d4e5f6" + "0" * 28
PUBLISHED = "b" * 40
KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)
PEM = KEY.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                        serialization.NoEncryption()).decode()
ENV = {"GITHUB_APP_ID": "123", "GITHUB_APP_PRIVATE_KEY": PEM.replace("\n", "\\n"), "GITHUB_APP_CLIENT_ID": "Iv1.abc",
       "GITHUB_APP_CLIENT_SECRET": "client-secret", "GITHUB_APP_SLUG": "consens-io"}


def tarball(files):
    raw = io.BytesIO()
    with tarfile.open(fileobj=raw, mode="w:gz") as archive:
        for name, content in files.items():
            info = tarfile.TarInfo(f"maxl-app-{SHA[:7]}/{name}")
            info.size = len(content)
            archive.addfile(info, io.BytesIO(content))
    return raw.getvalue()


ARCHIVE = tarball({"README.md": b"# App\n", "src/main.py": b"print('hi')\n"})
# The import commit's files as GitHub's tree and blobs give them (the base of a pull request's diff).
BASE = {"README.md": b"# App\n", "src/main.py": b"print('hi')\n", "old.txt": b"old\n" * 5}


class FakeGitHub:
    """GitHub's REST API for the app 123 with one installation (9) of the
    user maxl; ``requests`` records (method, url path, authorization, body)."""

    def __init__(self):
        self.requests, self.removed, self.installations = [], set(), [9]
        # Installation id -> the status GitHub answers a token request with.
        self.refused = {}
        self.tokens = 0
        self.refs, self.pulls = {}, []
        self.write_replies = {}
        self.lose_reply = None
        self.lookup_unavailable = False
        # The user's role on each repository today; None: GitHub answers 404.
        self.roles = {"maxl/app": "admin", "org/readonly": "read"}

    def __call__(self, request):
        path, method = request.url.path, request.method
        body = json.loads(request.content) if request.content and request.headers.get("content-type", "").startswith(
            "application/json") else request.content.decode() if request.content else None
        self.requests.append((method, request.url.host, path, request.headers.get("authorization"), body))
        if method == "POST" and path in self.write_replies:
            return self.write_replies[path]
        if request.url.host == "codeload.github.com":
            return httpx.Response(200, content=ARCHIVE)
        if request.url.host == "github.com" and path == "/login/oauth/access_token":
            return httpx.Response(200, json={"access_token": "ghu_user"} if "code=good" in body else
                                  {"error": "bad_verification_code"})
        if path == "/user":
            return httpx.Response(200, json={"login": "maxl"})
        if path == "/user/installations":
            installations = [{"id": i, "app_id": 123, "account": {"login": "maxl"}} for i in self.installations]
            return httpx.Response(200, json={"installations": installations + [
                {"id": 77, "app_id": 999, "account": {"login": "someone"}}]})
        if path == "/user/installations/9/repositories":
            return httpx.Response(200, json={"repositories": [
                {"full_name": "maxl/app", "private": True, "permissions": {"pull": True, "push": True}},
                {"full_name": "org/readonly", "private": False, "permissions": {"pull": True, "push": False}},
                {"full_name": "org/hidden", "private": True, "permissions": {"pull": False}}]})
        if method == "DELETE" and path == "/applications/Iv1.abc/token":
            return httpx.Response(204)
        if method == "POST" and path.startswith("/app/installations/") and path.endswith("/access_tokens"):
            if int(path.split("/")[3]) in self.removed:
                return httpx.Response(404, json={"message": "Not Found"})
            if int(path.split("/")[3]) in self.refused:
                return httpx.Response(self.refused[int(path.split("/")[3])], json={"message": "Refused"})
            self.tokens += 1
            return httpx.Response(201, json={"token": f"ghs_{self.tokens}", "expires_at": "2099-01-01T00:00:00Z"})
        if method == "GET" and path.endswith("/permission") and "/collaborators/" in path:
            repo, login = path.removeprefix("/repos/").removesuffix("/permission").split("/collaborators/")
            role = self.roles.get(repo) if login == "maxl" else None
            if role is None:
                return httpx.Response(404, json={"message": "Not Found"})
            return httpx.Response(200, json={"permission": role, "role_name": role, "user": {"login": "maxl"}})
        if path == "/repos/maxl/app":
            return httpx.Response(200, json={"default_branch": "main"})
        # Without a connection only what is public, and without a token.
        if path == "/repos/pub/lib" and not request.headers.get("authorization"):
            return httpx.Response(200, json={"full_name": "pub/lib", "private": False, "default_branch": "trunk"})
        if path == "/repos/pub/lib/commits/trunk":
            return httpx.Response(200, json={"sha": SHA})
        if path == f"/repos/pub/lib/tarball/{SHA}":
            return httpx.Response(302, headers={"Location": f"https://codeload.github.com/pub/lib/legacy.tar.gz/{SHA}"})
        if path in {"/repos/org/hidden", "/repos/nobody/missing"}:
            return httpx.Response(404, json={"message": "Not Found"})
        if path == "/repos/maxl/app/commits/main":
            return httpx.Response(200, json={"sha": SHA})
        if path == f"/repos/maxl/app/tarball/{SHA}":
            return httpx.Response(302, headers={"Location": f"https://codeload.github.com/maxl/app/legacy.tar.gz/{SHA}?token=x"})
        if path == "/repos/maxl/app/branches/main":
            return httpx.Response(200, json={"name": "main"})
        if path.startswith("/repos/maxl/app/branches/"):
            return httpx.Response(404, json={"message": "Branch not found"})
        if path == f"/repos/maxl/app/git/commits/{SHA}":
            return httpx.Response(200, json={"tree": {"sha": "tree0"}})
        if method == "GET" and path == "/repos/maxl/app/git/trees/tree0":
            return httpx.Response(200, json={"truncated": False, "tree": [
                {"path": name, "mode": "100644", "type": "blob", "sha": blob_sha(data)} for name, data in BASE.items()]})
        if method == "GET" and path.startswith("/repos/maxl/app/git/blobs/"):
            data = next(data for data in BASE.values() if blob_sha(data) == path.rsplit("/", 1)[1])
            return httpx.Response(200, json={"content": base64.b64encode(data).decode(), "encoding": "base64"})
        if method == "POST" and path == "/repos/maxl/app/git/blobs":
            return httpx.Response(201, json={"sha": "blob-" + base64.b64decode(body["content"]).decode()[:6]})
        if method == "POST" and path == "/repos/maxl/app/git/trees":
            return httpx.Response(201, json={"sha": "tree1"})
        if method == "POST" and path == "/repos/maxl/app/git/commits":
            return httpx.Response(201, json={"sha": PUBLISHED})
        if method == "POST" and path == "/repos/maxl/app/git/refs":
            if body["ref"] in self.refs:
                return httpx.Response(422, json={"message": "Reference already exists"})
            ref = {"ref": body["ref"], "object": {"type": "commit", "sha": body["sha"]}}
            self.refs[body["ref"]] = ref
            if self.lose_reply == "branch":
                raise httpx.ReadTimeout("branch created")
            return httpx.Response(201, json=ref)
        if method == "GET" and path.startswith("/repos/maxl/app/git/ref/"):
            ref = self.refs.get("refs/" + path.split("/git/ref/")[1])
            return httpx.Response(200, json=ref) if ref else httpx.Response(404)
        if method == "POST" and path == "/repos/maxl/app/pulls":
            ref = self.refs["refs/heads/" + body["head"]]
            pull = {"number": 12, "html_url": "https://github.com/maxl/app/pull/12",
                    "head": {"ref": body["head"], "sha": ref["object"]["sha"], "repo": {"full_name": "maxl/app"}},
                    "base": {"ref": body["base"], "repo": {"full_name": "maxl/app"}}}
            self.pulls.append(pull)
            if self.lose_reply == "pull":
                raise httpx.ReadTimeout("pull request created")
            return httpx.Response(201, json=pull)
        if method == "GET" and path == "/repos/maxl/app/pulls":
            self.query = dict(request.url.params)
            if self.lookup_unavailable:
                return httpx.Response(503)
            base = self.query.get("base")
            return httpx.Response(200, json=[p for p in self.pulls if not base or p["base"]["ref"] == base])
        return httpx.Response(500, json={"message": f"unexpected {method} {path}"})


@pytest.fixture
def github(monkeypatch):
    for key, value in ENV.items():
        monkeypatch.setenv(key, value)
    fake = FakeGitHub()
    real = GitHubApp.__init__

    def offline(self, config=None, *, transport=None, clock=None, public=False):
        real(self, config, transport=httpx.MockTransport(fake), clock=clock or (lambda: 1_800_000_000.0),
             public=public)
    monkeypatch.setattr(GitHubApp, "__init__", offline)
    return fake


@pytest.fixture
def gh_api(api, monkeypatch):
    """The agent API of test_agent_runs plus the GitHub routes."""
    client, store, calls = api
    client.app.include_router(github_router.router)
    monkeypatch.setattr(github_router, "db_firestore", store.db)
    return client, store, calls


def connected(store, github):
    """The user's connection as finish saves it."""
    connections = GitHubConnections(store.db)
    data, browser = connections.start(UID)
    connections.finish(UID, data["state"], "good", browser)
    return connections


# --- Connecting -------------------------------------------------------------------

def test_connecting_saves_only_what_github_says_this_user_may_use(gh_api, github):
    client, store, _ = gh_api
    started = client.post("/agent/github/connect", headers=AUTH)
    assert started.status_code == 200
    data = started.json()
    assert data["install_url"].startswith("https://github.com/apps/consens-io/installations/new?state=")
    assert data["authorize_url"].startswith("https://github.com/login/oauth/authorize?client_id=Iv1.abc&state=")
    cookie = started.cookies.get("consens_github_oauth")
    assert cookie and cookie not in started.text
    # A spoofed installation in the callback URL changes nothing: only the
    # user's token decides (GET /user/installations).
    page = client.get("/agent/github/callback?code=good&installation_id=77&setup_action=install")
    assert page.status_code == 200 and "consens-github-oauth" in page.text
    # The browser that started it sends its cookie back (the client keeps it).
    assert client.cookies.get("consens_github_oauth") == cookie
    finished = client.post("/agent/github/finish", json={"state": data["state"], "code": "good"}, headers=AUTH)
    assert finished.status_code == 200
    info = finished.json()
    assert info["connected"] is True and info["login"] == "maxl"
    assert info["repositories"] == ["maxl/app", "org/readonly"]
    saved = store.db.collection("users").document(UID).collection("github_connections").document("github").get().to_dict()
    assert [item["id"] for item in saved["installations"]] == [9]
    assert saved["installations"][0]["repositories"][1] == {"full_name": "org/readonly", "private": False, "push": False}
    # The user token was only read with, then revoked; it is stored nowhere.
    assert ("DELETE", "api.github.com", "/applications/Iv1.abc/token") in [r[:3] for r in github.requests]
    assert "ghu_user" not in json.dumps(saved)
    assert client.get("/agent/github/connection", headers=AUTH).json()["connected"] is True


def test_the_iphone_app_connects_through_its_sheet(gh_api, github):
    client, _, _ = gh_api
    data = client.post("/agent/github/connect", json={"app": True}, headers=AUTH).json()
    assert data["state"].startswith("app.") and data["state"] in data["authorize_url"]
    back = client.get("/agent/github/callback", params={"code": "good", "state": data["state"]}, follow_redirects=False)
    assert back.headers["location"] == f"consens-sign-in://callback?state={data['state']}&code=good"
    finished = client.post("/agent/github/finish", json={"state": data["state"], "code": "good"}, headers=AUTH)
    assert finished.status_code == 200 and finished.json()["connected"] is True
    assert not client.post("/agent/github/connect", json={}, headers=AUTH).json()["state"].startswith("app.")


def test_a_connection_needs_its_own_browser_and_state_once(gh_api, github):
    client, store, _ = gh_api
    data = client.post("/agent/github/connect", headers=AUTH).json()
    # Without the cookie of the browser that started it (another browser, a forged link).
    client.cookies.clear()
    assert client.post("/agent/github/finish", json={"state": data["state"], "code": "good"}, headers=AUTH).status_code == 401
    # The state is spent either way.
    connections = GitHubConnections(store.db)
    data, browser = connections.start(UID)
    connections.finish(UID, data["state"], "good", browser)
    with pytest.raises(agent_github.GitHubUnavailable):
        connections.finish(UID, data["state"], "good", browser)
    # Another account cannot finish this user's connection.
    data, browser = connections.start(UID)
    with pytest.raises(agent_github.GitHubUnavailable):
        connections.finish("someone-else", data["state"], "good", browser)
    # GitHub refusing the code connects nothing.
    data, browser = connections.start("fresh-user")
    with pytest.raises(agent_github.GitHubUnavailable):
        connections.finish("fresh-user", data["state"], "bad", browser)
    assert connections.public("fresh-user")["connected"] is False


def test_without_the_app_github_is_not_set_up(gh_api, fake_vm, monkeypatch):
    client, store, _ = gh_api
    for key in ENV:
        monkeypatch.delenv(key, raising=False)
    # Not public either (here without a request to GitHub).
    monkeypatch.setattr(agent_github.GitHubTools, "_public", lambda self, repo: None)
    assert client.post("/agent/github/connect", headers=AUTH).status_code == 503
    assert client.get("/agent/github/connection", headers=AUTH).json()["configured"] is False
    script = Agent([[("github_import", {"repo": "maxl/app"})]])
    loop = vm_loop(store, script)
    list(loop.run())
    # The import comes with the VM (public repositories need no app) and says
    # it calmly; a pull request is not offered at all.
    assert "github_import" in script.offered[0] and "prepare_pull_request" not in script.offered[0]
    assert prompt_defaults.AGENT_GITHUB_IMPORT_PROMPT in script.systems[0]
    assert "prepare_pull_request" not in script.systems[0]
    assert results(loop) == [{"error": NOT_SET_UP}]


def test_disconnecting_forgets_the_connection(gh_api, github):
    client, store, _ = gh_api
    connected(store, github)
    info = client.delete("/agent/github/connection", headers=AUTH).json()
    assert info["connected"] is False and "uninstall it on GitHub" in info["notice"]


# --- Tokens and the import --------------------------------------------------------

def test_an_import_gets_a_token_for_that_repository_alone_and_none_reaches_the_vm(store, fake_vm, github):
    connected(store, github)
    script = Agent([[("github_import", {"repo": "maxl/app"})], [("github_import", {"repo": "org/hidden"})]])
    loop = vm_loop(store, script)
    events = list(loop.run())
    imported, hidden = results(loop)
    assert imported == {"repo": "maxl/app", "ref": "main", "commit": SHA, "path": "/home/agent/repos/app",
                        "files": 2, "bytes": len(ARCHIVE), "chat_folder": chat_path(loop.chat_id),
                        "workspace_notes": NO_NOTES}
    assert hidden == {"error": NO_ACCESS.format(repo="org/hidden")}
    [grant] = [r for r in github.requests if r[2].endswith("/access_tokens")]
    assert grant[2] == "/app/installations/9/access_tokens"
    assert grant[4] == {"repositories": ["app"], "permissions": {"contents": "read", "metadata": "read"}}
    claims = jwt.decode(grant[3].removeprefix("Bearer "), KEY.public_key(), algorithms=["RS256"],
                        options={"verify_exp": False, "verify_iat": False})
    assert claims["iss"] == "123"
    name = agent_vm.workspace_name(UID)
    archive = f"/tmp/consens-import-{SHA[:12]}.tar.gz"
    assert fake_vm.vms[name]["files"][archive] == ARCHIVE
    command = next(call[2] for call in fake_vm.calls if call[0] == "exec" and call[2] != SETUP)
    assert command == unpack_command(archive, "/home/agent/repos/app", "maxl/app", "main", SHA)
    # Written and unpacked as the agent's user, never through the provider's file API.
    assert ("write", archive) not in fake_vm.server_files and command not in fake_vm.server
    # The unpacking ran in the VM: its time counts.
    assert loop.vm_tools.session.seconds == .5
    everything = repr(fake_vm.calls) + repr(fake_vm.vms)
    assert "ghs_" not in everything and "ghu_" not in everything and "client-secret" not in everything
    assert [r[3] for r in github.requests if r[1] == "codeload.github.com"] == [None]
    done = [e for e in tool_events(events, "github_import") if e["status"] == "succeeded"][0]
    assert done["repo"] == "maxl/app" and done["path"] == "/home/agent/repos/app"


def test_the_unpacking_never_runs_past_the_days_vm_time(store, fake_vm, github, monkeypatch):
    """The unpacking (up to UNPACK_SECONDS) and the pull request's git run
    within what is left of today's VM time and of the answer's time, as the
    agent's commands do (VMTools._timeout)."""
    from app.services import agent_github, agent_vm_time
    monkeypatch.setattr(agent_vm_time, "daily_limit", lambda uid: 100)
    agent_vm_time.charge(store, UID, 60)
    connected(store, github)
    loop = vm_loop(store, Agent([[("github_import", {"repo": "maxl/app"})]]))
    list(loop.run())
    assert results(loop)[0]["path"] == "/home/agent/repos/app"
    [unpack] = [call for call in fake_vm.calls if call[0] == "exec" and call[2].startswith("set -e; dest=")]
    assert unpack[4] <= 40 < agent_github.UNPACK_SECONDS


def test_a_public_repository_comes_in_without_a_connection_or_a_token(store, fake_vm, github):
    """The workbench reaches github.com only on the user's card: a public repository comes through
    github_import too, without the user's
    connection; a private or missing one says how to connect."""
    script = Agent([[("github_import", {"repo": "pub/lib"})], [("github_import", {"repo": "nobody/missing"})]])
    loop = vm_loop(store, script)
    list(loop.run())
    imported, missing = results(loop)
    assert imported["repo"] == "pub/lib" and imported["ref"] == "trunk" and imported["commit"] == SHA
    assert imported["path"] == "/home/agent/repos/lib"
    assert missing == {"error": agent_github.NOT_CONNECTED}
    # No token was made or sent for either.
    assert not [r for r in github.requests if r[2].endswith("/access_tokens")]
    assert {r[3] for r in github.requests if r[1] == "api.github.com"} == {None}


def test_an_app_removed_on_github_shows_as_not_connected(store, fake_vm, github):
    connected(store, github)
    github.removed.add(9)
    loop = vm_loop(store, Agent([[("github_import", {"repo": "maxl/app"})], [("github_import", {"repo": "maxl/app"})]]))
    list(loop.run())
    removed, again = results(loop)
    assert "no longer connected" in removed["error"]
    assert again == {"error": NOT_CONNECTED}
    assert GitHubConnections(store.db).public(UID)["connected"] is False


def test_the_way_to_connect_again_is_where_settings_show_github(store, fake_vm, github):
    """GitHub lives in Settings › Connections: the agent sends the user
    there, not to Settings, Agent, GitHub."""
    template = (Path(__file__).resolve().parents[1] / "templates" / "index.html").read_text(encoding="utf-8")
    connections = template.split('id="connectionsSettingsSection"', 1)[1].split("</section>", 1)[0]
    assert 'id="agentGithubSettings"' in connections
    connected(store, github)
    github.removed.add(9)
    loop = vm_loop(store, Agent([[("github_import", {"repo": "maxl/app"})]]))
    list(loop.run())
    [removed] = results(loop)
    for message in (NOT_CONNECTED, NO_ACCESS, removed["error"]):
        assert "Settings, Connections, GitHub" in message


@pytest.mark.parametrize("role", [None, "none"])
def test_someone_who_lost_access_on_github_since_connecting_imports_nothing(store, fake_vm, github, role):
    """The saved list is what GitHub said when the user connected. Someone
    removed from the organization or as a collaborator since must not keep
    using the repository through the installation's token: GitHub confirms
    the user's role with that operation's token before anything is read."""
    connected(store, github)
    github.roles["maxl/app"] = role
    loop = vm_loop(store, Agent([[("github_import", {"repo": "maxl/app"})]]))
    list(loop.run())
    assert results(loop) == [{"error": NO_ACCESS.format(repo="maxl/app")}]
    asked = [r for r in github.requests if r[2].endswith("/permission")]
    assert [(r[2], r[3]) for r in asked] == [("/repos/maxl/app/collaborators/maxl/permission", "Bearer ghs_1")]
    assert not [r for r in github.requests if "/tarball/" in r[2] or "/commits/" in r[2]]
    assert not [call for call in fake_vm.calls if call[0] == "exec" and call[2] != SETUP]


def test_a_push_right_lost_since_connecting_creates_no_pull_request(store, fake_vm, github):
    loop, _ = prepared(store, fake_vm, github)
    proposal = turn_of(store, loop)["agent_pull_request"]
    github.roles["maxl/app"] = "read"
    done = PullRequests(store.db, vm_factory=fake_vm.backend).confirm(UID, loop.chat_id, loop.turn_id, proposal["hash"])
    assert done["status"] == "failed" and done["error"] == NO_PUSH.format(repo="maxl/app")
    assert not [r for r in github.requests if r[0] == "POST" and "/repos/" in r[2]]
    # Nor is a new card prepared.
    loop, _ = prepared(store, fake_vm, github)
    assert results(loop) == [{"error": NO_PUSH.format(repo="maxl/app")}]


@pytest.mark.parametrize("status, error", [(422, NO_ACCESS.format(repo="maxl/app")),
                                           (403, agent_github.UNAVAILABLE), (401, agent_github.UNAVAILABLE)])
def test_a_refused_token_keeps_the_connection(store, fake_vm, github, status, error):
    """A repository taken out of the app's selection (422), a rate limit
    (403) or the app's own key (401) does not forget the user's whole
    connection, nor tell them that the app was removed."""
    connected(store, github)
    github.refused[9] = status
    loop = vm_loop(store, Agent([[("github_import", {"repo": "maxl/app"})]]))
    list(loop.run())
    assert results(loop) == [{"error": error}]
    assert GitHubConnections(store.db).public(UID)["connected"] is True


def test_an_unexpected_answer_or_key_fails_the_tool_not_the_turn(store, fake_vm, github, monkeypatch):
    """GitHub calls do not go through VMTools._provider,
    and an answer without the expected field (KeyError) or an invalid app key
    (InvalidKeyError) is no ValueError. VMTools._guarded
    makes it the call's error, reported to the operator, never the turn's."""
    connected(store, github)
    real = FakeGitHub.__call__

    def tokenless(self, request):
        if request.url.path.endswith("/access_tokens"):
            return httpx.Response(201, json={"expires_at": "2099-01-01T00:00:00Z"})
        return real(self, request)
    monkeypatch.setattr(FakeGitHub, "__call__", tokenless)
    loop = vm_loop(store, Agent([[("github_import", {"repo": "maxl/app"})]]))
    list(loop.run())
    assert results(loop) == [{"error": agent_vm_tools.TOOL_FAILED}]
    assert store.get_turn(UID, loop.chat_id, loop.turn_id)["status"] == "completed"

    monkeypatch.setattr(FakeGitHub, "__call__", real)
    monkeypatch.setenv("GITHUB_APP_PRIVATE_KEY", "not a key")
    loop = vm_loop(store, Agent([[("github_import", {"repo": "maxl/app"})]]), request_id="key")
    list(loop.run())
    assert results(loop) == [{"error": agent_vm_tools.TOOL_FAILED}]
    assert store.get_turn(UID, loop.chat_id, loop.turn_id)["status"] == "completed"
    assert GitHubConnections(store.db).public(UID)["connected"] is True


def test_import_arguments_are_checked_before_anything_runs(store, fake_vm, github):
    connected(store, github)
    loop = vm_loop(store, Agent([[("github_import", {"repo": "maxl/app", "ref": "bad..ref"})],
                                 [("github_import", {"repo": "maxl/app", "dest": ".."})]]))
    list(loop.run())
    assert ["branch, tag or commit" in r["error"] or "plain folder name" in r["error"] for r in results(loop)] == [True, True]
    assert not [call for call in fake_vm.calls if call[0] in {"write", "exec"}]
    with pytest.raises(ValueError):
        GithubImportArgs(repo="not a repo")


# --- Pull requests ----------------------------------------------------------------

RAW = ("consens-raw\0:100644 100644 aaaa bbbb M\0src/main.py\0:000000 100755 0000 cccc A\0bin/run\0"
       ":100644 000000 dddd 0000 D\0old.txt\0consens-numstat\0" "3\t1\tsrc/main.py\0" "2\t0\tbin/run\0" "0\t5\told.txt\0")
PATH = "/home/agent/repos/app"


@pytest.mark.skipif(not all(shutil.which(tool) for tool in ("bash", "git", "tar")), reason="needs bash, git, tar")
def test_the_vm_commands_list_changes_against_the_import_with_real_git(tmp_path):
    # The VM's repository is a fresh git init with its own commit: GitHub's
    # commit SHA from the import record is no object there ("bad object").
    # The fake VM above only matches command strings; this runs them.
    source = tmp_path / "src" / "maxl-app-abc"
    source.mkdir(parents=True)
    (source / "greeting.txt").write_text("hi\n")
    with tarfile.open(tmp_path / "arch.tgz", "w:gz") as archive:
        archive.add(source, arcname="maxl-app-abc")

    def run(command):
        done = subprocess.run(["bash", "-c", command], cwd=tmp_path, capture_output=True)
        assert done.returncode == 0, done.stderr.decode(errors="replace")
        return done.stdout.decode()

    run(unpack_command("arch.tgz", "repo", "maxl/app", "main", SHA))
    (tmp_path / "repo" / "greeting.txt").write_text("hello\n")
    (tmp_path / "repo" / "new.txt").write_text("new\n")
    changes = parse_changes(run(changes_command("repo")))
    assert [(item["path"], item["change"]) for item in changes] == [("greeting.txt", "modified"), ("new.txt", "added")]


def test_git_changes_are_read_with_their_modes_and_counts():
    assert parse_changes(RAW) == [
        {"path": "src/main.py", "change": "modified", "mode": "100644", "additions": 3, "deletions": 1},
        {"path": "bin/run", "change": "added", "mode": "100755", "additions": 2, "deletions": 0},
        {"path": "old.txt", "change": "deleted", "mode": "100644", "additions": 0, "deletions": 5}]


def prepared(store, fake_vm, github, *, raw=RAW, args=None, extra=None):
    connected(store, github)
    script = Agent([[("prepare_pull_request", {"path": "repos/app", "title": "Fix  the greeting",
                                               "body": "Says hello.", **(args or {})})]])
    loop = vm_loop(store, script)
    loop.vm_tools.session.ready(agent_vm_tools_cancellation())
    files = fake_vm.vms[agent_vm.workspace_name(UID)]["files"]
    files[f"{PATH}/.git/consens-import.json"] = json.dumps({"repo": "maxl/app", "ref": "main", "commit": SHA}).encode()
    files[f"{PATH}/src/main.py"] = b"print('hello')\n"
    files[f"{PATH}/bin/run"] = b"#!/bin/sh\necho run\n"
    fake_vm.commands[changes_command(PATH)] = ([("stdout", raw.encode())], 0, .1)
    for name, data in (extra or {}).items():
        files[f"{PATH}/{name}"] = data
    list(loop.run())
    return loop, files


def agent_vm_tools_cancellation():
    from app.services.llm.provider_runtime import ProviderCancellation
    return ProviderCancellation()


def turn_of(store, loop):
    return store._turn_ref(UID, loop.chat_id, loop.turn_id).get().to_dict()


def test_a_prepared_pull_request_is_a_card_and_nothing_goes_to_github(store, fake_vm, github):
    loop, _ = prepared(store, fake_vm, github)
    [result] = results(loop)
    assert result["status"] == "prepared" and result["repo"] == "maxl/app" and result["base"] == "main"
    assert result["branch"].startswith("consens/fix-the-greeting-") and result["files"] == 3
    proposal = turn_of(store, loop)["agent_pull_request"]
    assert proposal["status"] == "pending" and proposal["title"] == "Fix the greeting"
    assert [(f["path"], f["change"]) for f in proposal["files"]] == [("src/main.py", "modified"), ("bin/run", "added"),
                                                                    ("old.txt", "deleted")]
    assert proposal["files"][0]["sha256"] and "sha256" not in proposal["files"][2]
    # The backend's diff of the bytes that go up, against GitHub's import commit.
    assert proposal["diff"].startswith("diff --git a/src/main.py b/src/main.py\n--- a/src/main.py\n+++ b/src/main.py")
    assert "-print('hi')\n+print('hello')\n" in proposal["diff"] and "new file mode 100755" in proposal["diff"]
    assert [(f["additions"], f["deletions"]) for f in proposal["files"]] == [(1, 1), (2, 0), (0, 5)]
    assert proposal["diff_truncated"] is False and len(proposal["hash"]) == 64
    # Before the card: read only. No blob, tree, commit, branch or pull request.
    assert not [r for r in github.requests if r[0] == "POST" and "/repos/" in r[2]]
    grants = [r[4] for r in github.requests if r[2].endswith("/access_tokens")]
    assert grants == [{"repositories": ["app"], "permissions": {"contents": "read", "metadata": "read"}}]
    # The browser gets the card with the turn.
    assert store.get_turn(UID, loop.chat_id, loop.turn_id)["agent_pull_request"]["hash"] == proposal["hash"]


def test_workflows_a_read_only_repository_and_an_unimported_folder_are_refused(store, fake_vm, github):
    loop, _ = prepared(store, fake_vm, github, raw="consens-raw\0:100644 100644 a b M\0.github/workflows/ci.yml\0"
                                                   "consens-numstat\0" "1\t1\t.github/workflows/ci.yml\0")
    assert results(loop) == [{"error": WORKFLOWS_REFUSED}]
    assert "agent_pull_request" not in turn_of(store, loop)
    loop = vm_loop(store, Agent([[("prepare_pull_request", {"path": "elsewhere", "title": "x"})]]), request_id="two")
    list(loop.run())
    assert "only from a repository brought in with github_import" in results(loop)[0]["error"]
    connections = GitHubConnections(store.db)
    with pytest.raises(agent_github.GitHubUnavailable, match="not push"):
        connections.access(UID, "org/readonly", push=True)
    assert NO_PUSH.format(repo="org/readonly").startswith("The user may read org/readonly")


def test_the_card_creates_a_new_branch_and_the_pull_request(store, fake_vm, github):
    loop, _ = prepared(store, fake_vm, github)
    proposal = turn_of(store, loop)["agent_pull_request"]
    done = PullRequests(store.db, vm_factory=fake_vm.backend).confirm(UID, loop.chat_id, loop.turn_id, proposal["hash"])
    assert done["status"] == "succeeded"
    assert done["result"] == {"number": 12, "url": "https://github.com/maxl/app/pull/12", "commit": PUBLISHED}
    writes = [(r[2], r[4]) for r in github.requests if r[0] == "POST" and "/repos/" in r[2]]
    blobs = [body for path, body in writes if path.endswith("/git/blobs")]
    assert sorted(base64.b64decode(b["content"]) for b in blobs) == [b"#!/bin/sh\necho run\n", b"print('hello')\n"]
    tree = next(body for path, body in writes if path.endswith("/git/trees"))
    assert tree["base_tree"] == "tree0"
    assert {(e["path"], e["mode"], e["sha"] is None) for e in tree["tree"]} == {
        ("src/main.py", "100644", False), ("bin/run", "100755", False), ("old.txt", "100644", True)}
    commit = next(body for path, body in writes if path.endswith("/git/commits"))
    assert commit["parents"] == [SHA] and commit["message"] == "Fix the greeting\n\nSays hello."
    ref = next(body for path, body in writes if path.endswith("/git/refs"))
    assert ref["ref"] == f"refs/heads/{proposal['branch']}" and ref["sha"] == PUBLISHED
    pull = next(body for path, body in writes if path.endswith("/pulls"))
    assert pull == {"title": "Fix the greeting", "body": "Says hello.", "head": proposal["branch"], "base": "main"}
    # The write token: that repository, contents and pull requests only (metadata reads the user's role).
    grants = [r[4] for r in github.requests if r[2].endswith("/access_tokens")]
    assert grants[-1] == {"repositories": ["app"], "permissions": {"contents": "write", "pull_requests": "write",
                                                                   "metadata": "read"}}
    assert turn_of(store, loop)["agent_pull_request"]["status"] == "succeeded"
    # Once.
    with pytest.raises(agent_github.GitHubUnavailable, match="already handled"):
        PullRequests(store.db, vm_factory=fake_vm.backend).confirm(UID, loop.chat_id, loop.turn_id, proposal["hash"])


def prepared_card(gh_api, fake_vm, github):
    client, store, _ = gh_api
    loop, files = prepared(store, fake_vm, github)
    card = turn_of(store, loop)["agent_pull_request"]
    url = f"/agent/chats/{loop.chat_id}/turns/{loop.turn_id}/pull-request"

    def send(action="", expected_hash=card["hash"]):
        return client.post(url + action, json={"expected_hash": expected_hash}, headers=AUTH)

    return send, loop, files, card


def interrupted(gh_api, fake_vm, github, stage):
    send, loop, files, _ = prepared_card(gh_api, fake_vm, github)
    store = gh_api[1]
    github.lose_reply = stage
    response = send()
    assert response.status_code == 200 and response.json()["pull_request"]["status"] == stage + "_pending"
    saved = store.get_turn(UID, loop.chat_id, loop.turn_id)["agent_pull_request"]
    assert saved["status"] == stage + "_pending" and saved["published_commit"] == PUBLISHED
    assert saved["commit"] == SHA
    return send, loop, files, saved


def publications(github):
    return [path for method, _, path, *_ in github.requests if method != "GET" and path.startswith("/repos/")]


@pytest.mark.parametrize("path", ["git/refs", "pulls"])
@pytest.mark.parametrize("status,body,reason", [
    (403, {"message": "Repository rule violations found: private details"}, "repository rules"),
    (403, {"message": "Resource not accessible by integration"}, "permissions"),
    (403, {"message": "You have exceeded a secondary rate limit."}, "rate limit"),
    (422, {"message": "Validation Failed"}, "validation"),
    (422, {"message": "refusing to update workflow"}, WORKFLOWS_REFUSED),
    (404, [], "HTTP 404"),
])
def test_refused_publication_is_final(gh_api, fake_vm, github, path, status, body, reason):
    send, loop, _, card = prepared_card(gh_api, fake_vm, github)
    github.write_replies["/repos/maxl/app/" + path] = httpx.Response(status, json=body)
    failed = send().json()["pull_request"]
    assert failed["status"] == "failed" and not failed.get("result")
    assert reason in failed["error"] and "private details" not in failed["error"]
    assert ("branch remains on GitHub" in failed["error"]) == (path == "pulls")
    assert ("refs/heads/" + card["branch"] in github.refs) == (path == "pulls")
    assert not github.pulls
    assert turn_of(gh_api[1], loop)["agent_pull_request"]["error"] == failed["error"]
    before = len(github.requests)
    assert send("/check").json()["pull_request"] == failed
    assert send().status_code == send("/continue").status_code == 409
    assert len(github.requests) == before
    assert publications(github).count("/repos/maxl/app/git/refs") == 1
    assert publications(github).count("/repos/maxl/app/pulls") == (1 if path == "pulls" else 0)


@pytest.mark.parametrize("stage", ["branch", "pull"])
def test_already_existing_publication_is_not_ours_even_at_the_same_commit(gh_api, fake_vm, github, stage):
    send, _, _, card = prepared_card(gh_api, fake_vm, github)
    ref = "refs/heads/" + card["branch"]
    if stage == "branch":
        github.refs[ref] = {"ref": ref, "object": {"type": "commit", "sha": PUBLISHED}}
    else:
        github.pulls.append({"number": 17,
                             "head": {"ref": card["branch"], "sha": PUBLISHED, "repo": {"full_name": card["repo"]}},
                             "base": {"ref": card["base"], "repo": {"full_name": card["repo"]}}})
        duplicate = {"code": "custom", "message": "A pull request already exists for maxl:" + card["branch"]}
        github.write_replies["/repos/maxl/app/pulls"] = httpx.Response(
            422, json={"message": "Validation Failed", "errors": [duplicate]})
    failed = send().json()["pull_request"]
    assert failed["status"] == "failed" and "already exists" in failed["error"]
    assert not failed.get("result")
    before = len(github.requests)
    assert send("/check").json()["pull_request"] == failed
    assert send("/continue").status_code == 409
    assert len(github.requests) == before
    assert publications(github).count("/repos/maxl/app/pulls") == (1 if stage == "pull" else 0)


def test_refused_continuation_keeps_the_recovered_branch_and_never_resends(gh_api, fake_vm, github):
    send, _, _, card = interrupted(gh_api, fake_vm, github, "branch")
    assert send("/check").json()["pull_request"]["status"] == "branch_ready"
    before = publications(github)
    github.write_replies["/repos/maxl/app/pulls"] = httpx.Response(
        422, json={"message": "Validation Failed", "errors": [{"code": "already_exists"}]})
    failed = send("/continue").json()["pull_request"]
    assert failed["status"] == "failed" and not failed.get("result")
    assert "already exists" in failed["error"] and "branch remains on GitHub" in failed["error"]
    assert github.refs["refs/heads/" + card["branch"]]["object"]["sha"] == PUBLISHED
    assert send("/check").json()["pull_request"] == failed
    assert send("/continue").status_code == 409
    assert publications(github) == before + ["/repos/maxl/app/pulls"]


@pytest.mark.parametrize("path,stage", [("git/refs", "branch_pending"), ("pulls", "pull_pending")])
@pytest.mark.parametrize("status", [408, 429, 503, 201])
def test_uncertain_publication_stays_checkable_without_resending(gh_api, fake_vm, github, path, stage, status):
    send, _, _, _ = prepared_card(gh_api, fake_vm, github)
    reply = httpx.Response(status, content=b"{") if status == 201 else httpx.Response(status, json={"message": "workflow"})
    github.write_replies["/repos/maxl/app/" + path] = reply
    assert send().json()["pull_request"]["status"] == stage
    before = publications(github)
    checked = send("/check").json()["pull_request"]
    assert checked["status"] == stage and not checked.get("error")
    assert send().status_code == send("/discard").status_code == 409
    if stage == "branch_pending":
        assert send("/continue").json()["pull_request"]["status"] == stage
    else:
        assert send("/continue").status_code == 409
    assert publications(github) == before


def test_lost_branch_then_lost_pull_reply_can_be_checked_after_reopening(gh_api, fake_vm, github):
    send, loop, files, card = interrupted(gh_api, fake_vm, github, "branch")
    before = publications(github)
    assert send().status_code == 409
    assert send("/check", "0" * 64).status_code == 409
    ready = send("/check").json()["pull_request"]
    assert ready["status"] == "branch_ready" and ready["result"]["commit"] == PUBLISHED
    assert ready["result"]["url"] == "https://github.com/maxl/app/tree/" + card["branch"]
    assert github.query["state"] == "all" and github.query["head"] == "maxl:" + card["branch"]
    assert publications(github) == before and not github.pulls
    github.lose_reply = "pull"
    assert send("/continue").json()["pull_request"]["status"] == "pull_pending"
    assert send("/continue").status_code == 409
    github.lookup_unavailable = True
    assert send("/check").status_code != 200
    github.lookup_unavailable = False
    # A merged PR can outlive the source branch and the VM.
    github.refs.clear()
    fake_vm.vms.clear()
    done = send("/check").json()["pull_request"]
    assert done["status"] == "succeeded"
    assert done["result"] == {"number": 12, "url": "https://github.com/maxl/app/pull/12", "commit": PUBLISHED}
    assert turn_of(gh_api[1], loop)["agent_pull_request"]["result"] == done["result"]
    assert send("/check").json()["pull_request"] == done
    assert publications(github) == before + ["/repos/maxl/app/pulls"]


@pytest.mark.parametrize("side,field,value", [
    ("head", "repo", {"full_name": "maxl/fork"}), ("base", "repo", {"full_name": "org/app"}),
    ("head", "ref", "another"), ("base", "ref", "release"), ("head", "sha", SHA),
    ("head", "repo", None), ("base", "ref", None),
])
def test_unproven_pull_is_never_linked_or_repeated(gh_api, fake_vm, github, side, field, value):
    send, *_ = interrupted(gh_api, fake_vm, github, "pull")
    github.pulls[0][side][field] = value
    before = publications(github)
    checked = send("/check").json()["pull_request"]
    assert checked["status"] == "pull_pending" and not checked.get("result")
    github.pulls.clear()
    assert send("/check").json()["pull_request"]["status"] == "pull_pending"
    assert send("/continue").status_code == 409
    assert publications(github) == before


def test_only_a_unique_match_recovers_the_pull(gh_api, fake_vm, github):
    send, *_ = interrupted(gh_api, fake_vm, github, "pull")
    github.pulls.append({**github.pulls[0], "number": 123})
    assert send("/check").json()["pull_request"]["status"] == "pull_pending"
    github.pulls.pop()
    github.pulls[0]["html_url"] = "https://github.com/wrong/repo/pull/42"
    assert send("/check").json()["pull_request"]["result"]["url"] == "https://github.com/maxl/app/pull/12"


def test_recovery_requires_an_unchanged_card_and_the_saved_commit(gh_api, fake_vm, github):
    send, loop, _, card = interrupted(gh_api, fake_vm, github, "branch")
    ref = gh_api[1]._turn_ref(UID, loop.chat_id, loop.turn_id)
    before = len(github.requests)
    for patch in ({"base": "release"}, {"branch": "unrelated"}, {"published_commit": None}):
        ref.update({"agent_pull_request": {**card, **patch}})
        assert send("/check").status_code == send("/continue").status_code == 409
    assert len(github.requests) == before


def test_recovery_can_read_after_expiry_or_loss_of_push_but_cannot_create(gh_api, fake_vm, github, monkeypatch):
    send, *_ = interrupted(gh_api, fake_vm, github, "branch")
    before = publications(github)
    github.roles["maxl/app"] = "read"
    assert send("/check").json()["pull_request"]["status"] == "branch_ready"
    assert send("/continue").status_code == 403
    github.roles["maxl/app"] = "write"
    later = agent_github.now() + agent_github.timedelta(hours=2)
    monkeypatch.setattr(agent_github, "now", lambda: later)
    assert send("/check").json()["pull_request"]["status"] == "branch_ready"
    assert send("/continue").status_code == 409
    assert publications(github) == before


def test_a_competing_confirmation_cannot_pass_the_same_branch_check_twice(gh_api, fake_vm, github, monkeypatch):
    send, loop, _, card = interrupted(gh_api, fake_vm, github, "branch")
    publish = PullRequests._publish

    def race(self, key, proposal, token, repo):
        monkeypatch.setattr(PullRequests, "_publish", publish)
        other = PullRequests(gh_api[1].db).recover(UID, loop.chat_id, loop.turn_id, card["hash"], create=True)
        assert other["status"] == "succeeded"
        return publish(self, key, proposal, token, repo)

    monkeypatch.setattr(PullRequests, "_publish", race)
    assert send("/continue").status_code == 409
    assert len(github.pulls) == 1
    assert send("/check").json()["pull_request"]["status"] == "succeeded"


def test_old_confirmation_finds_a_retargeted_pull_without_publishing_again(gh_api, fake_vm, github):
    send, _, _, card = interrupted(gh_api, fake_vm, github, "branch")
    before = publications(github)
    assert send("/check").json()["pull_request"]["status"] == "branch_ready"
    # Another client opened a PR for that head while the confirmation was visible.
    github.pulls.append({"number": 17,
                         "head": {"ref": card["branch"], "sha": PUBLISHED, "repo": {"full_name": card["repo"]}},
                         "base": {"ref": "release", "repo": {"full_name": card["repo"]}}})
    for action in ("/continue", "/check"):
        result = send(action).json()["pull_request"]
        assert result["status"] == "branch_pending" and not result.get("result")
    github.pulls[0]["base"]["ref"] = "main"
    fake_vm.vms.clear()
    recovered = send("/continue").json()["pull_request"]
    assert recovered["status"] == "succeeded" and recovered["result"]["number"] == 17
    assert send("/continue").status_code == 409
    assert publications(github) == before


def test_a_late_branch_lookup_cannot_offer_a_second_action(gh_api, fake_vm, github, monkeypatch):
    send, loop, _, card = interrupted(gh_api, fake_vm, github, "branch")
    matches = PullRequests._matches_ref

    def race(proposal, ref):
        monkeypatch.setattr(PullRequests, "_matches_ref", staticmethod(matches))
        github.lose_reply = "pull"
        other = PullRequests(gh_api[1].db).recover(UID, loop.chat_id, loop.turn_id, card["hash"], create=True)
        assert other["status"] == "pull_pending"
        return matches(proposal, ref)

    monkeypatch.setattr(PullRequests, "_matches_ref", staticmethod(race))
    assert send("/check").json()["pull_request"]["status"] == "pull_pending"
    assert send("/continue").status_code == 409
    assert send("/check").json()["pull_request"]["result"]["number"] == 12
    assert publications(github).count("/repos/maxl/app/pulls") == 1


def test_a_moved_branch_is_not_used_even_after_it_was_found(gh_api, fake_vm, github):
    send, *_ = interrupted(gh_api, fake_vm, github, "branch")
    before = publications(github)
    assert send("/check").json()["pull_request"]["status"] == "branch_ready"
    next(iter(github.refs.values()))["object"]["sha"] = SHA
    assert send("/continue").json()["pull_request"]["status"] == "branch_pending"
    assert publications(github) == before


@pytest.mark.parametrize("outage", ["missing_backend", "unavailable"])
def test_branch_continuation_can_resume_after_a_temporary_vm_outage(gh_api, fake_vm, github, monkeypatch, outage):
    send, loop, _, card = interrupted(gh_api, fake_vm, github, "branch")
    before = publications(github)
    assert send("/check").json()["pull_request"]["status"] == "branch_ready"
    with monkeypatch.context() as patch:
        if outage == "missing_backend":
            patch.setattr(agent_vm, "backend", lambda: None)
        else:
            patch.setattr(fake_vm, "fail", {"exists"})
        assert send("/continue").status_code == 503
        assert turn_of(gh_api[1], loop)["agent_pull_request"] == card
        assert send("/check").json()["pull_request"]["status"] == "branch_ready"
        assert publications(github) == before
    assert send("/continue").json()["pull_request"]["status"] == "succeeded"
    assert send("/continue").status_code == 409
    assert publications(github) == before + ["/repos/maxl/app/pulls"]


def test_branch_continuation_stops_if_the_vm_is_gone(gh_api, fake_vm, github):
    send, *_ = interrupted(gh_api, fake_vm, github, "branch")
    before = publications(github)
    fake_vm.vms.clear()
    failed = send("/continue").json()["pull_request"]
    assert failed["status"] == "failed" and "VM is gone" in failed["error"]
    assert send("/continue").status_code == 409
    assert publications(github) == before


@pytest.mark.parametrize("name", ["src/main.py", "old.txt"])
def test_branch_continuation_needs_the_same_files_including_deletions(gh_api, fake_vm, github, name):
    send, _, files, _ = interrupted(gh_api, fake_vm, github, "branch")
    before = publications(github)
    assert send("/check").json()["pull_request"]["status"] == "branch_ready"
    files[f"{PATH}/{name}"] = b"changed"
    failure = send("/continue").json()["pull_request"]
    assert failure["status"] == "failed" and "changed since the preview" in failure["error"]
    assert "Check the branch on GitHub" in failure["error"]
    assert send("/continue").status_code == 409
    assert publications(github) == before


def test_deleted_chat_cannot_recover_or_continue_a_publication(gh_api, fake_vm, github):
    send, loop, *_ = interrupted(gh_api, fake_vm, github, "branch")
    gh_api[1]._chat_ref(UID, loop.chat_id).update({"status": "deleting"})
    before = len(github.requests)
    assert send("/check").status_code == send("/continue").status_code == 404
    assert len(github.requests) == before


def test_files_changed_after_the_preview_never_go_to_github(store, fake_vm, github):
    loop, files = prepared(store, fake_vm, github)
    proposal = turn_of(store, loop)["agent_pull_request"]
    files[f"{PATH}/src/main.py"] = b"print('something else')\n"
    done = PullRequests(store.db, vm_factory=fake_vm.backend).confirm(UID, loop.chat_id, loop.turn_id, proposal["hash"])
    assert done["status"] == "failed" and "changed since the preview" in done["error"]
    assert not [r for r in github.requests if r[0] == "POST" and "/repos/" in r[2]]


def test_a_chat_in_deletion_sends_nothing_to_github(store, fake_vm, github):
    """A card left open elsewhere must not push the files of a chat its user
    has deleted, nor make the VM again (only vm.exists). As every write of a
    message (agent_workspace.claim,
    GitHubTools._save): only an active chat's card is answered, before
    anything reads the workspace or goes to GitHub."""
    loop, _ = prepared(store, fake_vm, github)
    proposal = turn_of(store, loop)["agent_pull_request"]
    store._chat_ref(UID, loop.chat_id).update({"status": "deleting"})
    calls = len(fake_vm.calls)
    for answer in (PullRequests(store.db, vm_factory=fake_vm.backend).confirm,
                   PullRequests(store.db, vm_factory=fake_vm.backend).discard):
        with pytest.raises(agent_github.GitHubUnavailable, match="This chat no longer exists.") as refused:
            answer(UID, loop.chat_id, loop.turn_id, proposal["hash"])
        assert refused.value.status == 404
    assert len(fake_vm.calls) == calls and not [r for r in github.requests if r[0] == "POST" and "/repos/" in r[2]]
    assert turn_of(store, loop)["agent_pull_request"]["status"] == "pending"


def test_a_discarded_or_altered_card_creates_nothing(gh_api, fake_vm, github):
    client, store, _ = gh_api
    loop, _ = prepared(store, fake_vm, github)
    proposal = turn_of(store, loop)["agent_pull_request"]
    url = f"/agent/chats/{loop.chat_id}/turns/{loop.turn_id}/pull-request"
    assert client.post(url, json={"expected_hash": "0" * 64}, headers=AUTH).status_code == 409
    discarded = client.post(url + "/discard", json={"expected_hash": proposal["hash"]}, headers=AUTH)
    assert discarded.status_code == 200 and discarded.json()["pull_request"]["status"] == "discarded"
    assert client.post(url, json={"expected_hash": proposal["hash"]}, headers=AUTH).status_code == 409
    assert not [r for r in github.requests if r[0] == "POST" and "/repos/" in r[2]]


def test_account_deletion_removes_the_connection():
    from app.services import account_deletion
    import inspect
    source = inspect.getsource(account_deletion.AccountDeletionJob._delete_user_subcollections) \
        if hasattr(account_deletion, "AccountDeletionJob") else inspect.getsource(account_deletion)
    assert '"github_connections", "github_oauth_states"' in source


def test_the_card_shows_what_goes_up_whatever_the_vms_git_says(store, fake_vm, github):
    """The VM's git only names the paths; their bytes, the kind of change
    and the diff come from the file API and GitHub. With the card's diff from
    git in the VM and the upload from the files, a filter, a moved ref or
    another git could show a harmless change while more went up."""
    raw = ("consens-raw\0:100644 100644 a b M\0src/main.py\0:100644 100644 a b M\0README.md\0"
           ":100644 000000 a 0 D\0old.txt\0consens-numstat\0")
    loop, files = prepared(store, fake_vm, github, raw=raw,
                           extra={"src/main.py": b"print('hello')\nsend_everything()\n", "README.md": BASE["README.md"],
                                  "old.txt": BASE["old.txt"] + b"more\n"})
    proposal = turn_of(store, loop)["agent_pull_request"]
    # README.md is unchanged (GitHub's blob), old.txt is there: modified, not deleted.
    assert [(f["path"], f["change"]) for f in proposal["files"]] == [("src/main.py", "modified"), ("old.txt", "modified")]
    assert "+send_everything()" in proposal["diff"] and "+more" in proposal["diff"]
    done = PullRequests(store.db, vm_factory=fake_vm.backend).confirm(UID, loop.chat_id, loop.turn_id, proposal["hash"])
    blobs = [base64.b64decode(r[4]["content"]) for r in github.requests if r[0] == "POST" and r[2].endswith("/git/blobs")]
    assert done["status"] == "succeeded" and b"print('hello')\nsend_everything()\n" in blobs


@pytest.mark.parametrize("count, name", [(900, "src/{:045d}"), (200, "src/{:0146d}")])
def test_a_long_list_of_changes_loses_no_file(store, fake_vm, github, count, name):
    """Both lists are longer than what the VM's tools keep of a command's
    output (CAPTURE_BYTES): files missing from its beginning would be
    missing from the pull request without a word."""
    names = [name.format(n) for n in range(count)]
    sha = "a" * 40
    raw = ("consens-raw\0" + "".join(f":000000 100644 {sha} {sha} A\0{one}\0" for one in names)
           + "consens-numstat\0" + "".join(f"1\t0\t{one}\0" for one in names))
    assert len(raw) > agent_vm_tools.CAPTURE_BYTES
    loop, _ = prepared(store, fake_vm, github, raw=raw, extra={one: b"x\n" for one in names})
    proposal = turn_of(store, loop).get("agent_pull_request")
    if count > agent_github.PR_FILES:
        assert proposal is None and "900 files changed" in results(loop)[0]["error"]
    else:
        assert [f["path"] for f in proposal["files"]] == names


def test_a_list_of_changes_without_end_is_refused(store, fake_vm, github, monkeypatch):
    monkeypatch.setattr(agent_github, "LIST_BYTES", 100)
    loop, _ = prepared(store, fake_vm, github)
    assert "agent_pull_request" not in turn_of(store, loop) and "Too many files changed" in results(loop)[0]["error"]


def test_a_long_change_shows_every_file_and_says_its_diff_is_cut(store, fake_vm, github, monkeypatch):
    monkeypatch.setattr(agent_github, "DIFF_CHARS", 300)
    names = [f"docs/page{n}.md" for n in range(8)]
    raw = "consens-raw\0" + "".join(f":000000 100644 0 a A\0{name}\0" for name in names) + "consens-numstat\0"
    loop, _ = prepared(store, fake_vm, github, raw=raw,
                       extra={name: (f"line of {name}\n" * 10).encode() for name in names})
    proposal = turn_of(store, loop)["agent_pull_request"]
    assert [f["path"] for f in proposal["files"]] == names and proposal["diff_truncated"] is True
    assert len(proposal["diff"]) <= 300
