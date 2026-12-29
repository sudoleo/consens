"""The daily chat review's digest (scripts/daily_chat_review.py): what it
reads from a turn's work log and Watch fields, content-free."""
import json
import re

import pytest

from scripts.daily_chat_review import turn_tools, watch_summary


class Snapshot:
    def __init__(self, data):
        self.data = data

    def to_dict(self):
        return self.data


class TurnRef:
    def __init__(self, *chunks):
        self.chunks = chunks

    def collection(self, name):
        assert name == "work_log"
        return self

    def stream(self):
        return [Snapshot(chunk) for chunk in self.chunks]


def tool(name, result):
    return {"kind": "tool", "name": name, "content": json.dumps(result) if not isinstance(result, str) else result}


def test_tool_calls_name_the_refused_field_but_never_a_value():
    refusal = ("Invalid prepare_watch arguments - task: String should have at most 500 characters. "
               "Expected arguments: {task: string, goal?: string}")
    log = TurnRef(
        {"entries": [{"kind": "step", "content": "Daily bulletin for my portfolio"},
                     tool("web_search", {"error": "Invalid web_search arguments - depth: Extra inputs are not "
                                                  "permitted (allowed here: queries); since: bad. Expected arguments: "
                                                  "{queries: [string]}"}),
                     tool("web_search", {"searches": []})]},
        # An older log keeps one entry per document.
        tool("prepare_watch", {"error": refusal}),
        {"entries": [tool("prepare_watch", {"status": "prepared", "task": "Daily bulletin for my portfolio"}),
                     tool("read_source", {"error": "The page could not be read."}),
                     tool("read_source", '{"status": "completed", "untrusted_page_text": "cut off')]})
    digest = turn_tools(log)
    assert digest == {
        "tools": {"web_search": 2, "prepare_watch": 2, "read_source": 2},
        "refused_calls": {"web_search: depth, since": 1, "prepare_watch: task": 1},
        "tool_errors": {"read_source": 1},
    }
    assert "portfolio" not in json.dumps(digest) and "500" not in json.dumps(digest)


def test_a_turn_without_a_log_adds_nothing():
    assert turn_tools(TurnRef()) == {}


def test_the_watch_a_turn_proposed_and_whether_the_user_started_it():
    proposed = {"agent_watch": {"task": "Check prices daily.", "interval": "daily"}}
    assert watch_summary("t1", proposed, {"t1": "active"}) == {"proposed": "daily", "started": "active"}
    assert watch_summary("t2", proposed, {"t1": "active"}) == {"proposed": "daily", "started": "no"}
    assert watch_summary("t3", {"question": "Hi"}, {}) == {}


def test_a_scheduled_run_is_marked_even_when_it_found_nothing():
    quiet = {"agent_settings": {"watch_run": True}, "status": "completed"}
    assert watch_summary("r1", quiet, {}) == {"scheduled_run": "quiet"}
    found = {**quiet, "agent_watch_run": {"finding": {"summary": "In stock.", "needs_user": False}}}
    assert watch_summary("r2", found, {}) == {"scheduled_run": "finding"}


def at(second):
    from datetime import datetime, timedelta, timezone
    return datetime(2026, 11, 15, 8, 41, 53, tzinfo=timezone.utc) + timedelta(seconds=second)


def test_a_scheduled_run_tells_since_when_its_watch_exists_and_what_its_earlier_looks_found():
    run = {"agent_settings": {"watch_run": {"watch_id": "w1"}}, "created_at": at(14 * 86400),
           "agent_watch_run": {"pause": {"reason": "Which topic?"}}}
    record = {"created_at": at(0), "status": "paused",
              "looks": [{"at": at(1), "outcome": "needs_you", "summary": "What should I track?"},
                        {"at": at(7 * 86400), "outcome": "quiet"},
                        {"at": at(14 * 86400 + 9), "outcome": "needs_you", "summary": "Which topic?"}]}
    digest = watch_summary("r3", run, {}, record)
    assert digest == {"scheduled_run": "needs_you", "watch_since": "15.11. 09:41:53", "watch_status": "paused",
                      "earlier_looks": ["needs_you", "quiet"]}
    assert "track" not in json.dumps(digest)
    assert watch_summary("r3", run, {}) == {"scheduled_run": "needs_you"}


