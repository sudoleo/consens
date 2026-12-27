"""Asset URLs must be content-addressed, in both modes.

Hand-maintained ``?v=`` marks have one failure mode: editing a file and
forgetting the bump serves a stale copy to returning users.
Nothing here may depend on a human remembering to change a string.
"""

from __future__ import annotations

import json
import re
from html import unescape

import pytest

from app.core import assets
from tests.asset_tree import own_asset_tree  # noqa: F401  (fixture)


@pytest.mark.parametrize("path", ["/app", "/app/watches"])
def test_app_html_cannot_cache_obsolete_bundle_urls(path):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from app.api.routers import pages

    app = FastAPI()
    app.include_router(pages.router)
    response = TestClient(app).get(path)
    assert response.status_code == 200
    assert response.headers["cache-control"] == "private, no-store"


@pytest.fixture(autouse=True)
def clear_asset_cache():
    assets._cache.clear()
    yield
    assets._cache.clear()


@pytest.fixture
def source_mode(monkeypatch):
    monkeypatch.setenv("FRONTEND_DEV", "1")


def test_bundles_json_lists_only_files_that_exist():
    config = json.loads(assets.BUNDLES_FILE.read_text(encoding="utf-8"))

    for group in config["groups"] + config["later"]:
        for sheet in group.get("styles", []):
            assert (assets.ROOT / sheet).is_file(), sheet
        if group.get("kind") == "module":
            assert (assets.ROOT / group["entry"]).is_file(), group["entry"]
            continue
        for entry in group["files"]:
            relative = entry if isinstance(entry, str) else entry["file"]
            assert (assets.ROOT / relative).is_file(), relative


def test_source_mode_serves_every_file_in_declared_order(source_mode):
    config = json.loads(assets.BUNDLES_FILE.read_text(encoding="utf-8"))
    expected = []
    for group in config["groups"]:
        if group.get("kind") == "module":
            expected.append("/" + group["entry"])
            continue
        for entry in group["files"]:
            expected.append("/" + (entry if isinstance(entry, str) else entry["file"]))

    served = [tag.src.split("?")[0] for tag in assets.frontend_assets().scripts]

    assert served == expected


def test_source_mode_marks_defer_and_module_per_group(source_mode):
    by_group: dict[str, list[assets.ScriptTag]] = {}
    for tag in assets.frontend_assets().scripts:
        by_group.setdefault(tag.group, []).append(tag)

    # The head group seeds state before the first paint and must stay blocking.
    assert all(not tag.defer and not tag.module for tag in by_group["head"])
    assert all(tag.defer and not tag.module for tag in by_group["app"])
    assert all(tag.module and not tag.defer for tag in by_group["firebase"])


def _urls_of_later_groups():
    return [url for group in assets.frontend_assets().later for url in group["scripts"] + group["styles"]]


def test_every_source_url_carries_a_content_hash(source_mode):
    for url in [tag.src for tag in assets.frontend_assets().scripts] + _urls_of_later_groups():
        assert re.search(r"\?v=[0-9a-f]{12}$", url), url


def test_later_groups_reach_the_page_as_one_file_each_and_no_tag():
    """static/js/later.js loads them from this list; a tag of their own would
    bring them back into the start."""
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from app.api.routers import pages

    config = json.loads(assets.BUNDLES_FILE.read_text(encoding="utf-8"))
    app = FastAPI()
    app.include_router(pages.router)
    client = TestClient(app)
    html = client.get("/app").text
    listed = json.loads(unescape(re.search(r'<meta id="laterGroups" data-groups="([^"]*)">', html)[1]))
    assert [group["name"] for group in listed] == [group["name"] for group in config["later"]]
    assert {"helper-window", "project-files"} <= {group["name"] for group in listed if group.get("afterInput")}
    for group in listed:
        assert len(group["scripts"]) == 1 and len(group["styles"]) <= 1
        assert all((assets.ROOT / url.lstrip("/")).is_file() for url in group["scripts"] + group["styles"])
        assert not any(f'src="{url}"' in html or f'href="{url}"' in html for url in group["scripts"] + group["styles"])


