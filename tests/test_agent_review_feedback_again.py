"""Why the correction pass kept nothing, and its one more request
(agent_review_feedback.read_reply, shape_rule, repair_note;
AnswerAudit._corrections). In Prod 6 of the first 20 passes with findings
ended "unreadable" after a complete reply, and nothing said why: of the
findings whose sentence had a link or a reviewer's source, 13 of 24 stayed
open, of those without, none of 17. The forms here are those: a reviewer's
source added as a link, inline or cited after the sentence's end, a second
link beside the sentence's own, one finding without its list."""
import json

import pytest

from app.services import agent_answer_links, agent_audit_metrics, agent_review_feedback as fb
from test_agent_audit import ANSWER, RATES, TOOL_CALL_REPLY, Audit
from test_agent_review_feedback import _marks_kept, correction_request, feedback_loop, log_entries
from test_agent_review_feedback_robust import raw_turn
from test_agent_runs import UID, pending, store  # noqa: F401  (fixtures)

TICKETS = "Tickets to the top cost 14 euros."
SOURCE = "https://example.org/rates-2026"
OWN = "https://example.org/visits"


@pytest.fixture(autouse=True)
def _admin_allowance(monkeypatch):
    from app.services import agent_budget_config
    monkeypatch.setitem(agent_budget_config.DEFAULT_TIER_LIMITS, "pro", 5_000_000)


@pytest.fixture
def pages_exist(monkeypatch):
    """Every new link's page exists, without a request to the web."""
    async def public(url):
        return True

    async def found(url, **kwargs):
        return None
    monkeypatch.setattr(fb, "_public", public)
    monkeypatch.setattr(agent_answer_links, "link_gone", found)


def correction_session(store, loop):
    """The pass's helper session as the agent panel reads it."""
    return next(a for a in store.delegation_view(UID, loop.chat_id, loop.turn_id)["agents"]
                if a.get("kind") == "correction")


def one(before, after, sources=(), cell=False):
    """read_reply of a one-finding pass whose reply corrects ``before`` to ``after``."""
    items = {"s1": (0, len(before), before)}
    return fb.read_reply(json.dumps({"findings": [{"id": "s1", "sentence": after}]}), items,
                         {"s1": set(sources)}, {"s1"} if cell else ())


# --- The forms Prod turned down ---------------------------------------------------

@pytest.mark.parametrize("after", [
    f"Tickets to the top cost 36.10 euros, as the [rates page]({SOURCE}) lists.",
    f"Tickets to the top cost 36.10 euros ([rates]({SOURCE})).",
    f"Tickets to the top cost 36.10 euros. [Rates]({SOURCE})",
    f"Tickets to the top cost 36.10 euros. ([Rates]({SOURCE}), [Tower]({SOURCE}))",
], ids=["inline", "in-brackets", "cited-after-the-end", "two-cited-after-the-end"])
def test_a_correction_may_cite_the_reviewers_source(after):
    """The reviewer named a page; the agent corrected the figure and linked
    it. The app took a link only in place of one the sentence had."""
    assert one(TICKETS, after, {SOURCE}) == ({"s1": ("corrected", after)}, {}, None)
    # Any other address stays out, and so does the source where none was named.
    assert one(TICKETS, after.replace(SOURCE, "https://example.org/elsewhere"), {SOURCE})[1] == {"s1": "links"}
    assert one(TICKETS, after)[1] == {"s1": "links"}


def test_a_second_link_beside_the_sentences_own():
    before = f"Fable and Opus are tied on the [coding index]({OWN}): 79.7 versus 79.8."
    after = (f"Fable and Opus are tied on the [coding index]({OWN}) at 79.7 versus 79.8, while the "
             f"[leaderboard]({SOURCE}) lists Fable at 80.8.")
    assert one(before, after, {SOURCE})[0] == {"s1": ("corrected", after)}
    # The sentence's own link may not go, unless the source takes its place.
    assert one(before, after.replace(f"[coding index]({OWN})", "coding index"), {SOURCE})[0] \
        == {"s1": ("corrected", after.replace(f"[coding index]({OWN})", "coding index"))}
    dropped = "Fable and Opus are tied on the coding index at 79.7 versus 79.8."
    assert one(before, dropped, {SOURCE})[1] == {"s1": "links"}


def test_links_cited_after_the_end_end_a_sentence_and_nothing_else_does():
    assert fb._ends_sentence(f"It costs 36.10 euros. [Rates]({SOURCE})")
    assert fb._ends_sentence(f"It costs 36.10 euros. ([Rates]({SOURCE}), [Tower]({OWN}))")
    assert fb._ends_sentence(f"It costs 36.10 euros ([Rates]({SOURCE})).")
    assert not fb._ends_sentence(f"It costs 36.10 euros [Rates]({SOURCE})")
    assert not fb._ends_sentence("It costs 36.10 euros as of 2026 and the lift")
    assert fb._ends_sentence("It is [Foo](https://example.org/Foo_(bar)).")
    assert one(TICKETS, f"Tickets to the top cost 36.10 euros [rates]({SOURCE})", {SOURCE})[1] \
        == {"s1": "sentence_end"}
    # Read once from the end: long runs of links and brackets end at once.
    assert fb._ends_sentence("It costs 36.10 euros. " + "[a](https://example.org/a), " * 200)
    assert not fb._ends_sentence("[a](b) " * 230 + "x") and not fb._ends_sentence(")" * 1600)
    assert not fb._ends_sentence("It costs 36.10 euros. ([a](b), " * 160 + "x")