def receipt(step, start, end, *, agent="", first=None, finish="stop", model="openai/gpt-6.1-terra", status="succeeded",
            round=None, endpoint=None, searches=None):
    data = {"step": step, "agent_id": agent, "created_at": at(start), "settled_at": at(end),
            "first_token_at": at(first) if first is not None else None, "finish_reason": finish,
            "model": {"model": model}, "status": status}
    if round:
        data["round"] = round
    if endpoint:
        data["endpoint"] = endpoint
    if searches is not None:
        data["usage"] = {"web_search_requests": searches}
    return data


def test_each_reviewer_says_its_part_of_the_check_after_the_answer():
    """Which reviewer held the check up, and whether it waited for a live
    round, its provider was slow to start or it researched."""
    from scripts.daily_chat_review import turn_flow
    agents = {"a1": {"kind": "audit"}, "a2": {"kind": "audit"}}
    steps = [
        receipt("completion:0", 0, 8, first=2, finish="tool_calls"),
        receipt("service:x1", 3, 4, searches=3),
        receipt("completion:1", 10, 30, first=12),
        receipt("agent:a1:0", 9, 36, agent="a1", model="deepseek/deepseek-v4.1-flash", round="live", searches=2),
        receipt("agent:a1:1", 36, 73, first=51, agent="a1", model="deepseek/deepseek-v4.1-flash", round="final",
                endpoint="DeepInfra", searches=4),
        # The hedge that lost started after 24 s; the round is the first request's.
        receipt("agent:a1:2", 60, 73, agent="a1", model="deepseek/deepseek-v4.1-flash", round="hedge",
                status="cancelled"),
        receipt("agent:a2:0", 31, 38, first=33, agent="a2", model="anthropic/claude-haiku-5.5", round="final",
                endpoint="Anthropic", searches=0),
    ]
    flow = turn_flow({"created_at": at(0), "completed_at": at(73), "agent_usage": {"web_search_requests": 9}},
                     steps, agents)
    assert flow["check_after_answer_seconds"] == 43
    assert flow["reviewer_check"] == {
        "claude-haiku-5.5": {"after_answer_seconds": 8, "final_waited_seconds": 1, "final_seconds": 7,
                             "final_endpoint": "Anthropic", "final_first_token_seconds": 2, "searches": 0},
        "deepseek-v4.1-flash": {"after_answer_seconds": 43, "final_waited_seconds": 6, "final_seconds": 37,
                                "final_endpoint": "DeepInfra", "final_first_token_seconds": 15,
                                "hedge_after_seconds": 24, "searches": 6},
    }
    assert flow["web_searches"] == 9 and flow["agent_searches"] == 3


def test_a_hung_first_request_its_hedge_overtook_is_no_wait_before_the_round():
    """Prod 2026-12-06: the first request hung without naming an endpoint,
    the hedge started 24 s later and won; with the stopped request left out
    the review read the 24 s as the round waiting for a live round."""
    from scripts.daily_chat_review import turn_flow
    agents = {"a1": {"kind": "audit"}}
    steps = [
        receipt("completion:0", 0, 52),
        receipt("agent:a1:0", 53, 93, agent="a1", model="deepseek/deepseek-v4.1-flash", round="final",
                status="cancelled"),
        receipt("agent:a1:1", 77, 93, first=92, agent="a1", model="deepseek/deepseek-v4.1-flash", round="hedge",
                endpoint="Together"),
    ]
    flow = turn_flow({"created_at": at(0), "completed_at": at(93)}, steps, agents)
    assert flow["reviewer_calls"] == 1
    assert flow["reviewer_check"] == {"deepseek-v4.1-flash": {
        "after_answer_seconds": 41, "final_waited_seconds": 1, "final_seconds": 40, "final_endpoint": "Together",
        "hedge_after_seconds": 24, "hedge_overtook": "none", "searches": 0}}