def test_what_brings_a_later_group_exists_in_the_page():
    """A selector nothing matches fails silently: the group then comes only
    once the page has come to rest."""
    config = json.loads(assets.BUNDLES_FILE.read_text(encoding="utf-8"))
    page = "".join(path.read_text(encoding="utf-8") for folder, pattern in (("static/js", "*.js"), ("templates", "**/*.html"))
                   for path in (assets.ROOT / folder).glob(pattern))
    for group in config["later"]:
        selectors = [*group.get("opens", []), *filter(None, [group.get("when")]), *(wake[1] for wake in group.get("wakes", []))]
        for named, attribute in re.findall(r"[.#]([A-Za-z][\w-]*)|\[([\w-]+)", " ".join(selectors)):
            in_script = re.sub(r"-(\w)", lambda match: match[1].upper(), attribute.removeprefix("data-"))
            assert (named or attribute) in page or (attribute and in_script in page), (group["name"], named or attribute)


def test_a_later_group_brings_its_sheet_with_its_own_page(monkeypatch):
    """The Watches page is drawn before its script runs: its sheet stands in
    the head, after the app's own, only there."""
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from app.api.routers import pages

    app = FastAPI()
    app.include_router(pages.router)
    client = TestClient(app)
    for path in ("/app", "/app/watches"):
        html = client.get(path).text
        for group in assets.frontend_assets().later:
            for url in group["styles"]:
                tag = f'<link rel="stylesheet" data-later href="{url}"'
                assert (tag in html) == (path in group["paths"]), (path, group["name"])
                if tag in html:
                    assert html.index(assets.frontend_assets().style) < html.index(tag)


def test_editing_a_file_changes_its_url(source_mode, own_asset_tree):
    target = own_asset_tree / "static" / "js" / "app-state.js"
    before = assets.asset_url("/static/js/app-state.js")
    target.write_bytes(target.read_bytes() + b"\n// touched by the test\n")
    assets._cache.clear()
    after = assets.asset_url("/static/js/app-state.js")

    assert before != after


def test_style_url_changes_when_an_imported_sheet_changes(source_mode, own_asset_tree):
    target = own_asset_tree / "static" / "css" / "shell.css"
    before = assets.frontend_assets().style
    # style.css itself is untouched -- only a file it @imports changes.
    target.write_bytes(target.read_bytes() + b"\n/* touched by the test */\n")
    assets._cache.clear()
    after = assets.frontend_assets().style

    assert before != after, "an @import edit must bust the aggregated sheet"


def test_built_mode_is_used_when_a_manifest_exists(monkeypatch):
    monkeypatch.delenv("FRONTEND_DEV", raising=False)
    if not assets.MANIFEST_FILE.exists():
        pytest.skip("no build output; run npm run build")

    built = assets.frontend_assets()

    assert built.built is True
    assert len(built.scripts) < 10, "the whole point is fewer requests"
    assert all(tag.src.startswith("/static/dist/") for tag in built.scripts)
    assert built.style.startswith("/static/dist/")


def test_built_mode_keeps_the_head_group_first_and_blocking(monkeypatch):
    monkeypatch.delenv("FRONTEND_DEV", raising=False)
    if not assets.MANIFEST_FILE.exists():
        pytest.skip("no build output; run npm run build")

    scripts = assets.frontend_assets().scripts

    assert scripts[0].group == "head"
    assert not scripts[0].defer
    assert [tag.group for tag in scripts] == [
        "head",
        "auth",
        "firebase",
        "demo",
        "app",
    ]


def test_dev_flag_overrides_an_existing_build(monkeypatch):
    monkeypatch.setenv("FRONTEND_DEV", "1")

    assert assets.frontend_assets().built is False


def test_asset_url_leaves_unknown_and_external_paths_alone():
    assert assets.asset_url("https://cdn.example/x.js") == "https://cdn.example/x.js"
    # A missing file must not take the page render down.
    assert assets.asset_url("/static/does-not-exist.png") == "/static/does-not-exist.png"