def test_one_finding_may_come_without_its_list():
    items = {"s1": (0, len(TICKETS), TICKETS)}
    fixed = "Tickets to the top cost 36.10 euros."
    assert fb.read_reply(json.dumps({"id": "s1", "sentence": fixed}), items)[0] == {"s1": ("corrected", fixed)}
    assert fb.read_reply(json.dumps({"findings": {"id": "s1", "stands": "It holds."}}), items)[0] \
        == {"s1": ("disputed", "It holds.")}


# --- Why: the reply as a whole, each finding ----------------------------------------

def test_the_reader_says_why_each_finding_stayed_open():
    first, second = "The tower is 330 metres tall.", "It opened in 1889 for visitors."
    items = {"s1": (0, len(first), first), "s2": (31, 31 + len(second), second), "s3": (0, 4, "Word")}
    reply = json.dumps({"findings": [
        {"id": "s1", "sentence": first},
        {"id": "s2", "sentence": "It opened in 1889.\nFor visitors."},
        {"id": "s9", "sentence": "Unknown."}]})
    assert fb.read_reply(reply, items) == ({}, {"s1": "unchanged", "s2": "line_break", "s3": "missing"}, None)
    assert fb.read_reply(json.dumps({"findings": [{"id": "s1"}]}), items)[1]["s1"] == "empty"
    assert fb.read_reply("I would rather not.", items) == ({}, {}, "not_json")
    assert fb.read_reply(json.dumps({"findings": []}), items) == ({}, {}, "no_findings")
    assert fb.read_reply(json.dumps({"marks": []}), items) == ({}, {}, "no_findings")
    assert fb.read_reply(json.dumps({"findings": [{"id": "x1", "stands": "No."}]}), items) == ({}, {}, "unknown_id")
    # A settled finding is never listed as left.
    settled = json.dumps({"findings": [{"id": "s1", "stands": "Official height."}, {"id": "s1", "sentence": "x"}]})
    assert fb.read_reply(settled, items)[1] == {"s2": "missing", "s3": "missing"}


@pytest.mark.parametrize("after, rule", [
    ("costs 36.10", "too_short"),
    ("Tickets to the top cost 36.10 euros. " * 20, "too_long"),
    ("Tickets cost 36.10 euros. The lift is extra. The stairs are cheaper. Children pay less.", "sentences"),
    ("Tickets to the top cost 36.10 euros as of 2026 and the lift", "sentence_end"),
    ("Tickets to the top cost **36.10 euros.", "markdown"),
    ("Tickets to the top cost ~~14~~ 36.10 euros.", "strike"),
    ("Tickets to the top cost 36.10 euros picture:p1.", "pictures"),
    ("Tickets | to the top cost 36.10 euros.", "cell_border"),
])
def test_each_rule_has_its_name(after, rule):
    assert one(TICKETS, after)[1] == {"s1": rule}


def test_the_note_of_one_more_request_names_the_form_only():
    note = fb.repair_note(None, {"s1": "links", "s3": "missing"})
    assert note.startswith("Your previous reply could not be used (s1: a link to an address")
    assert "s3: no entry" in note and note.endswith("one entry per finding.")
    assert "it held no JSON object" in fb.repair_note("not_json", {})
    assert "it called a tool" in fb.repair_note("tool_calls", {})
    assert set(fb.REJECTIONS) >= {"missing", "links", "sentences", "sentence_end", "link_not_found", "place"}


# --- The pass: one more request, and its limits ---------------------------------

def tickets_id(asked):
    return next(item["id"] for item in asked if "Tickets" in item["sentence"])


def corrector(*replies, seen=None):
    """The agent model's correction replies in turn (a text, a dict for a
    tool call, a callable of the findings); its reviewer rounds mark nothing.
    ``seen``: each correction request's last message."""
    queue = list(replies)

    def answer(messages):
        asked = correction_request(messages)
        if asked is None:
            return json.dumps({"marks": []})
        if seen is not None:
            seen.append(messages[-1]["content"])
        reply = queue.pop(0) if len(queue) > 1 else queue[0]
        return reply(asked) if callable(reply) else reply
    return answer


def fix(sentence):
    return lambda asked: json.dumps({"findings": [{"id": tickets_id(asked), "sentence": sentence}]})


