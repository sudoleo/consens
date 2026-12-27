"""The iOS simulator beside the chat, for real (docs/connect.md, "Der
Simulator"): the built page, the app with its Firestore emulator, the program
with its own line, Xcode and a device of its own. Only the words of the plan are
played (tests/connect/fake_driver.mjs). It takes a Mac with Xcode, so nobody
else runs it. CONSENS_TEST_SIMULATOR names a device that is there already.
"""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys

import pytest
from playwright.sync_api import expect
from test_connect_checks_real import Computer, ask, empty_account
from test_connect_access import ask_before_commands
from test_connect_frontend import DARK, DESKTOP, PHONE, shot, suffix
from test_connect_projects_real import begin
from test_connect_real import serving

from tests.e2e_worker import port

ROOT = Path(__file__).resolve().parents[2]
PORT = port(8058)


def simctl(*args):
    return subprocess.run(["xcrun", "simctl", *args], capture_output=True, text=True, timeout=240)


pytestmark = pytest.mark.skipif(sys.platform != "darwin" or not shutil.which("xcrun") or simctl("help").returncode != 0, reason="Needs a Mac with Xcode")


@pytest.fixture(scope="module")
def phone():
    given = os.environ.get("CONSENS_TEST_SIMULATOR")
    if given:
        yield given
        return
    made = simctl("create", "consens-test", "com.apple.CoreSimulator.SimDeviceType.iPhone-17").stdout.strip()
    assert made
    yield made
    simctl("shutdown", made)
    simctl("delete", made)


@pytest.fixture()
def served(tmp_path, monkeypatch):
    empty_account()
    (tmp_path / "work").mkdir()
    monkeypatch.setenv("CONSENS_TEST_FOLDER", str(tmp_path / "work"))
    with serving(tmp_path, port=PORT, CONNECT_CHATGPT="all") as (base, log):
        computer = Computer(base, "")
        try:
            yield base, computer
        finally:
            shown = (computer.home / "log.txt").read_text(encoding="utf-8")
            computer.close()
            print(shown[-3000:], log.read_text(encoding="utf-8")[-3000:])
    empty_account()


def use(page, *steps):
    ask(page, f"use {json.dumps(steps, ensure_ascii=False)}")


def pictured(page):
    page.wait_for_function("() => { const one = document.querySelector('.simulator-picture'); return one && !one.hidden && one.width > 200; }", timeout=30_000)
    page.wait_for_timeout(700)


def tap(page, x, y, touch):
    box = page.locator(".simulator-screen").bounding_box()
    x, y = box["x"] + x * box["width"], box["y"] + y * box["height"]
    page.touchscreen.tap(x, y) if touch else page.mouse.click(x, y)


def turns(computer):
    return json.dumps(computer.turns()[-1], ensure_ascii=False)


@pytest.mark.parametrize("view", [DESKTOP, DARK, PHONE], ids=suffix)
def test_the_app_of_an_answer_beside_the_chat(browser, served, phone, view):
    base, computer = served
    page, tag, touch = begin(browser, base, view, "claude:opus"), suffix(view), view[0] < 700
    use(page, ["run_in_simulator", {"command": f"sh '{ROOT}/tests/connect/simulator_app/build.sh' .", "app": "Coffee.app", "device": phone}],
        ["use_simulator", {"steps": [{"do": "tap", "x": 322, "y": 459}]}])
    line = page.locator(".simulator-lines")
    expect(line).to_contain_text("Coffee", timeout=120_000)
    assert "cups: 4" in turns(computer)
    assert page.locator(".simulator-device").count() == 0, "nothing opens by itself"
    shot(page, f"simulator-1-antwort-{tag}")

    line.get_by_role("button").click()
    pictured(page)
    shot(page, f"simulator-2-offen-{tag}")

    # The person taps, types and turns it.
    tap(page, .5, .328, touch)
    page.wait_for_timeout(500)
    if touch:
        page.locator("[data-tool=home]").tap()
        page.wait_for_timeout(1500)
        shot(page, f"simulator-3-home-{tag}")
        page.locator("#connectPanel .agent-sidebar-close:visible").last.tap()
        page.wait_for_timeout(500)
    else:
        tap(page, .5, .632, touch)
        page.wait_for_timeout(900)
        page.keyboard.insert_text("Kakao")
        page.keyboard.press("Enter")
        page.wait_for_timeout(1200)
        # The device may start in either appearance, regardless of the web theme.
        dark = page.locator("[data-tool=dark]")

        def appearance():
            result = simctl("ui", phone, "appearance")
            assert result.returncode == 0, result.stderr
            value = result.stdout.strip()
            assert value in ("light", "dark"), value
            return value

        def switch_to(value):
            dark.click()
            expect(dark).to_have_attribute("aria-pressed", "true" if value == "dark" else "false", timeout=15_000)
            assert appearance() == value

        initial = appearance()
        expect(dark).to_have_attribute("aria-pressed", "true" if initial == "dark" else "false")
        switch_to("light" if initial == "dark" else "dark")
        page.wait_for_timeout(1200)
        shot(page, f"simulator-3-benutzt-{tag}")
        page.locator("[data-tool=turn]").click()
        page.wait_for_timeout(1800)
        shot(page, f"simulator-4-quer-{tag}")
        switch_to(initial)
        for _ in range(3):
            page.locator("[data-tool=turn]").click()
            page.wait_for_timeout(700)
        page.wait_for_timeout(900)
        # A part of the app for the next message.
        page.locator("[data-tool=point]").click()
        # A tap before the simulator has reported its elements cannot select a part.
        expect(page.locator(".is-pointing .simulator-stage:not(.is-reading)")).to_be_visible(timeout=10_000)
        tap(page, .5, .328, touch)
        expect(page.locator(".project-pick")).to_contain_text("Add a cup")
        shot(page, f"simulator-5-zeigen-{tag}")
        page.locator(".project-pick .is-main").click()
        page.locator("[data-tool=shot]").click()
        page.wait_for_timeout(1500)
        page.locator(".simulator-choose").click()
        shot(page, f"simulator-6-nachricht-{tag}")
        page.keyboard.press("Escape")

    # The AI sees what the person did.
    use(page, ["use_simulator", {}])
    page.wait_for_timeout(3000)
    said = turns(computer)
    if not touch:
        assert "Kakao" in said
        assert "in the iOS simulator:" in said
        assert "The person used the simulator themselves" in said
    page.context.close()


def test_a_chat_of_one_folder_asks_before_the_app_comes_in(browser, served, phone):
    base, computer = served
    page = begin(browser, base, DESKTOP, "claude:opus", level="folder")
    ask_before_commands(page)
    use(page, ["run_in_simulator", {"command": f"sh '{ROOT}/tests/connect/simulator_app/build.sh' .", "app": "Coffee.app", "device": phone}],
        ["use_simulator", {"steps": [{"do": "tap", "x": 322, "y": 459}]}])
    card = page.locator(".agent-hold")
    expect(card).to_contain_text("build.sh", timeout=30_000)
    shot(page, "simulator-7-frage")
    expect(page.locator(".simulator-lines")).to_have_count(0)
    card.locator(".agent-hold-continue").click()
    # One yes for the app and for using it.
    expect(page.locator(".simulator-lines")).to_contain_text("Coffee", timeout=120_000)
    assert "cups: 4" in turns(computer)
    page.context.close()