def test_no_manual_version_marks_are_left_in_the_app_template():
    html = (assets.ROOT / "templates" / "index.html").read_text(encoding="utf-8")

    hardcoded = re.findall(r'(?:src|href)="(/static[^"]*\?v=[^"]*)"', html)

    assert hardcoded == [], "index.html must not carry hand-maintained cache marks"


def test_no_manual_version_marks_hide_inside_app_javascript_imports():
    """A nested ESM import with a hand-written ``?v=`` stays stale in source
    mode because changing the dependency does not change its URL."""

    config = json.loads(assets.BUNDLES_FILE.read_text(encoding="utf-8"))
    sources = []
    for group in config["groups"] + config["later"]:
        if group.get("kind") == "module":
            sources.append(group["entry"])
        else:
            sources.extend(
                entry if isinstance(entry, str) else entry["file"]
                for entry in group["files"]
            )

    offenders = []
    pattern = re.compile(r'''(?:from\s+|import\s*\()?["']/static/[^"']+\?v=''' )
    for relative in sources:
        if pattern.search((assets.ROOT / relative).read_text(encoding="utf-8")):
            offenders.append(relative)

    assert offenders == []


@pytest.mark.parametrize(("entry", "nested"), [
    # public-pages.css -> public-tokens.css -> foundation.css
    ("/static/css/public-pages.css", "static/css/foundation.css"),
    # admin.js -> import ... from "/static/js/admin-api.js"
    ("/static/js/admin.js", "static/js/admin-api.js"),
])
def test_nested_import_change_changes_the_entry_url(entry, nested, source_mode, own_asset_tree):
    """Nested @import/ESM URLs carry no version of their own, so the entry
    URL must change when any file in its import closure changes. (In built
    mode a public stylesheet entry is served as its bundle instead, see
    below.)"""

    target = own_asset_tree / nested
    original = target.read_bytes()
    before = assets.asset_url(entry)
    target.write_bytes(original + b"\n/* touched by the test */\n")
    after = assets.asset_url(entry)
    target.write_bytes(original)

    assert re.search(r"\?v=[0-9a-f]{12}$", before)
    assert before != after
    assert assets.asset_url(entry) == before


def test_public_stylesheets_are_served_as_their_bundle_while_it_is_current(monkeypatch, own_asset_tree):
    """landing.css and public-pages.css reach typography.css through a
    three-level @import chain, every nested file revalidated on each visit
    before the first paint can happen. In built mode asset_url hands out
    the one inlined, hashed bundle -- but only while it still matches its
    sources, so an edit without `npm run build` serves the live sheet rather
    than stale CSS."""
    monkeypatch.delenv("FRONTEND_DEV", raising=False)
    if not assets.MANIFEST_FILE.exists():
        pytest.skip("no build output; run npm run build")

    for entry in ("/static/css/landing-chat.css", "/static/css/landing.css", "/static/css/public-pages.css"):
        url = assets.asset_url(entry)
        assert re.fullmatch(r"/static/dist/[a-z-]+\.[0-9a-f]{12}\.css", url), url
        css = (assets.ROOT / url.lstrip("/")).read_text(encoding="utf-8")
        assert "@import" not in css
        assert "../fonts/inter/InterVariable-latin." in css

    target = own_asset_tree / "static" / "css" / "foundation.css"
    original = target.read_bytes()
    target.write_bytes(original + b"\n/* touched by the test */\n")
    stale = assets.asset_url("/static/css/public-pages.css")
    target.write_bytes(original)
    assert re.fullmatch(r"/static/css/public-pages\.css\?v=[0-9a-f]{12}", stale)
    assert assets.asset_url("/static/css/public-pages.css").startswith("/static/dist/")

    monkeypatch.setenv("FRONTEND_DEV", "1")
    assert assets.asset_url("/static/css/landing.css").startswith("/static/css/landing.css?v=")