def test_a_reply_that_settles_nothing_gets_one_more_request_with_why(store, pages_exist, caplog):
    seen = []
    elsewhere = "Tickets to the top cost 36.10 euros, see [rates](https://example.org/elsewhere)."
    cited = f"Tickets to the top cost 36.10 euros ([rates]({RATES}))."
    loop = feedback_loop(store, Audit(live={"anthropic": corrector(fix(elsewhere), fix(cited), seen=seen)}))
    with caplog.at_level("WARNING"):
        list(loop.run())
    assert len(seen) == 2 and seen[1].startswith(seen[0])
    key = tickets_id(json.loads(seen[0].split("\n", 1)[1].split("\n\nFor each finding", 1)[0])["findings"])
    note = seen[1][len(seen[0]):]
    assert note.startswith("\n\nYour previous reply could not be used (") and f"{key}: a link to an address" in note
    turn = raw_turn(store, loop)
    assert ANSWER.replace(TICKETS, cited) == turn["assistant_response"]
    feedback = turn["agent_review"]["audit"]["feedback"]
    assert "skipped" not in feedback and feedback["counts"]["corrected"] == 1
    first, again = feedback["pass"]["requests"]
    assert first["outcome"] == "rejected" and first["rejected"][key] == "links"
    assert first["links"][key] == "unknown" and "links" not in again
    assert again["outcome"] == "settled" and key not in again.get("rejected", {})
    assert feedback["pass"]["model"] == loop.model.model
    # The run's log and the daily counters say the same, the log line too: codes, never the reply.
    assert log_entries(store, loop, "answer_corrected")[0]["content"]["requests"] == feedback["pass"]["requests"]
    counted = agent_audit_metrics.turn_counters(turn, agent_audit_metrics.capture(loop))["correction"]
    assert counted["passes"] == 1 and counted["first"] == {"rejected": 1} and counted["again"] == {"settled": 1}
    assert counted["rejected"]["links"] == 1 and counted["links"] == {"unknown": 1}
    assert counted["models"] == {agent_audit_metrics.label(loop.model.model): {"settled": 1}}
    assert "request=1 outcome=rejected rejected=" in caplog.text and f"{key}:links/unknown" in caplog.text
    assert "elsewhere" not in caplog.text and "36.10" not in caplog.text


def test_a_tool_call_instead_of_the_reply_gets_one_more_request(store):
    seen = []
    loop = feedback_loop(store, Audit(live={"anthropic": corrector(
        TOOL_CALL_REPLY, fix("Tickets to the top cost 36.10 euros."), seen=seen)}))
    completions, make = [], loop.worker_completion

    def recording(worker, **kwargs):
        value = make(worker, **kwargs)
        if getattr(worker, "kind", None) == "correction":
            completions.append(value)
        return value
    loop.worker_completion = recording
    list(loop.run())
    # The first reads the agent's cache with the agent's tool_choice, the second can only write.
    assert [value.keeps_tool_choice for value in completions] == [True, False]
    turn = raw_turn(store, loop)
    assert len(seen) == 2 and "it called a tool" in seen[1]
    assert "Tickets to the top cost 36.10 euros." in turn["assistant_response"]
    outcomes = [r["outcome"] for r in turn["agent_review"]["audit"]["feedback"]["pass"]["requests"]]
    assert outcomes == ["tool_calls", "settled"]
    assert correction_session(store, loop)["status"] == "completed"


def test_at_most_one_more_request_and_the_pass_stays_unreadable(store):
    seen = []
    loop = feedback_loop(store, Audit(live={"anthropic": corrector("I would rather not.", seen=seen)}))
    list(loop.run())
    turn = raw_turn(store, loop)
    assert len(seen) == 2 and turn["assistant_response"] == ANSWER
    feedback = turn["agent_review"]["audit"]["feedback"]
    assert feedback["skipped"] == "unreadable" and _marks_kept(turn["agent_review"])
    assert [r["outcome"] for r in feedback["pass"]["requests"]] == ["not_json", "not_json"]


@pytest.mark.parametrize("why", ["no_time", "newer_message"])
def test_no_second_request_without_its_time_or_once_a_newer_message_started(store, monkeypatch, why):
    if why == "no_time":
        monkeypatch.setattr(fb, "CORRECTION_AGAIN_SECONDS", fb.CORRECTION_SECONDS + 1)
    else:
        begin, calls = type(store).begin_correction, []

        def newer_after_the_first(self, *args, **kwargs):
            calls.append(1)
            return begin(self, *args, **kwargs) if len(calls) == 1 else False
        monkeypatch.setattr(type(store), "begin_correction", newer_after_the_first)
    seen = []
    loop = feedback_loop(store, Audit(live={"anthropic": corrector("I would rather not.", seen=seen)}))
    list(loop.run())
    feedback = raw_turn(store, loop)["agent_review"]["audit"]["feedback"]
    assert len(seen) == 1 and feedback["skipped"] == "unreadable"
    assert feedback["pass"]["requests"] == [{"outcome": "not_json", "again": why}]


def test_a_second_request_the_allowance_refuses_leaves_the_pass_as_the_first_left_it(store, monkeypatch):
    from app.services.agent_quota import AgentTokenBudgetExceeded
    claim = type(store).claim

    def refuse_the_second(self, uid, chat_id, turn_id, model, *, step="completion:0", **kwargs):
        if step.startswith("agent:") and step.endswith(":1") and loop.comparison.auditor.feedback.status == "checking":
            raise AgentTokenBudgetExceeded(0, 100)
        return claim(self, uid, chat_id, turn_id, model, step=step, **kwargs)
    monkeypatch.setattr(type(store), "claim", refuse_the_second)
    loop = feedback_loop(store, Audit(live={"anthropic": corrector("I would rather not.")}))
    list(loop.run())
    turn = raw_turn(store, loop)
    feedback = turn["agent_review"]["audit"]["feedback"]
    assert turn["assistant_response"] == ANSWER and feedback["skipped"] == "unreadable"
    assert [r["outcome"] for r in feedback["pass"]["requests"]] == ["not_json", "allowance"]