def test_the_flow_tells_the_wait_for_the_answer_from_the_research_after_the_comparison():
    from scripts.daily_chat_review import turn_flow
    agents = {"c1": {"kind": "comparison"}, "c2": {"kind": "comparison"}, "a1": {"kind": "audit"},
              "a2": {"kind": "audit"}}
    steps = [
        receipt("completion:0", 0, 5, first=4, finish="tool_calls"),
        receipt("agent:c1:0", 6, 80, agent="c1", model="moonshotai/kimi-k2.6"),
        receipt("agent:c2:0", 6, 40, agent="c2", model="x-ai/grok-4.3"),
        receipt("completion:1", 93, 100, first=99, finish="tool_calls"),
        receipt("completion:2", 172, 285, first=178),
        receipt("agent:a1:0", 6, 300, agent="a1", model="anthropic/claude-haiku-5.5"),
        receipt("agent:a2:0", 6, 336, agent="a2", model="moonshotai/kimi-k2.6"),
        receipt("agent:a2:1", 290, 400, agent="a2", model="moonshotai/kimi-k2.6", status="cancelled"),
    ]
    flow = turn_flow({"created_at": at(0), "completed_at": at(336)}, steps, agents)
    assert flow["chat_steps"] == 3
    assert flow["comparison_seconds"] == 74 and flow["slowest_model"] == "kimi-k2.6 74s"
    assert flow["after_comparison_seconds"] == 205
    assert flow["answer_started_seconds"] == 178 and flow["answer_seconds"] == 113
    # The check after the answer: the agent's reviewers, without a stopped hedge.
    assert flow["check_after_answer_seconds"] == 51
    assert flow["reviewer_calls"] == 2 and flow["reviewer_models"] == {"claude-haiku-5.5": 1, "kimi-k2.6": 1}
    assert "writer_seconds" not in flow


def test_a_direct_answer_has_its_wait_without_a_comparison():
    from scripts.daily_chat_review import turn_flow
    flow = turn_flow({"created_at": at(0), "completed_at": at(58)},
                     [receipt("completion:0", 0, 10, first=3, finish="tool_calls"), receipt("completion:1", 40, 55)], {})
    assert flow["answer_started_seconds"] == 40 and flow["answer_seconds"] == 15
    assert "comparison_seconds" not in flow and "after_comparison_seconds" not in flow


class Ledgers:
    """users/{uid}/chat_state/{doc} of a fake Firestore, read-only."""

    def __init__(self, docs):
        self.docs, self.path = docs, []

    def collection(self, name):
        self.path.append(name)
        return self

    def document(self, name):
        self.path.append(name)
        return self

    def get(self):
        path, self.path = self.path, []
        return Snapshot(self.docs.get(path[-1]))


def test_the_allowance_an_account_spent_on_each_day_of_the_window():
    from datetime import datetime, timezone
    from scripts.daily_chat_review import allowance_used, utc_days
    config = {"tier_limits": {"free": 1_000_000, "plus": 2_500_000, "pro": 5_000_000, "admin": 5_000_000},
              "reset_epoch": "e1"}
    db = Ledgers({"agent_tokens_2026-11-14_e1_eur": {"used": 250_000},
                  "agent_tokens_2026-11-15_e1_eur": {"used": 900_000, "estimated": 140_000, "pipeline_estimated": 0}})
    days = utc_days(datetime(2026, 11, 14, 7, 0, tzinfo=timezone.utc), datetime(2026, 11, 16, 10, 0, tzinfo=timezone.utc))
    assert days == ["2026-11-14", "2026-11-15", "2026-11-16"]
    assert allowance_used(db, "uid", days, config, "free") == [
        {"day": "2026-11-14", "tier": "free", "used_percent": 25},
        {"day": "2026-11-15", "tier": "free", "used_percent": 104},
    ]
    assert allowance_used(db, "uid", days, config, "plus")[1]["used_percent"] == 42


