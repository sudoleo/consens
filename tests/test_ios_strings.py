"""Every text of the iPhone app, its widget and its share extension has its German (docs/ios-app.md, docs/i18n.md).

Each target has two string catalogs: Localizable.xcstrings for its views,
alerts and intents, InfoPlist.xcstrings for what iOS shows on its behalf
(the camera prompt, the widget's name). Xcode adds a key it finds in the
code only when the project is opened in Xcode, never in a build from the
command line, so a text in the code without its key would stay English
unnoticed: this test finds it.
"""
import json
from pathlib import Path
import re

import pytest

from app.core import web_app
from app.services import apns, push

ROOT = Path(__file__).resolve().parents[1]
APP = ROOT / "ios" / "Consens"
WIDGET = ROOT / "ios" / "ConsensWidget"
SHARE = ROOT / "ios" / "ConsensShare"
TARGETS = (APP, WIDGET, SHARE)
CATALOGS = ("Localizable.xcstrings", "InfoPlist.xcstrings")
LITERAL = r'\s*"((?:[^"\\\n]|\\.)*)"'
# Literals SwiftUI and String(localized:) look up in Localizable.xcstrings.
LOCALIZED = re.compile(r'(?:String\(\s*localized:|\bText\(|\bButton\(|\bLabel\()' + LITERAL)
# The widget's further places: its name and description in the gallery and
# the refresh intent's title.
WIDGET_LOCALIZED = re.compile(
    r'(?:\.configurationDisplayName\(|\.description\(|LocalizedStringResource = )' + LITERAL)
# The app's intents and shortcuts (Shortcuts.swift), by the arguments that
# hold a text.
APP_LOCALIZED = re.compile(
    r'(?:LocalizedStringResource = |IntentDescription\(|Summary\(|\btitle: |requestValueDialog: |shortTitle: )' + LITERAL)
# A parameter in a summary: "Ask \\(\\.$question)" is "Ask ${question}".
PARAMETER = re.compile(r"\\\(\\\.\$(\w+)\)")
# An interpolation in the code is a format specifier in the catalog's key:
# "\(count) items" is "%lld items", "\(text) ago" is "%@ ago".
INTERPOLATION = re.compile(r"\\\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)")
# The key holds the characters the escapes stand for: "\u{00A0}" is a
# no-break space in the catalog, which keeps a word with what follows it.
ESCAPE = re.compile(r"\\(?:u\{([0-9A-Fa-f]{1,8})\}|(.))")
ESCAPED = {"n": "\n", "t": "\t", "r": "\r", "0": "\0"}
SPECIFIER = re.compile(r"%(?:\d+\$)?(?:lld|ld|d|@|f|\.\d+f)")


def catalog(target, name):
    return json.loads((target / name).read_text(encoding="utf-8"))


def texts(target):
    pattern_sets = [LOCALIZED, WIDGET_LOCALIZED if target == WIDGET else APP_LOCALIZED]
    return {
        ESCAPE.sub(unescape, INTERPOLATION.sub("{}", PARAMETER.sub(r"${\1}", text)))
        for path in target.rglob("*.swift")
        for pattern in pattern_sets
        for text in pattern.findall(path.read_text(encoding="utf-8"))
    }


def unescape(match):
    code, char = match.groups()
    return chr(int(code, 16)) if code else ESCAPED.get(char, char)


@pytest.mark.parametrize("target", TARGETS, ids=lambda target: target.name)
@pytest.mark.parametrize("name", CATALOGS)
def test_every_text_has_its_german(target, name):
    data = catalog(target, name)
    assert data["sourceLanguage"] == "en"
    missing = [
        key for key, entry in data["strings"].items()
        if not entry.get("localizations", {}).get("de", {}).get("stringUnit", {}).get("value", "").strip()
        or entry["localizations"]["de"]["stringUnit"].get("state") != "translated"
    ]
    assert not missing, f"{name}: no German for {missing}"


@pytest.mark.parametrize("target", TARGETS, ids=lambda target: target.name)
def test_every_text_in_the_code_is_in_the_catalog(target):
    keys = {SPECIFIER.sub("{}", key) for key in catalog(target, "Localizable.xcstrings")["strings"]}
    if target == APP:
        # The server names these in a notification, "running" with a display it starts (app/services/apns.py).
        keys -= {f"push.{kind}" for kind in (*push.KINDS, "running")}
    used = texts(target)
    assert used, "the pattern finds no text: it no longer fits the code"
    assert not used - keys, f"not in Localizable.xcstrings: {sorted(used - keys)}"
    assert not keys - used, f"in Localizable.xcstrings, used nowhere: {sorted(keys - used)}"