def test_the_users_stop_during_the_second_request_keeps_the_answer_and_its_marks(store):
    from app.services.llm.provider_runtime import ProviderCancelled

    def stop(asked):
        script.loop.cancellation.cancel()
        raise ProviderCancelled("stopped")
    script = Audit(live={"anthropic": corrector("I would rather not.", stop)})
    loop = feedback_loop(store, script)
    try:
        list(loop.run())
    except ProviderCancelled:
        pass
    turn = raw_turn(store, loop)
    assert turn["assistant_response"] == ANSWER
    review = turn["agent_review"]
    feedback = review["audit"]["feedback"]
    assert feedback["status"] == "done" and feedback["skipped"] == "stopped" and _marks_kept(review)
    assert [r["outcome"] for r in feedback["pass"]["requests"]] == ["not_json"]
    assert correction_session(store, loop)["status"] == "stopped"


def test_a_provider_failure_gets_no_second_request_and_says_why(store):
    from app.services.llm.engines import _ProviderHTTPStatusError
    seen = []

    def refused(asked):
        seen.append(asked)
        raise _ProviderHTTPStatusError(503, diagnostic="provider=Azure")
    loop = feedback_loop(store, Audit(live={"anthropic": corrector(refused)}))
    list(loop.run())
    feedback = raw_turn(store, loop)["agent_review"]["audit"]["feedback"]
    assert len(seen) == 1 and feedback["skipped"] == "failed"
    assert feedback["pass"]["requests"] == [{"outcome": "provider_unavailable"}]


def test_a_source_whose_page_is_missing_is_named_as_such(store, monkeypatch):
    async def public(url):
        return True

    async def gone(url, **kwargs):
        return 404
    monkeypatch.setattr(fb, "_public", public)
    monkeypatch.setattr(agent_answer_links, "link_gone", gone)
    cited = f"Tickets to the top cost 36.10 euros ([rates]({RATES}))."
    loop = feedback_loop(store, Audit(live={"anthropic": corrector(fix(cited))}))
    list(loop.run())
    feedback = raw_turn(store, loop)["agent_review"]["audit"]["feedback"]
    first, again = feedback["pass"]["requests"]
    assert "link_not_found" in first["rejected"].values() and again["outcome"] == "rejected"
    assert feedback["skipped"] == "unreadable"


# --- Every link the page makes is a link (independent review before the deploy) --------

ELSEWHERE = "https://example.org/elsewhere"


@pytest.mark.parametrize("link", [
    f'[rates]({ELSEWHERE} "Rates")', f"[rates]({ELSEWHERE} 'Rates')", f"[rates](<{ELSEWHERE}>)",
    "www.example.org/elsewhere", ELSEWHERE.upper(), f"({ELSEWHERE})",
    '<a href="//example.org/elsewhere">rates</a>', "<A HREF='https://example.org/elsewhere'>rates</A>",
    f"Quelle{ELSEWHERE}", f"見る{ELSEWHERE}", "awww.example.org/elsewhere",
], ids=["title", "single-quoted-title", "angle-brackets", "www", "upper-case-scheme", "in-brackets",
        "raw-html", "raw-html-upper", "glued-to-a-word", "after-cjk", "www-glued-to-a-word"])
def test_a_link_the_page_makes_is_never_unseen(link):
    """marked (GFM) and DOMPurify make each of these a link: one the reader
    did not see would reach the answer with neither a source nor a check.
    marked's text ends before any "https://" or "www.", inside a word too."""
    after = f"Tickets to the top cost 36.10 euros, see {link}."
    assert one(TICKETS, after, {SOURCE})[1] == {"s1": "links"}


@pytest.mark.parametrize("link", [
    f'[rates]({SOURCE} "Rates")', f"[rates](<{SOURCE}>)", SOURCE.replace("https://example.org", "HTTPS://Example.ORG"),
    f"({SOURCE})"], ids=["title", "angle-brackets", "upper-case", "in-brackets"])
def test_the_reviewers_source_however_written_is_the_source(link):
    after = f"Tickets to the top cost 36.10 euros, see {link}."
    assert one(TICKETS, after, {SOURCE})[0] == {"s1": ("corrected", after)}
    assert fb.new_links({"s1": ("corrected", after)}, {"s1": (0, len(TICKETS), TICKETS)}) == {"s1": [SOURCE]}


@pytest.mark.parametrize("written", [
    SOURCE + "/", SOURCE.replace("https://", "http://"), SOURCE + "#fares", SOURCE + "?utm_source=openai",
    SOURCE.replace("rates-2026", "rates%2D2026"),
], ids=["trailing-slash", "http", "fragment", "tracker", "percent-encoded"])
def test_the_reviewers_source_and_the_link_to_it_are_one_page_however_either_is_written(written):
    """OpenAI's search hands every page out with "?utm_source=openai", a
    model drops the slash or the fragment: the link leads to the page the
    reviewer named, whichever of the two is written which way. new_links
    still opens it as the sentence writes it."""
    after = f"Tickets to the top cost 36.10 euros, see [rates]({written})."
    assert one(TICKETS, after, {SOURCE})[0] == {"s1": ("corrected", after)}
    assert fb.new_links({"s1": ("corrected", after)}, {"s1": (0, len(TICKETS), TICKETS)}) == {"s1": [written]}
    plain = f"Tickets to the top cost 36.10 euros, see [rates]({SOURCE})."
    assert one(TICKETS, plain, {written})[0] == {"s1": ("corrected", plain)}


def test_another_query_or_path_is_another_page():
    for written in (SOURCE + "?year=2025", SOURCE + "/2025", SOURCE.replace("rates", "Rates")):
        after = f"Tickets to the top cost 36.10 euros, see [rates]({written})."
        assert one(TICKETS, after, {SOURCE})[1] == {"s1": "links"}, written