def test_a_stopped_turn_says_which_control_stopped_it_and_what_came_next():
    from datetime import datetime, timedelta, timezone
    from scripts.daily_chat_review import next_after_stop, stop_summary
    sent = datetime(2026, 11, 29, 4, 1, 19, tzinfo=timezone.utc)
    stopped = {"error_code": "cancelled", "created_at": sent, "stop_source": "stop_button",
               "stop_requested_at": sent + timedelta(seconds=9), "failed_at": sent + timedelta(seconds=11),
               "question": "Build the app from A to Z, reliable and working, compile this application"}
    assert stop_summary(stopped) == {"by": "stop_button", "after_seconds": 9}
    # A turn stopped without a control's Stop, or older than the record.
    assert stop_summary({"error_code": "cancelled", "created_at": sent}) == {"by": "unrecorded"}
    assert stop_summary({"status": "failed", "error_code": "agent_failed"}) == {}
    later = sent + timedelta(seconds=15)
    # The Stop puts the words back into the field: shortened, they are edited.
    assert next_after_stop(stopped, {"question": "compile this application", "created_at": later}) == {
        "next_message": "edited", "next_after_seconds": 4}
    assert next_after_stop(stopped, {"question": stopped["question"], "created_at": later})["next_message"] == "same"
    assert next_after_stop(stopped, {"question": "What is the weather in Lyon?", "created_at": later})[
        "next_message"] == "new"


def test_two_photos_sent_without_words_are_no_repeated_question():
    from scripts.daily_chat_review import same_message
    first = {"question": "image.jpg", "attachments": [{"name": "image.jpg", "mime": "image/jpeg", "size": 81234}]}
    second = {"question": "image.jpg", "attachments": [{"name": "image.jpg", "mime": "image/jpeg", "size": 77410}]}
    assert not same_message(first, second)
    # The same photo sent again is the same message, as are the same words.
    assert same_message(first, {**first, "attachments": [dict(first["attachments"][0], id="f_new")]})
    assert same_message({"question": "Best to bet"}, {"question": "Best to bet", "attachments": []})


@pytest.fixture
def report(tmp_path, monkeypatch):
    """The script with its state in a folder of the test's own; ``begin(text)``
    prints the first part of a report as a fresh collect does."""
    from datetime import datetime, timezone
    from scripts import daily_chat_review as review
    monkeypatch.setenv("CONSENS_CHAT_REVIEW_RUN_ID", "scheduled-A")
    monkeypatch.setattr(review, "STATE_FILE", tmp_path / "state.json")
    monkeypatch.setattr(review, "PENDING_FILE", tmp_path / "pending.json")
    monkeypatch.setattr(review.task_state.Path, "home", lambda: tmp_path / "home")
    # A collect that does not go on with the begun report would read production.
    monkeypatch.setattr(review, "_env", lambda: pytest.fail("collected anew"))

    def begin(text, collected_at=None):
        review.print_part({"last_seen": "2026-12-29T04:52:51+00:00", "hours": 0, "report": "ab12",
                           "collected_at": (collected_at or datetime.now(timezone.utc)).isoformat(),
                           "parts": review.split_parts(text)}, review.session_id())

    review.begin = begin
    yield review
    del review.begin


def digest_text(turns, question="Wie spät ist es in Zürich? 🕰️ "):
    return json.dumps({"turns": turns, "allowance_by_user": {"U1": [{"day": "2026-12-28"}]}, "turn_list": [
        {"user": f"U{n}", "question": question * 20, "flow": {"tools": {"web_search": n}}} for n in range(turns)]},
        ensure_ascii=False, indent=1)


