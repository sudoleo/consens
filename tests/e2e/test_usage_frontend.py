"""The page Usage in the built app (docs/connect.md "Nutzung"): the limits,
what the plans used by day, model and kind, and what it says while there is
nothing to count. The computer and its numbers are invented."""
import json
import random
import re
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urlsplit

import pytest
from playwright.sync_api import expect
from test_connect_frontend import (  # noqa: F401 - pytest finds the server here
    CHATS, DARK, DESKTOP, MAC, PHONE, PHONE_DARK, SAVED, Computer, _iso, _json, device, open_app, phase4_server, provider, shot, suffix)

VIEWS = pytest.mark.parametrize("view", [DESKTOP, DARK, PHONE, PHONE_DARK], ids=suffix)
PRICES = json.loads((Path(__file__).parents[2] / "app/services/api_prices.json").read_text(encoding="utf-8"))
SECOND = "d" * 32
# plan, model, millions of tokens on a day of work, share of the chats of consens, tokens of one request
MODELS = [(0, "claude-opus-5-6", 210, 0.55, 118_000), (0, "claude-sonnet-5-6", 34, 0.2, 64_000), (0, "claude-haiku-5-5", 9, 0.1, 21_000),
          (1, "gpt-6.3-astra", 96, 0.45, 132_000), (1, "gpt-6.2-sol", 22, 0.7, 58_000), (1, "gpt-6-luna", 6, 0.9, 17_000)]


def parts(tokens, dice):
    """Of 1000 tokens about 930 come from the cache, as with a long conversation."""
    output, fresh, written = (int(tokens * share * dice.uniform(0.7, 1.3)) for share in (0.007, 0.012, 0.045))
    return [fresh, tokens - output - fresh - written, written, 0, output]