def test_the_sentences_own_link_with_a_slash_or_a_tracker_is_no_new_one():
    before = f"The [visitor count]({OWN}) is 7 million."
    items = {"s1": (0, len(before), before)}
    for written in (OWN + "/", OWN + "?utm_source=openai", OWN.replace("https://", "http://"), OWN + "#2026"):
        after = f"The [visitor count]({written}) is 6.3 million."
        assert one(before, after)[0] == {"s1": ("corrected", after)}, written
        assert fb.new_links({"s1": ("corrected", after)}, items) == {}, written


def test_a_link_written_another_way_is_the_link_the_sentence_had():
    """The rule and new_links read the same addresses: the sentence's own
    link in another spelling is no new one and needs no check."""
    before = f"The [visitor count]({OWN}) is 7 million."
    items = {"s1": (0, len(before), before)}
    for written in (f'[visitor count]({OWN} "Visits")', f"[visitor count](<{OWN}>)",
                    f"[visitor count]({OWN.replace('https://example.org', 'HTTPS://EXAMPLE.org')})"):
        after = f"The {written} is 6.3 million."
        assert one(before, after)[0] == {"s1": ("corrected", after)}, written
        assert fb.new_links({"s1": ("corrected", after)}, items) == {}, written
    assert fb._urls("See www.example.org/a, then https://example.org/b.") == [
        "http://www.example.org/a", "https://example.org/b"]
    assert fb._urls("The [wiki](https://en.wikipedia.org/wiki/Foo_(bar)) and (https://example.org/c).") == [
        "https://en.wikipedia.org/wiki/Foo_(bar)", "https://example.org/c"]


def test_the_words_of_a_link_are_no_link_of_their_own_even_as_an_address():
    """marked makes no link inside a link's words: "[www.destatis.de](…)" is
    one link, to its destination. Read as two, a correction that named the
    page by its title had lost an address the page never showed."""
    page = "https://www.destatis.de/DE/Themen/inflation"
    assert fb._urls(f"See [https://destatis.de]({page}).") == [page]
    assert fb._urls(f"See [www.destatis.de]({page}) and www.example.org/a.") == ["http://www.example.org/a", page]
    before = f"Laut [www.destatis.de]({page}) lag sie 2024 bei 5,9 %."
    assert fb.shape_rule(before, f"Laut [Destatis]({page}) lag sie 2024 bei 2,2 %.") is None


def test_no_own_address_goes_without_a_source_in_its_place():
    before = f"See [a]({OWN}) and [b]({ELSEWHERE}) for 79.7."
    assert one(before, f"See [a]({OWN}) and [a]({OWN}) for 80.8.", {SOURCE})[1] == {"s1": "links"}
    assert one(before, f"See [a]({OWN}) and [s]({SOURCE}) for 80.8.", {SOURCE})[1] == {}
    assert one(before, f"See [s]({SOURCE}) and the rest for 80.8 here.", {SOURCE})[1] == {"s1": "links"}


def test_a_finding_is_named_by_a_text_alone():
    """An "id" that is a list or an object names no finding and never
    breaks the reader (it is no key to look up)."""
    items = {"s1": (0, len(TICKETS), TICKETS)}
    fixed = "Tickets to the top cost 36.10 euros."
    for odd in (["s1"], {"id": "s1"}, 1):
        assert fb.read_reply(json.dumps({"findings": [{"id": odd, "sentence": fixed}]}), items) \
            == ({}, {}, "unknown_id"), odd
    mixed = json.dumps({"findings": [{"id": ["s1"], "sentence": "x"}, {"id": "s1", "sentence": fixed}]})
    assert fb.read_reply(mixed, items)[0] == {"s1": ("corrected", fixed)}


def test_an_id_that_is_no_text_ends_the_session_all_the_same(store):
    reply = json.dumps({"findings": [{"id": ["s1"], "sentence": "Tickets to the top cost 36.10 euros."}]})
    loop = feedback_loop(store, Audit(live={"anthropic": corrector(reply)}))
    list(loop.run())
    feedback = raw_turn(store, loop)["agent_review"]["audit"]["feedback"]
    assert feedback["skipped"] == "unreadable"
    assert [r["outcome"] for r in feedback["pass"]["requests"]] == ["unknown_id", "unknown_id"]
    assert correction_session(store, loop)["status"] == "completed"


def test_a_reply_whose_reading_breaks_ends_the_session(store, monkeypatch):
    def broken(*args, **kwargs):
        raise TypeError("unhashable")
    monkeypatch.setattr(fb, "read_reply", broken)
    loop = feedback_loop(store, Audit(live={"anthropic": corrector("{}")}))
    list(loop.run())
    turn = raw_turn(store, loop)
    feedback = turn["agent_review"]["audit"]["feedback"]
    assert turn["assistant_response"] == ANSWER and feedback["skipped"] == "failed" and _marks_kept(turn["agent_review"])
    assert feedback["pass"]["requests"] == [{"outcome": "error"}]
    session = correction_session(store, loop)
    assert session["status"] == "failed" and session["failure"] == {"code": "error"}


def test_a_picture_is_no_link_cited_after_the_end():
    assert fb._without_last_link("Costs 36.10 euros ![chart](https://example.org/c.png)") is None
    assert not fb._ends_sentence("Costs 36.10 euros ![chart](https://example.org/c.png)")
    assert fb._ends_sentence("Costs 36.10 euros. [Rates](https://example.org/r)")
    assert one(TICKETS, f"Tickets to the top cost 36.10 euros ![rates]({SOURCE})", {SOURCE})[1] \
        == {"s1": "sentence_end"}