def body(output):
    return re.fullmatch(r"=== [^\n]* ===\n(.*)\n=== [^\n]* ===\n", output, re.DOTALL).group(1)


def test_a_long_report_comes_whole_in_parts_and_only_then_can_be_saved(report, capsys):
    text = digest_text(120)
    assert len(text.encode()) > 80_000
    report.begin(text)
    outputs = [capsys.readouterr().out]
    while "NOT complete" in outputs[-1]:
        assert report.main(["save"]) == 1
        assert "Not saved" in capsys.readouterr().out
        assert not report.STATE_FILE.exists()
        assert report.main(["collect"]) == 0
        outputs.append(capsys.readouterr().out)
    assert len(outputs) > 5
    # Under the limit with room for the libraries' warnings, whichever way it is counted.
    assert max(len(output.encode()) for output in outputs) < 17_000
    assert "".join(body(output) for output in outputs) == text
    assert all(body(output).startswith("  {\n") for output in outputs[1:])
    assert report.main(["save"]) == 0
    assert json.loads(report.STATE_FILE.read_text())["last_seen"] == "2026-12-29T04:52:51+00:00"
    # The excerpts are gone with it, and a second run has nothing left to save.
    assert not report.PENDING_FILE.exists()
    assert report.main(["save"]) == 1


@pytest.mark.parametrize("question", ["ä🕰️" * 1000, "x" * 2500, "zeile\n" * 700])
def test_a_single_message_beyond_the_limit_is_split_without_loss(report, question):
    text = digest_text(2, question)
    parts = report.split_parts(text)
    assert len(parts) > 2
    assert max(len(part.encode()) for part in parts) <= report.PART_BYTES
    assert "".join(parts) == text


def test_a_short_report_is_complete_at_once(report, capsys):
    report.begin(digest_text(1))
    assert "is complete" in capsys.readouterr().out
    assert report.main(["save"]) == 0


def test_the_same_run_can_read_the_report_again_after_the_last_part(report, capsys):
    report.begin(digest_text(50))
    total = int(re.search(r"part 1 of (\d+)", capsys.readouterr().out).group(1))
    seen = []
    for _ in range(total):
        report.main(["collect"])
        seen.append(int(re.search(r"part (\d+) of", capsys.readouterr().out).group(1)))
    assert seen == [*range(2, total + 1), 1]


def test_each_run_must_receive_both_parts_itself(report, capsys, monkeypatch):
    text = "a" * report.PART_BYTES + "\nb"
    report.begin(text)
    first = capsys.readouterr().out
    assert "part 1 of 2" in first
    monkeypatch.setenv("CONSENS_CHAT_REVIEW_RUN_ID", "scheduled-B")
    assert report.main(["collect"]) == 0
    assert capsys.readouterr().out == first
    assert report.main(["save"]) == 1
    assert "1 of 2" in capsys.readouterr().out
    assert report.main(["collect"]) == 0
    assert body(first) + body(capsys.readouterr().out) == text
    monkeypatch.setenv("CONSENS_CHAT_REVIEW_RUN_ID", "scheduled-A")
    assert report.main(["save"]) == 1
    assert not report.STATE_FILE.exists()
    monkeypatch.setenv("CONSENS_CHAT_REVIEW_RUN_ID", "scheduled-B")
    assert report.main(["save"]) == 0
    assert not report.PENDING_FILE.exists()