def spent(now=None, *, models=MODELS, days=90, scale=1.0, seed=6, zone=timezone.utc):
    """What a computer answers (connect/spent.mjs summary)."""
    now, dice = now or datetime.now(timezone.utc), random.Random(seed)
    local = now.astimezone(zone)
    answer = {"now": int(now.timestamp() * 1000), "today": local.strftime("%Y-%m-%d"), "hours": [], "days": [], "sessions": []}
    this_hour = now.replace(minute=0, second=0, microsecond=0)
    for back in range(days - 1, -1, -1):
        date = local - timedelta(days=back)
        work = scale * (0.22 if date.weekday() > 4 else 1.0) * (0.45 + 0.55 * (days - back) / days) * dice.uniform(0.6, 1.3) * (0.4 if not back else 1)
        for plan, model, millions, ours, size in models:
            tokens = int(millions * 1e6 * work * dice.uniform(0.65, 1.3))
            if tokens < 2e6 and dice.random() < 0.5:
                continue
            for own, share in ((1, ours), (0, 1 - ours)):
                answer["days"].append([date.strftime("%Y-%m-%d"), plan, model, own, 0, 0, *parts(int(tokens * share), dice), max(1, int(tokens * share / size))])
    for back in range(23, -1, -1):
        hour = this_hour - timedelta(hours=back)
        awake = 0.04 if hour.astimezone(zone).hour < 8 else 1
        for plan, model, millions, ours, size in models[:4]:
            tokens = int(scale * millions * 1e6 / 11 * awake * dice.uniform(0.35, 1.4))
            answer["hours"].append([int(hour.timestamp() * 1000), plan, model, 1 if dice.random() < ours else 0, 0, 0, *parts(tokens, dice), max(1, tokens // size)])
    for days_, many in ((1, 7), (7, 31), (30, 118), (90, 327)):
        answer["sessions"] += [[days_, 0, 1, int(many * 0.4 * scale) + 1], [days_, 0, 0, int(many * 0.25 * scale) + 1], [days_, 1, 1, int(many * 0.2 * scale) + 1], [days_, 1, 0, int(many * 0.15 * scale) + 1]]
    return answer


def consens(days=90):
    dice, now = random.Random(3), datetime.now(timezone.utc)
    return [{"day": (now - timedelta(days=back)).strftime("%Y-%m-%d"), "requests": dice.randint(4, 40), "tokens": [90_000, 240_000, 30_000, dice.randint(4_000, 30_000)]}
            for back in range(days - 1, -1, -1) if dice.random() < 0.6]


def limits():
    claude = [{"window": "five_hour", "used": 0.38, "resets_at": _iso(hours=1.4)}, {"window": "seven_day", "used": 0.52, "resets_at": _iso(days=2.6)}]
    chatgpt = [{"window": "five_hour", "used": 0.12, "resets_at": _iso(hours=3.2)}, {"window": "seven_day", "used": 0.71, "resets_at": _iso(days=3.4)}]
    return {name: {**provider(name), "plan": plan, "usage": usage, "usage_at": _iso(minutes=-1)} for name, plan, usage in (("claude", "max", claude), ("chatgpt", "pro", chatgpt))}


def mac(**more):
    return {**device(**limits()), "usage": 2, **more}


class Spender(Computer):
    """A program that tells what the plans used (connect/spent.mjs)."""

    def __init__(self, *devices, answers=None, own=None, **more):
        super().__init__(*(devices or [mac()]), chats=CHATS, saved=SAVED, **more)
        self.answers = answers if answers is not None else {MAC: [spent()]}
        self.own, self.asked = consens() if own is None else own, []

    def routes(self):
        # The shared helper answers "**/usage", which is this page's address as well.
        return {**super().routes(), "**/app/usage": lambda route: route.continue_(), "**/api/my/usage": lambda route: _json(route, {"prices": {name: PRICES[name] for name in ("as_of", "sources", "models")}, "consens": self.own})}

    def reach(self, route):
        _, _, _, owner, *rest = urlsplit(route.request.url).path.split("/")
        found = next((item for item in self.devices if item["id"] == owner), None)
        if rest != ["usage", "history"] or not found or not found["online"]:
            return super().reach(route)
        self.asked.append((owner, route.request.post_data_json))
        said = self.answers.get(owner)
        if not said:
            return _json(route, {"error": "x", "code": "not_found"}, 404)
        answer = said.pop(0) if len(said) > 1 else said[0]
        return _json(route, {"plans": ["claude", "chatgpt"], "revision": "one", **answer})


def usage(browser, server, view=DESKTOP, computer=None, path="/app/usage", **more):
    context, page = open_app(browser, server, computer or Spender(), view, path=path, ready="() => App.connect?.fresh() === true && Boolean(App.usagePage)" if path == "/app/usage" else "() => App.connect?.fresh() === true", **more)
    return context, page


def counted(page):
    expect(page.locator("#usagePage .usage-big")).not_to_have_text("–")
    page.wait_for_timeout(700)


@VIEWS
def test_the_page_stands_with_limits_sum_and_curve(browser, phase4_server, view):
    context, page = usage(browser, phase4_server, view)
    try:
        counted(page)
        said = page.locator("#usagePage")
        expect(said.locator("h1")).to_have_text("Nutzung")
        assert [node.strip() for node in said.locator(".usage-limit-head b").all_text_contents()] == ["Claude", "ChatGPT", "consens"]
        expect(said.locator(".usage-gauge")).to_have_count(5)
        expect(said.locator(".usage-big")).to_have_text(re.compile(r"^[\d,.]+\s(Mrd|Mio)\.$"))
        expect(said.locator(".usage-plan-name")).to_have_text(["Claude", "ChatGPT"])
        expect(said.locator(".usage-row-name").first).to_have_text("Opus 5.6")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), "nothing hangs over the edge"
        shot(page, f"nutzung-tokens-{suffix(view)}")
        said.get_by_role("radio", name="API-Wert").click()
        expect(said.locator(".usage-big")).to_have_text(re.compile(r"^[\d.]+\s\$$"))
        shot(page, f"nutzung-api-wert-{suffix(view)}")
    finally:
        context.close()


@VIEWS
def test_gemini_has_a_weekly_reading_but_no_local_log(browser, phase4_server, view):
    from test_connect_gemini_frontend import ALL, gemini

    record = mac()
    record["providers"]["gemini"] = {**gemini(), "usage": [{"window": "seven_day", "used": 0.0208, "resets_at": _iso(days=3)}]}
    context, page = usage(browser, phase4_server, view, Spender(record, access=ALL))
    try:
        counted(page)
        said = page.locator("#usagePage")
        expect(said.locator(".usage-limit-head b")).to_have_text(["Claude", "ChatGPT", "Gemini", "consens"])
        expect(said.locator(".usage-limit").filter(has_text="Gemini")).to_contain_text(re.compile(r"97,92\s*% übrig"))
        live = said.locator(".usage-live")
        expect(live).to_be_visible()
        expect(live).to_contain_text(re.compile(r"2,08\s*% des Wochenlimits verbraucht"))
        expect(live).to_contain_text("Google meldet nur die aktuellen Limits")
        expect(said.locator(".usage-source input")).to_have_count(2)
        said.get_by_role("radio", name="API-Wert").click()
        said.get_by_role("radio", name="7 Tage", exact=True).click()
        expect(said.locator(".usage-plan-name")).to_have_text(["Claude", "ChatGPT"])
        expect(live).to_contain_text("2,08")
        live.scroll_into_view_if_needed()
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        shot(page, f"nutzung-gemini-{suffix(view)}")
    finally:
        context.close()


def test_the_way_in_from_the_limits_and_back(browser, phase4_server):
    context, page = usage(browser, phase4_server, path="/app")
    try:
        page.locator("#quotaTrigger").click()
        page.locator("#sidebarQuota").get_by_role("button", name="Nutzung ansehen").click()
        expect(page.locator("#usagePage")).to_be_visible()
        expect(page.locator("#sidebarQuota")).to_be_hidden()
        assert urlsplit(page.url).path == "/app/usage"
        page.go_back()
        expect(page.locator("#usagePage")).to_be_hidden()
        expect(page.locator("#questionInput")).to_be_visible()
        page.keyboard.press("Meta+k")
        page.keyboard.type("Verbrauch")
        page.keyboard.press("Enter")
        expect(page.locator("#usagePage")).to_be_visible()
        page.locator("#newRunButton").click()
        expect(page.locator("#usagePage")).to_be_hidden()
    finally:
        context.close()


def test_the_curve_answers_mouse_and_keyboard(browser, phase4_server):
    context, page = usage(browser, phase4_server)
    try:
        counted(page)
        curve = page.locator(".usage-chart")
        box = curve.bounding_box()
        page.mouse.move(box["x"] + box["width"] * 0.55, box["y"] + 100)
        readout = page.locator(".usage-readout")
        expect(readout).to_be_visible()
        expect(readout.locator(".usage-readout-row")).to_have_count(3)
        inside = readout.bounding_box()
        assert inside["x"] >= box["x"] and inside["x"] + inside["width"] <= box["x"] + box["width"]
        shot(page, "nutzung-kurve-gezeigt")
        page.mouse.move(5, 5)
        expect(readout).to_be_hidden()
        page.get_by_role("radio", name="API-Wert").focus()
        page.keyboard.press("Tab")
        expect(curve).to_be_focused()
        expect(readout.locator(".usage-readout-day")).to_have_text("Heute bis jetzt")
        page.keyboard.press("ArrowLeft")
        expect(readout.locator(".usage-readout-day")).not_to_have_text("Heute bis jetzt")
        assert "Claude" in curve.get_attribute("aria-valuetext")
        page.keyboard.press("Escape")
        expect(readout).to_be_hidden()
    finally:
        context.close()


def test_nothing_moves_while_the_computer_still_counts(browser, phase4_server):
    half = {**spent(scale=0.4), "reading": {"done": 40, "total": 100, "from": 0}}
    context, page = usage(browser, phase4_server, computer=Spender(answers={MAC: [half, half, spent()]}))
    try:
        expect(page.locator("#usagePageState")).to_have_text("Zählt noch, 40 %")
        counted(page)
        places = "() => [...document.querySelectorAll('.usage-main, .usage-chart > svg, .usage-halves, .usage-plan, .usage-table-part')].map(node => Math.round(node.getBoundingClientRect().top))"
        before, first = page.evaluate(places), page.locator(".usage-big").text_content()
        expect(page.locator("#usagePageState")).to_have_text("", timeout=8000)
        expect(page.locator(".usage-big")).not_to_have_text(first)
        assert page.evaluate(places) == before
    finally:
        context.close()


def test_only_the_fresh_numbers_are_shown(browser, phase4_server):
    """The previous visit cannot vouch for a computer’s current selection."""
    class Thinks(Spender):
        def reach(self, route):
            if route.request.url.endswith("/usage/history"):
                time.sleep(0.4)
            return super().reach(route)

    def look():
        page.locator("#quotaTrigger").click()
        page.locator("#sidebarQuota").get_by_role("button", name="Nutzung ansehen").click()
        expect(page.locator(".usage-big")).to_have_text(re.compile(r"\d"))

    computer = Thinks(answers={MAC: [spent(scale=0.2)]})
    context, page = usage(browser, phase4_server, computer=computer, path="/app")
    try:
        look()
        before = page.locator(".usage-big").text_content()
        computer.answers = {MAC: [spent(scale=3)]}
        page.goto(f"{phase4_server}/app")
        page.wait_for_function("() => App.connect?.fresh() === true")
        look()
        expect(page.locator(".usage-big")).not_to_have_text(before)
    finally:
        context.close()


def test_money_never_stands_beside_what_consens_pays(browser, phase4_server):
    context, page = usage(browser, phase4_server)
    try:
        counted(page)
        page.get_by_role("radio", name="API-Wert").click()
        own = page.locator(".usage-own")
        expect(own).to_contain_text("Anfragen")
        assert not re.search(r"[$€]|Euro|Dollar", own.inner_text())
        assert not re.search(r"[$€]", page.locator(".usage-limits").inner_text())
        assert "€" not in page.locator("#usagePage").inner_text()
    finally:
        context.close()


def test_a_model_without_a_price_is_named_and_not_guessed(browser, phase4_server):
    models = [MODELS[0], (1, "gpt-7-nova", 50, 0.5, 90_000)]
    context, page = usage(browser, phase4_server, computer=Spender(answers={MAC: [spent(models=models)]}))
    try:
        counted(page)
        page.get_by_role("radio", name="API-Wert").click()
        expect(page.locator(".usage-missing")).to_have_text("Ohne GPT-7 Nova: Dafür ist kein Listenpreis bekannt.")
        expect(page.locator(".usage-table tbody tr", has_text="GPT-7 Nova").locator("td").last).to_have_text("–")
    finally:
        context.close()


def test_several_computers_add_up_and_can_be_seen_alone(browser, phase4_server):
    studio = {**mac(), "id": SECOND, "name": "Mac Studio"}
    context, page = usage(browser, phase4_server, computer=Spender(mac(), studio, answers={MAC: [spent()], SECOND: [spent(scale=0.3, seed=9)]}))
    try:
        counted(page)
        both = page.locator(".usage-big").text_content()
        page.locator(".usage-computer").select_option(label="Mac Studio")
        expect(page.locator(".usage-big")).not_to_have_text(both)
        page.locator(".usage-computer").select_option(label="Alle Computer")
        expect(page.locator(".usage-big")).to_have_text(both)
    finally:
        context.close()


def test_a_computer_that_left_while_it_counted_counts_no_more(browser, phase4_server):
    half = {**spent(scale=0.4), "reading": {"done": 40, "total": 100, "from": 0}}
    computer = Spender(mac(), {**mac(), "id": SECOND, "name": "Mac Studio"}, answers={MAC: [half], SECOND: [spent()]})
    context, page = usage(browser, phase4_server, computer=computer)
    try:
        expect(page.locator("#usagePageState")).to_have_text("Zählt noch, 40 %")
        computer.devices[0]["online"] = False
        page.evaluate("() => App.connect.load({ force: true })")
        expect(page.locator("#usagePageState")).to_contain_text("MacBook Pro ist aus")
    finally:
        context.close()


@pytest.mark.parametrize("state", ["none", "old", "away", "empty"])
def test_without_numbers_it_says_why(browser, phase4_server, state):
    nothing = {**spent(), "hours": [], "days": [], "sessions": []}
    old = mac(usage=1)
    computers = {"none": Spender(mac()), "old": Spender(old), "away": Spender(mac(online=False)), "empty": Spender(answers={MAC: [nothing]})}
    computer = computers[state]
    if state == "none":
        computer.devices = []
    context, page = usage(browser, phase4_server, computer=computer)
    try:
        words = {"none": "Verbinde Claude oder ChatGPT", "old": "sobald sich das consens-Programm", "away": "Dein Computer ist aus", "empty": "In dieser Zeit wurde nichts verbraucht."}[state]
        expect(page.locator("#usagePage")).to_contain_text(words)
        assert not [ask for ask in computer.asked] if state != "empty" else computer.asked
        shot(page, f"nutzung-leer-{state}")
    finally:
        context.close()


def test_incomplete_totals_on_the_phone_follow_the_selected_range(browser, phase4_server):
    answer = spent()
    hour = answer["hours"][-1][0]
    answer.update(hours=[], skipped=[[hour, 0, 1], [hour - 72 * 3600000, 1, 2], [None, 0, 1]])
    context, page = usage(browser, phase4_server, PHONE, computer=Spender(answers={MAC: [answer]}))
    try:
        warning = page.locator(".usage-incomplete")
        expect(warning).to_contain_text("3 Einträge übersprungen")
        page.get_by_role("radio", name="24 Stunden").click()
        expect(warning).to_contain_text("in diesem Zeitraum einen Eintrag übersprungen")
        expect(warning).to_contain_text("einen Eintrag ohne lesbares Datum")
        expect(page.locator(".usage-none")).to_have_text("Für diesen Zeitraum ließ sich kein Verbrauch ermitteln.")
        expect(page.locator(".usage-none")).to_be_visible()
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        page.get_by_role("radio", name="30 Tage").click()
        expect(warning).to_contain_text("3 Einträge übersprungen")
        expect(page.locator(".usage-none")).to_be_hidden()
    finally:
        context.close()


def test_turning_off_the_only_source_removes_the_totals_but_keeps_limits(browser, phase4_server):
    only = {**spent(models=MODELS[:3]), "plans": ["claude"]}
    computer = Spender(answers={MAC: [only, {"plans": [], "revision": "two"}]})
    context, page = usage(browser, phase4_server, computer=computer)
    try:
        counted(page)
        claude = page.get_by_role("checkbox", name="Claude Code")
        expect(claude).to_be_checked()
        expect(page.get_by_role("checkbox", name="Codex (ChatGPT)")).not_to_be_checked()
        claude.uncheck()
        expect(claude).to_be_enabled()
        expect(claude).not_to_be_checked()
        expect(page.locator(".usage-main")).to_be_hidden()
        expect(page.locator(".usage-table tbody tr")).to_have_count(0)
        expect(page.locator(".usage-gauge")).to_have_count(5)
        assert computer.asked[-1][1]["plan"] == "claude" and computer.asked[-1][1]["on"] is False
    finally:
        context.close()


def test_suspended_history_can_be_removed_without_showing_its_limits_or_totals(browser, phase4_server):
    paused = {"plans": [], "suspended": ["claude"], "revision": "one"}
    computer = Spender(access=("chatgpt",), answers={MAC: [paused, {"plans": [], "revision": "two"}]})
    context, page = usage(browser, phase4_server, computer=computer)
    try:
        claude = page.get_by_role("checkbox", name="Claude Code")
        expect(claude).to_be_checked()
        expect(page.locator(".usage-source [role=status]")).to_contain_text("Claude")
        expect(page.locator(".usage-limit-head b")).to_have_text(["ChatGPT", "consens"])
        expect(page.locator(".usage-main")).to_be_hidden()
        claude.uncheck()
        expect(claude).to_be_hidden()
        assert computer.asked[-1][1]["plan"] == "claude" and computer.asked[-1][1]["on"] is False
    finally:
        context.close()