def _lines(call):
    """How many lines of _ends_sentence and _without_last_link ``call``
    runs: their steps, whatever the machine's speed."""
    import sys
    codes = {fb._ends_sentence.__code__, fb._without_last_link.__code__}
    count = [0]

    def local(frame, event, arg):
        if event == "line":
            count[0] += 1
        return local

    def tracer(frame, event, arg):
        return local if frame.f_code in codes else None
    previous = sys.gettrace()
    sys.settrace(tracer)
    try:
        call()
    finally:
        sys.settrace(previous)
    return count[0]


@pytest.mark.parametrize("make", [
    lambda n: "It costs 36.10 euros. " + "[a](https://example.org/a), " * n,
    lambda n: "It costs 36.10 euros. ([a](https://example.org/a), " * n + "x",
    lambda n: "[a](b) " * n + "x",
    lambda n: ")" * (30 * n),
    lambda n: "x. " + "![a](https://example.org/p.png)" * n,
    lambda n: "(" * (30 * n) + ")",
], ids=["cited-links", "brackets", "links-then-text", "closing-brackets", "pictures", "opening-brackets"])
def test_reading_a_sentence_end_takes_steps_in_proportion_to_its_length(make):
    """Read once from the end: four times the text takes at most about four
    times the steps (a pattern over runs of links and brackets took minutes)."""
    small, large = _lines(lambda: fb._ends_sentence(make(50))), _lines(lambda: fb._ends_sentence(make(200)))
    assert large <= 5 * max(small, 1) + 20


# --- The pass's time bounds the check of new links ---------------------------------

def test_new_links_are_checked_together_and_never_past_the_time_given(monkeypatch):
    import asyncio
    import time
    started, stopped = [], []

    async def slow(url):
        started.append(url)
        try:
            await asyncio.sleep(3600)
        except asyncio.CancelledError:
            stopped.append(url)
            raise
        return True
    monkeypatch.setattr(fb, "_found", slow)
    began = time.monotonic()
    result = fb.check_links({"s1": [SOURCE], "s2": [OWN, SOURCE]}, .2)
    assert result == {"s1": "link_unchecked", "s2": "link_unchecked"}
    assert time.monotonic() - began < 3 and sorted(started) == sorted(stopped) == sorted({SOURCE, OWN})
    # Past the time no check starts.
    started.clear()
    assert fb.check_links({"s1": [SOURCE]}, 0) == {"s1": "link_unchecked"} and started == []

    async def answers(url):
        return url == SOURCE
    monkeypatch.setattr(fb, "_found", answers)
    assert fb.check_links({"s1": [SOURCE], "s2": [OWN, SOURCE]}, 1) == {"s1": "found", "s2": "link_not_found"}


def test_every_new_link_of_the_pass_is_looked_up_and_a_busy_lookup_misses_nothing(monkeypatch):
    """Five corrected sentences, each with a reviewer's page: the four DNS
    lookups that source pages share refused the fifth link at once, and it
    counted as a page that does not exist."""
    import socket
    import threading
    import time
    from app.services import source_documents

    def lookup(host, port, *args):
        time.sleep(.05)
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", port))]

    async def exists(url, **kwargs):
        return None
    monkeypatch.setattr(source_documents.socket, "getaddrinfo", lookup)
    monkeypatch.setattr(agent_answer_links, "link_gone", exists)
    pages = {f"s{index}": [f"https://example{index}.org/rates-2026"] for index in range(1, 6)}
    assert fb.check_links(pages, 5) == {key: "found" for key in pages}

    # No lookup free: the link is unchecked, never a page that is missing.
    busy = threading.BoundedSemaphore(1)
    busy.acquire()
    monkeypatch.setattr(agent_answer_links, "_lookups", (agent_answer_links._lookups[0], busy))
    assert fb.check_links({"s1": [SOURCE]}, 5) == {"s1": "link_unchecked"}


def test_the_pass_checks_a_new_link_only_within_its_own_time(store, monkeypatch):
    import asyncio
    monkeypatch.setattr(fb, "CORRECTION_SECONDS", 1.5)
    stopped = []

    async def slow(url):
        try:
            await asyncio.sleep(3600)
        except asyncio.CancelledError:
            stopped.append(url)
            raise
    monkeypatch.setattr(fb, "_found", slow)
    given, check = [], fb.check_links

    def spy(by_finding, seconds):
        given.append(seconds)
        return check(by_finding, seconds)
    monkeypatch.setattr(fb, "check_links", spy)
    cited = f"Tickets to the top cost 36.10 euros ([rates]({RATES}))."
    loop = feedback_loop(store, Audit(live={"anthropic": corrector(fix(cited))}))
    list(loop.run())
    turn = raw_turn(store, loop)
    feedback = turn["agent_review"]["audit"]["feedback"]
    [request] = feedback["pass"]["requests"]
    assert "link_unchecked" in request["rejected"].values() and request["again"] == "no_time"
    assert turn["assistant_response"] == ANSWER and stopped == [RATES]
    # What is left of the pass's 1.5 s, not CHECK_SECONDS of its own.
    assert len(given) == 1 and given[0] <= 1.5


# --- A request is settled only where something of it stands ------------------------