def test_a_german_text_keeps_the_placeholders_of_its_english_one():
    for target in TARGETS:
        for key, entry in catalog(target, "Localizable.xcstrings")["strings"].items():
            german = entry["localizations"]["de"]["stringUnit"]["value"]
            assert sorted(SPECIFIER.findall(german)) == sorted(SPECIFIER.findall(key)), key


def test_the_camera_prompt_is_the_one_ios_shows():
    config = (ROOT / "ios" / "Config" / "Consens.xcconfig").read_text(encoding="utf-8")
    english = re.search(r"^INFOPLIST_KEY_NSCameraUsageDescription = (.+)$", config, re.M)[1]
    entry = catalog(APP, "InfoPlist.xcstrings")["strings"]["NSCameraUsageDescription"]
    assert entry["localizations"]["en"]["stringUnit"]["value"] == english


@pytest.mark.parametrize("target", (WIDGET, SHARE), ids=lambda target: target.name)
def test_an_extension_is_named_as_the_app(target):
    config = (ROOT / "ios" / "Config" / f"{target.name}.xcconfig").read_text(encoding="utf-8")
    english = re.search(r"^INFOPLIST_KEY_CFBundleDisplayName = (.+)$", config, re.M)[1]
    entry = catalog(target, "InfoPlist.xcstrings")["strings"]["CFBundleDisplayName"]
    assert {unit["stringUnit"]["value"] for unit in entry["localizations"].values()} == {english}


def test_a_notification_says_the_same_as_in_a_browser():
    words = json.loads(re.search(r"const WORDS = (\{.*?\});", web_app.push_worker())[1])
    strings = catalog(APP, "Localizable.xcstrings")["strings"]
    for kind in push.KINDS:
        assert apns.payload(kind, "c")["aps"]["alert"]["loc-key"] == f"push.{kind}"
        said = {language: unit["stringUnit"]["value"]
                for language, unit in strings[f"push.{kind}"]["localizations"].items()}
        assert said == {language: words[language][kind] for language in ("en", "de")}


def test_a_display_the_server_starts_has_its_words_and_its_type(monkeypatch):
    sent = []
    monkeypatch.setattr(apns, "_post", lambda device, message, headers, **how: sent.append(message["aps"]))
    for content in ({"working": 1}, {"waiting": 1}):
        apns.start_live({}, key="k", content=content, stale=1, ttl=1)
    strings = catalog(APP, "Localizable.xcstrings")["strings"]
    for aps, kind in zip(sent, ("running", "waiting"), strict=True):
        assert aps["alert"]["body"] == {"loc-key": f"push.{kind}"} and set(strings[f"push.{kind}"]["localizations"]) == {"en", "de"}
        kit = (ROOT / "ios/ConsensKit/Sources/ConsensKit" / f"{aps['attributes-type']}.swift").read_text(encoding="utf-8")
        assert f"struct {aps['attributes-type']}: Codable" in kit
        assert all(f"let {name}: String" in kit for name in aps["attributes"])


def test_siri_knows_every_phrase_in_german():
    strings = catalog(APP, "AppShortcuts.xcstrings")["strings"]
    code = (APP / "Shortcuts.swift").read_text(encoding="utf-8")
    phrases = {
        text.replace("\\(.applicationName)", "${applicationName}")
        for group in re.findall(r"phrases: \[([^\]]*)\]", code)
        for text in re.findall(LITERAL, group)
    }
    english = {
        value for entry in strings.values()
        for value in entry["localizations"]["en"]["stringSet"]["values"]
    }
    assert phrases and phrases == english
    for key, entry in strings.items():
        german = entry["localizations"]["de"]["stringSet"]["values"]
        # iOS drops a phrase that does not name the app.
        assert german and all("${applicationName}" in value for value in german), key


def test_the_icons_menu_has_its_titles_in_the_catalog():
    plist = (ROOT / "ios" / "Config" / "Info.plist").read_text(encoding="utf-8")
    titles = re.findall(r"<key>UIApplicationShortcutItemTitle</key>\s*<string>([^<]+)</string>", plist)
    assert titles and set(titles) <= set(catalog(APP, "InfoPlist.xcstrings")["strings"])
