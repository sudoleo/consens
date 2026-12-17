"""Every text of the iPhone app has its German (docs/ios-app.md, docs/i18n.md).

The app's texts are in two string catalogs: Localizable.xcstrings for its
views and alerts, InfoPlist.xcstrings for what iOS shows on its behalf (the
camera prompt). Xcode adds a key it finds in the code only when the project
is opened in Xcode, never in a build from the command line, so a text in the
code without its key would stay English unnoticed: this test finds it.
"""
import json
from pathlib import Path
import re

import pytest

ROOT = Path(__file__).resolve().parents[1]
APP = ROOT / "ios" / "Consens"
CATALOGS = ("Localizable.xcstrings", "InfoPlist.xcstrings")
# Literals SwiftUI and String(localized:) look up in Localizable.xcstrings.
LOCALIZED = re.compile(r'(?:String\(\s*localized:|\bText\(|\bButton\(|\bLabel\()\s*"((?:[^"\\\n]|\\.)*)"')


def catalog(name):
    return json.loads((APP / name).read_text(encoding="utf-8"))


@pytest.mark.parametrize("name", CATALOGS)
def test_every_text_has_its_german(name):
    data = catalog(name)
    assert data["sourceLanguage"] == "en"
    missing = [
        key for key, entry in data["strings"].items()
        if not entry.get("localizations", {}).get("de", {}).get("stringUnit", {}).get("value", "").strip()
        or entry["localizations"]["de"]["stringUnit"].get("state") != "translated"
    ]
    assert not missing, f"{name}: no German for {missing}"


def test_every_text_in_the_code_is_in_the_catalog():
    keys = set(catalog("Localizable.xcstrings")["strings"])
    used = {text for path in APP.rglob("*.swift") for text in LOCALIZED.findall(path.read_text(encoding="utf-8"))}
    assert used, "the pattern finds no text: it no longer fits the code"
    assert not used - keys, f"not in Localizable.xcstrings: {sorted(used - keys)}"
    assert not keys - used, f"in Localizable.xcstrings, used nowhere: {sorted(keys - used)}"


def test_the_camera_prompt_is_the_one_ios_shows():
    config = (ROOT / "ios" / "Config" / "Consens.xcconfig").read_text(encoding="utf-8")
    english = re.search(r"^INFOPLIST_KEY_NSCameraUsageDescription = (.+)$", config, re.M)[1]
    entry = catalog("InfoPlist.xcstrings")["strings"]["NSCameraUsageDescription"]
    assert entry["localizations"]["en"]["stringUnit"]["value"] == english