def test_a_request_whose_sentences_all_lost_their_place_settled_nothing(store, monkeypatch):
    def lose_places(answer, items, results):
        for key in [key for key, result in results.items() if result[0] == "corrected"]:
            results.pop(key)
        return answer
    monkeypatch.setattr(fb, "corrected_answer", lose_places)
    loop = feedback_loop(store, Audit(live={"anthropic": corrector(fix("Tickets to the top cost 36.10 euros."))}))
    list(loop.run())
    turn = raw_turn(store, loop)
    [request] = turn["agent_review"]["audit"]["feedback"]["pass"]["requests"]
    assert request["outcome"] == "rejected" and "place" in request["rejected"].values()
    counted = agent_audit_metrics.turn_counters(turn, agent_audit_metrics.capture(loop))["correction"]
    assert counted["models"] == {agent_audit_metrics.label(loop.model.model): {"unsettled": 1}}


def test_a_page_the_reviewer_names_in_the_note_is_a_source_too(store):
    """The request lets a link point to a source a reviewer named for the
    finding; a reviewer names one in its note as often as in "source"."""
    loop = feedback_loop(store, Audit(live={"anthropic": corrector()}))
    other = "https://example.org/fares"
    notes = [{"note": f"The 2026 rates ({RATES}) and [fares]({other}) say 36.10 euros."},
             {"note": "See javascript:alert(1) or https://user:pw@example.org/x.", "source": SOURCE}]
    assert loop.comparison.auditor._finding_sources([{"id": "s1", "notes": notes}]) == {"s1": {RATES, other, SOURCE}}


# --- A chat with Google data takes no reviewer's source ----------------------------

def test_a_chat_with_google_data_takes_no_reviewers_source_not_even_added(store, pages_exist):
    cited = f"Tickets to the top cost 36.10 euros ([rates]({RATES}))."
    loop = feedback_loop(store, Audit(live={"anthropic": corrector(fix(cited))}))
    loop.google_tools = True
    assert loop.comparison.auditor._finding_sources([{"id": "s1", "notes": [{"source": RATES}]}]) == {}
    list(loop.run())
    turn = raw_turn(store, loop)
    feedback = turn["agent_review"]["audit"]["feedback"]
    assert turn["assistant_response"] == ANSWER and feedback["skipped"] == "unreadable"
    assert all("links" in request["rejected"].values() for request in feedback["pass"]["requests"])


FILTERED = ['{"choices":[{"delta":{},"finish_reason":"content_filter"}],'
            '"usage":{"prompt_tokens":10,"completion_tokens":0}}']
FILTERED_LINE = ['{"choices":[{"delta":{"content":"I cannot help with that."}}]}',
                 '{"choices":[{"delta":{},"finish_reason":"content_filter"}],'
                 '"usage":{"prompt_tokens":10,"completion_tokens":7}}']
CALL_ONLY = ['{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","type":"function",'
             '"function":{"name":"lookup","arguments":"{}"}}]}}]}',
             '{"choices":[{"delta":{},"finish_reason":"tool_calls"}],'
             '"usage":{"prompt_tokens":10,"completion_tokens":5}}']


@pytest.mark.parametrize("events, outcome", [(FILTERED, "filtered"), (FILTERED_LINE, "filtered"),
                                             (CALL_ONLY, "tool_calls")],
                         ids=["filter-before-a-word", "filter-after-a-line", "tool-call-only"])
def test_what_the_provider_sent_names_why_a_request_brought_nothing(monkeypatch, events, outcome):
    """The real client on the provider's stream (HTTP mock): the pass's
    tools are listed and not callable, so a filter or a lone tool call ends
    the stream with an error, and its completion says which."""
    import httpx
    from app.services.agent_audit import correction_outcome
    from app.services.llm import provider_runtime as runtime
    from app.services.llm.agent_client import AgentCompletion, AgentModel

    body = "".join(f"data: {line}\n\n" for line in events) + "data: [DONE]\n\n"
    http = runtime.ProviderHTTP(transport=httpx.MockTransport(lambda _: httpx.Response(200, text=body)))
    monkeypatch.setattr(runtime, "_provider_http", http)
    tools = [{"type": "function", "function": {"name": "lookup", "parameters": {"type": "object"}}}]
    value = AgentCompletion()
    try:
        with runtime.bind_analysis_budget(runtime.AnalysisBudget(unlimited=True)):
            with pytest.raises(Exception) as raised:
                list(value.stream(model=AgentModel(), messages=[{"role": "user", "content": "Q"}], api_key="test",
                                  tools=tools, allow_tool_calls=False))
    finally:
        http.shutdown()
    assert correction_outcome(raised.value, value) == outcome


# --- Counted ---------------------------------------------------------------------

def test_the_counters_keep_codes_and_model_ids_only():
    counters = agent_audit_metrics.correction_counters({
        "skipped": "unreadable", "model": "openai/gpt-6.1-terra", "requests": [
            {"outcome": "rejected", "rejected": {"s1": "links", "s2": "missing"}},
            {"outcome": "not_json", "again": None}]}, {})
    assert counters == {"correction": {
        "skipped": {"unreadable": 1}, "passes": 1, "models": {"openai_gpt-6_1-terra": {"unsettled": 1}},
        "first": {"rejected": 1}, "again": {"not_json": 1}, "rejected": {"links": 1, "missing": 1}}}
    # A pass that never sent a request counts only why.
    assert agent_audit_metrics.correction_counters({"skipped": "no_time"}, {}) == {
        "correction": {"skipped": {"no_time": 1}}}
    held = agent_audit_metrics.correction_counters({"model": "m", "requests": [
        {"outcome": "not_json", "again": "newer_message"}]}, {})
    assert held["correction"]["not_again"] == {"newer_message": 1}
    assert agent_audit_metrics.correction_counters(None, {}) == {}