def test_simultaneous_readers_keep_their_own_progress_and_only_one_save_wins(report, capsys):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier

    report.begin("a" * report.PART_BYTES + "\nb")
    capsys.readouterr()
    start = Barrier(2, timeout=5)

    def call(command, reader):
        start.wait()
        return report.main([command, "--run-id", reader])

    with ThreadPoolExecutor(max_workers=2) as pool:
        for index in (1, 2):
            assert list(pool.map(call, ["collect"] * 2, ["B", "C"])) == [0, 0]
            assert capsys.readouterr().out.count(f"part {index} of 2 ===") == 2
        assert sorted(pool.map(call, ["save"] * 2, ["B", "C"])) == [0, 1]
    assert not report.PENDING_FILE.exists()
    assert json.loads(report.STATE_FILE.read_text())["last_seen"] == "2026-12-29T04:52:51+00:00"


def test_anonymous_commands_share_no_progress_and_legacy_counts_are_not_proof(report, capsys, monkeypatch):
    report.begin("a" * report.PART_BYTES + "\nb")
    capsys.readouterr()
    pending = json.loads(report.PENDING_FILE.read_text())
    pending.pop("delivered")
    report.task_state.save(report.PENDING_FILE, dict(pending, printed=2, next=1))
    assert report.main(["save"]) == 1
    monkeypatch.setattr(report, "session_id", lambda: "")
    assert report.main(["collect"]) == 0
    token = re.search(r"--run-id ([0-9a-f]{32})", capsys.readouterr().out).group(1)
    assert report.main(["collect"]) == 0
    second = capsys.readouterr().out
    assert "part 1 of 2" in second and token not in second
    assert report.main(["collect", "--run-id", token]) == 0
    assert "part 2 of 2" in capsys.readouterr().out
    assert report.main(["save"]) == 1
    assert report.main(["save", "--run-id", token]) == 0


@pytest.mark.parametrize("failure", ["write", "flush"])
def test_failed_delivery_does_not_count_or_advance(report, monkeypatch, capsys, failure):
    report.begin("a" * report.PART_BYTES + "\nb")
    capsys.readouterr()
    before = report.PENDING_FILE.read_bytes()

    def fail():
        raise BrokenPipeError

    with monkeypatch.context() as patch:
        # TextIOWrapper.reconfigure can flush before the first write.
        patch.setattr(report.sys.stdout, "reconfigure", lambda **kwargs: None)
        if failure == "write":
            patch.setattr(report.sys.stdout, "write", lambda text: len(text) - 1)
        else:
            patch.setattr(report.sys.stdout, "flush", fail)
        with pytest.raises(OSError):
            report.main(["collect"])
    assert ("part 2 of 2" in capsys.readouterr().out) == (failure == "flush")
    assert report.PENDING_FILE.read_bytes() == before
    assert report.main(["save"]) == 1
    assert report.main(["collect"]) == 0
    assert "part 2 of 2" in capsys.readouterr().out
    assert report.main(["save"]) == 0


def test_an_old_report_or_one_of_another_window_is_not_continued(report):
    from datetime import datetime, timedelta, timezone
    now = datetime.now(timezone.utc)
    report.begin(digest_text(1), now - timedelta(hours=2))
    assert report.begun_report(0, now) is None
    assert report.main(["save"]) == 1
    report.begin(digest_text(50), now)
    assert report.begun_report(48, now) is None
    assert report.begun_report(0, now)
    # What a collect without parts left behind says nothing about what was printed.
    report.task_state.save(report.PENDING_FILE, {"last_seen": now.isoformat(), "collected_at": now.isoformat()})
    assert report.begun_report(0, now) is None
    assert report.main(["save"]) == 1


def test_turns_beyond_the_limit_wait_for_the_next_run(report):
    turns = [(n, {"n": n}) for n in range(report.MAX_TURNS + 5)]
    shown, reached = report.oldest_first(turns, turns[-1][0])
    assert [entry["n"] for entry in shown] == list(range(report.MAX_TURNS))
    assert reached == report.MAX_TURNS - 1
    assert report.oldest_first(turns[:3], 99) == ([{"n": 0}, {"n": 1}, {"n": 2}], 99)