# --- Which link broke the rule ----------------------------------------------------

@pytest.mark.parametrize("after, kind", [
    ("Tickets to the very top of the tower cost 36 euros for adults.", "dropped"),
    (f"Tickets cost 36 euros <a href='{SOURCE}'>here</a> [rates]({RATES}).", "raw_html"),
    (f"Tickets cost 36 euros ([rates]({RATES}), [a](https://example.com/other)).", "other_finding"),
    (f"Tickets cost 36 euros ([rates]({RATES}), [a](https://example.com/answer)).", "answer"),
    (f"Tickets cost 36 euros ([rates]({RATES}), [a](https://example.com/run)).", "run"),
    ("Tickets cost 36 euros ([rates](https://www.toureiffel.paris/en/news)).", "same_site"),
    ("Tickets cost 36 euros ([rates](https://example.net/x)).", "unknown"),
    # Of several the least known counts.
    ("Tickets cost 36 euros ([a](https://example.com/run), [b](https://example.net/x)).", "unknown"),
])
def test_the_kind_of_link_that_broke_the_rule_is_named_without_the_link(after, kind):
    before = f"Tickets cost 14 euros ([rates]({RATES}))."
    places = {"https://example.com/other": "other_finding", "https://example.com/answer": "answer",
              "https://example.com/run": "run"}
    assert fb.shape_rule(before, after, {SOURCE}) == "links"
    assert fb.link_fault(before, after, {SOURCE}, places.get) == kind and kind in fb.LINK_FAULTS


def test_a_page_the_run_found_or_the_answer_links_is_told_from_an_invented_one(store, pages_exist):
    site = "https://www.toureiffel.paris/en"
    replies = [fix(f"Tickets to the top cost 36.10 euros ([rates]({url}))." ) for url in (site, "https://example.org/found")]
    loop = feedback_loop(store, Audit(live={"anthropic": corrector(*replies)}))
    loop.search_sources.append({"url": "https://example.org/found/", "title": "Found"})
    list(loop.run())
    requests = raw_turn(store, loop)["agent_review"]["audit"]["feedback"]["pass"]["requests"]
    assert [list(request["links"].values()) for request in requests] == [["answer"], ["run"]]


# --- Other places that say the same ------------------------------------------------

def with_also(sentence, *also):
    return lambda asked: json.dumps({"findings": [{"id": tickets_id(asked), "sentence": sentence, "also": [
        {"was": was, "now": now} for was, now in also]}]})


def test_a_correction_also_changes_the_other_place_that_says_the_same(store):
    corrected = "Tickets to the top cost 36.10 euros."
    loop = feedback_loop(store, Audit(live={"anthropic": corrector(with_also(
        corrected, ("is 330 metres tall", "is 331 metres tall"),
        # Another finding stands there: its own correction settles it.
        ("About seven million people", "About six million people")))}))
    list(loop.run())
    turn = raw_turn(store, loop)
    assert turn["assistant_response"] == ANSWER.replace(TICKETS, corrected).replace("330 metres", "331 metres")
    feedback = turn["agent_review"]["audit"]["feedback"]
    found = next(item for item in feedback["findings"] if item["state"] == "corrected")
    assert (found["before"], found["after"]) == (TICKETS, corrected)
    assert found["also"] == [{"before": "The Eiffel Tower is 330 metres tall.", "after": "The Eiffel Tower is 331 metres tall."}]
    assert log_entries(store, loop, "answer_corrected")[0]["content"]["findings"][0]["also"] == [
        "The Eiffel Tower is 331 metres tall."]
    assert turn["agent_review"]["versions"][0]["text"] == ANSWER


def test_a_correction_stands_without_another_place_that_cannot_change():
    answer = "Rent is 900 euros. It rose in 2024. It rose in 2025.\n\n# In short 900\n\nIn all: $a_1$ is 5 $."
    start = answer.index("Rent")
    items = {"s1": (start, start + 18, "Rent is 900 euros.")}

    def text(*also, taken=()):
        results = {"s1": ("corrected", "Rent is 950 euros.", fb.also_places(answer, list(also), taken))}
        return fb.corrected_answer(answer, items, results), results["s1"]
    alone = answer.replace("Rent is 900", "Rent is 950")
    for was, now in [("It rose", "It fell"), ("In short 900", "In short 950"), ("It rose in 2024.", "It fell.\nIt rose."),
                     ("It rose in 2024.", "It rose in 2024 [a](https://example.org)."), ("nowhere", "here"),
                     ("Rent is 900", "Rent is 950")]:
        assert text({"was": was, "now": now}, taken=[(start, start + 18)]) == (alone, ("corrected", "Rent is 950 euros."))
    changed, result = text({"was": "in 2024", "now": "in 2023"})
    assert "It rose in 2023." in changed and result[2] == [("It rose in 2024.", "It rose in 2023.")]
    assert len(fb.also_places(answer, [{"was": was, "now": "9" + was} for was in ("2024", "2025", "5 $")], ())) == fb.ALSO_PLACES
