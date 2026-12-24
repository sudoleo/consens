"""Source excerpts in the Agent's comparison results: capture, binding, budget, pages."""
from concurrent.futures import wait
import json
import threading
import time

import pytest

from app.services import agent_source_evidence as evidence
from app.services.llm.agent_client import CITE_CLOSE, CITE_OPEN, CITE_SEP
from app.services.agent_source_evidence import (
    EXCERPT_BUDGET_CHARS, LEAD_EXCERPT_CHARS, MIN_SEARCH_TEXT_CHARS, PooledSource, SourceEvidence,
    answer_citations, cited_claim, source_entries)
from test_agent_runs import store  # noqa: F401  (fixture)


ANSWER = "Prices rose sharply. The tariff is 4.5% since [March 2026](https://example.org/a). It ends in May."
# End of the second sentence, where a provider puts the citation.
CLAIM_END = ANSWER.index(" It ends")


def citation(url="https://example.org/a", content="", end=None, start=None, hint=None):
    return {"url": url, "content": content, "start_index": start, "end_index": end, "fallback_end_index": hint}


def long_text(marker, lines=12):
    return "\n".join(f"Line {i} about {marker} with enough words to form a real paragraph of source text."
                     for i in range(lines))


def test_claim_is_the_cited_sentence_without_link_syntax():
    assert cited_claim(ANSWER, citation(start=21, end=CLAIM_END)) == "The tariff is 4.5% since March 2026."
    # Decimal points and the citation's own full stop are no sentence start.
    assert cited_claim("A: costs 4.5 EUR. B: costs 3 EUR.", citation(end=17)) == "A: costs 4.5 EUR."


def test_a_citation_without_span_binds_no_claim():
    # 0/0 marks when search results arrived (Anthropic's own search, Exa),
    # before the claims: its stream position names no sentence.
    assert cited_claim(ANSWER, citation(start=0, end=0, hint=25)) == ""
    assert cited_claim(ANSWER, citation(start=0, end=0, hint=len(ANSWER))) == ""
    assert cited_claim(ANSWER, citation(start=0, end=0)) == ""
    assert cited_claim("", citation(end=3)) == ""


def test_claim_drops_list_markers_bare_urls_and_keeps_the_end_of_long_sentences():
    text = "- **Rate**: 4.5% (https://example.org/a)\n- Next"
    assert cited_claim(text, citation(end=text.index("\n"))) == "Rate: 4.5%"
    sentence = "Word " * 100 + "the decisive figure is 7%."
    claim = cited_claim(sentence, citation(end=len(sentence)))
    assert claim.startswith("…") and claim.endswith("the decisive figure is 7%.")
    assert len(claim) <= evidence.CLAIM_CHARS + 1


def marker(text, link):
    start = text.index(link)
    return citation(start=start, end=start + len(link))


def test_claim_before_a_source_marker_is_the_cited_statement_not_the_marker():
    # Recorded shape of OpenAI's own search (2026-10-10): one marker after a
    # paragraph, its span covering only "([site](url))".
    link = "([ecb.europa.eu](https://www.ecb.europa.eu/press/pr/2026.html))"
    text = ("Der Einlagesatz beträgt 2,50 %.\n\n- **Seit wann:** Er gilt seit dem **16. September 2026**. "
            f"Die EZB hatte ihn um 25 Basispunkte angehoben. {link}  \n- Next")
    assert cited_claim(text, marker(text, link)) == ("Seit wann: Er gilt seit dem 16. September 2026. "
                                                     "Die EZB hatte ihn um 25 Basispunkte angehoben.")
    # The claim reaches back on its line only to an earlier marker.
    first, second = "([a.org](https://a.org/1))", "([b.org](https://b.org/2))"
    text = f"A holds. {first} B holds. C holds too. {second}"
    assert cited_claim(text, marker(text, second)) == "B holds. C holds too."
    text = f"A gilt. {first} B gilt. {second}"
    assert cited_claim(text, marker(text, second)) == "B gilt."
    assert cited_claim(text, marker(text, first)) == "A gilt."
    # Inside a sentence the marker leaves the whole sentence; a link that
    # names the claim keeps its text, one that names the source goes.
    link = "[bundesbank.de](https://www.bundesbank.de/x)"
    text = f"Prices rose. The rate is 2.5 % {link} and applies since March. Next."
    assert cited_claim(text, marker(text, link)) == "The rate is 2.5 % and applies since March."
    link = "[4.5 percent](https://example.org/a)"
    text = f"Prices rose. The tariff is {link} since March. Next."
    assert cited_claim(text, marker(text, link)) == "The tariff is 4.5 percent since March."
    assert cited_claim(f"{first} Rest.", marker(f"{first} Rest.", first)) == ""


def test_positions_follow_the_provider_not_the_stream():
    # Google grounding (its redirect host) counts UTF-8 bytes; read as
    # characters, a span ends inside the next sentence or past the text.
    google = "https://vertexaisearch.cloud.google.com/grounding-api-redirect/AB1"
    text = "* Der Einlagesatz für Banken: 2,50 %\n* Nächste Zinsentscheidung: 29. Oktober 2026"
    size = len(text.encode())
    cited = answer_citations(text, [citation(google, end=size, start=size - 30)])
    assert cited[google]["claims"] == ["Nächste Zinsentscheidung: 29. Oktober 2026"]
    text = "The ECB’s deposit rate rose to 2.5%. The next meeting is on 29 October. Fazit: steady."
    first = len("The ECB’s deposit rate rose to 2.5%.".encode())
    cited = answer_citations(text, [citation(google, start=0, end=first)])
    assert cited[google]["claims"] == ["The ECB’s deposit rate rose to 2.5%."]
    # Other providers count characters, also past an emoji.
    text = "Rates 😀 rose to 2.5%. Next meeting soon."
    end = len("Rates 😀 rose to 2.5%.")
    assert answer_citations(text, [citation("https://o.example/a", start=0, end=end)])[
        "https://o.example/a"]["claims"] == ["Rates 😀 rose to 2.5%."]
    # Search results arrive without a span: no claim, their text stays.
    batch = answer_citations(ANSWER, [citation(f"https://example.org/{i}", "text", 0, 0, hint=25) for i in range(3)])
    assert all(entry["claims"] == [] and entry["content"] == "text" for entry in batch.values())


def test_claims_stay_fast_and_excerpts_encodable_on_hostile_text():
    import time
    # A span of many comma-separated URLs once backtracked exponentially.
    urls = ", ".join(f"https://s{i}.com/p" for i in range(60)) + " und mehr."
    text = "Intro. " + urls
    started = time.monotonic()
    assert cited_claim(text, citation(start=7, end=len(text))).endswith("und mehr.")
    assert time.monotonic() - started < 1
    # A page's "&#55357;" decodes to a lone surrogate; the request body must encode.
    body = long_text("the tariff of 4.5 percent \ud83d", 12)
    entry = source_entries([pooled("https://example.org/a", ["openai"], 0, content=body, claims=["The tariff \udc00"])])[0]
    json.dumps(entry, ensure_ascii=False).encode("utf-8")
    assert "\ufffd" in entry["excerpt"] and entry["supports"] == ["The tariff \ufffd"]


def test_answer_citations_merge_repeated_urls_by_canonical_form():
    cited = answer_citations(ANSWER, [
        citation("https://Example.org/a#part", "short", end=CLAIM_END),
        citation("https://example.org/a", "the longer source text", end=CLAIM_END),
        citation("javascript:alert(1)", "x", end=5),
        "not a citation"])
    assert list(cited) == ["https://example.org/a"]
    assert cited["https://example.org/a"]["content"] == "the longer source text"
    assert len(cited["https://example.org/a"]["claims"]) == 1


def pooled(url, families, order, content="", claims=(), page=None, question="What is the tariff?"):
    return PooledSource(url=url, title=url.rsplit("/", 1)[-1], question=question, order=order,
                        families=set(families), claims=list(claims), content=content, page=page)


def test_entries_rank_by_families_keep_every_source_and_stay_in_budget():
    body = long_text("the tariff of 4.5 percent", 40)
    sources = [pooled(f"https://example.org/{i}", ["openai"], i, content=body, claims=["The tariff is 4.5%."])
               for i in range(30)]
    sources.append(pooled("https://example.org/shared", ["openai", "anthropic", "gemini"], 30, content=body))
    sources.append(pooled("https://example.org/empty", ["openai"], 31))
    entries = source_entries(sources)
    assert entries[0]["url"] == "https://example.org/shared" and entries[0]["cited_by"] == 3
    assert {e["url"] for e in entries} == {s.url for s in sources}
    with_excerpt = [e for e in entries if "excerpt" in e]
    assert 10 <= len(with_excerpt) < len(entries)
    used = sum(len(e["excerpt"]) + sum(len(c) for c in e.get("supports", [])) for e in with_excerpt)
    assert used <= EXCERPT_BUDGET_CHARS
    # Lead sources get more room than the rest; excerpts are original lines.
    assert len(with_excerpt[0]["excerpt"]) > len(with_excerpt[-1]["excerpt"])
    assert len(with_excerpt[0]["excerpt"]) <= LEAD_EXCERPT_CHARS
    assert all(line in body for e in with_excerpt for line in e["excerpt"].splitlines())
    assert "excerpt" not in next(e for e in entries if e["url"] == "https://example.org/empty")
    # A teaser or a script page's shell ("Reddit") is no excerpt.
    shell = pooled("https://reddit.example/r", ["gemini"], 0, content="Reddit thread", page={"text": "Reddit"})
    assert shell.text() == ("", "none", "") and "excerpt" not in source_entries([shell])[0]
    assert source_entries(sources, budget=0) == [{k: v for k, v in e.items() if k in {"url", "title", "cited_by"}}
                                                 for e in entries]


def test_excerpt_follows_the_supported_claim_not_the_page_start():
    body = "\n".join([long_text("history"), "The 2026 tariff is 4.5 percent for imports.", long_text("weather")])
    entry = source_entries([pooled("https://example.org/a", ["openai"], 0, content=body,
                                   claims=["The 2026 tariff is 4.5 percent."])], budget=600)[0]
    assert "The 2026 tariff is 4.5 percent for imports." in entry["excerpt"]
    assert entry["supports"] == ["The 2026 tariff is 4.5 percent."]


def comparison(cid, answers):
    return {"id": cid, "question": "What is the tariff?", "answers": answers}


def answer(provider, urls, late=False):
    return {"provider": provider, "sources": [{"id": f"S{i + 1}", "url": url, "title": f"T{i}"} for i, url in enumerate(urls)],
            **({"late": True} if late else {})}


class Pages:
    def __init__(self, documents=None, block=None):
        self.documents, self.block, self.calls = documents or {}, block, []

    def __call__(self, url, limits):
        self.calls.append(url)
        if self.block is not None:
            assert self.block.wait(5)
        if url not in self.documents:
            raise ValueError("not_found")
        return self.documents[url]


def settle(sources):
    wait(list(sources._pages.values()), timeout=5)


def test_pages_are_fetched_only_for_sources_without_search_text_and_within_bounds():
    pages = Pages()
    sources = SourceEvidence(fetch=pages, limits=object())
    rich = "x" * MIN_SEARCH_TEXT_CHARS
    sources.record("c1", "openai", ANSWER, [citation(f"https://example.org/{i}", rich if i == 0 else "", end=20)
                                            for i in range(8)])
    settle(sources)
    assert sorted(pages.calls) == [f"https://example.org/{i}" for i in range(1, 1 + evidence.PAGE_FETCHES_PER_ANSWER)]
    for family in ("anthropic", "gemini", "grok", "kimi"):
        sources.record("c1", family, ANSWER, [citation(f"https://{family}.org/{i}", end=20) for i in range(5)])
    settle(sources)
    assert len(pages.calls) == evidence.PAGE_FETCHES_PER_TURN


def test_collect_pools_answers_uses_page_text_and_skips_late_answers():
    page_text = long_text("the official tariff table")
    pages = Pages({"https://example.org/page": {"text": page_text, "dates": [
        {"value": "2026-09-30T08:00:00Z", "origin": "meta:article:published_time"}]}})
    sources = SourceEvidence(fetch=pages, limits=object())
    search_text = long_text("an Exa highlight")
    sources.record("c1", "deepseek", ANSWER, [citation("https://example.org/search", search_text, end=CLAIM_END),
                                            citation("https://example.org/page", "", end=CLAIM_END)])
    sources.record("c1", "openai", ANSWER, [citation("https://example.org/page", "teaser", start=0, end=0, hint=25)])
    sources.record("c1", "gemini", ANSWER, [citation("https://example.org/late", search_text, end=CLAIM_END)])
    comparisons = [comparison("c1", [
        answer("deepseek", ["https://example.org/search", "https://example.org/page"]),
        answer("openai", ["https://example.org/page"]),
        answer("gemini", ["https://example.org/late"], late=True)])]
    entries = source_entries(sources.collect(comparisons, wait_seconds=2))
    by_url = {e["url"]: e for e in entries}
    assert set(by_url) == {"https://example.org/search", "https://example.org/page"}
    page = by_url["https://example.org/page"]
    assert entries[0] is page and page["cited_by"] == 2
    assert page["published"] == "2026-09-30T08:00:00Z"
    assert "official tariff table" in page["excerpt"] and page["supports"] == ["The tariff is 4.5% since March 2026."]
    assert "Exa highlight" in by_url["https://example.org/search"]["excerpt"]


def test_failed_or_slow_pages_leave_the_source_listed_without_excerpt():
    gate = threading.Event()
    sources = SourceEvidence(fetch=Pages(block=gate), limits=object())
    try:
        sources.record("c1", "openai", ANSWER, [citation("https://example.org/slow", "", end=20)])
        checks = []
        entries = source_entries(sources.collect([comparison("c1", [answer("openai", ["https://example.org/slow"])])],
                                                 wait_seconds=.3, check=lambda: checks.append(1)))
        assert entries == [{"url": "https://example.org/slow", "title": "T0", "cited_by": 1}]
        assert checks
    finally:
        gate.set()
    sources = SourceEvidence(fetch=Pages(), limits=object())
    sources.record("c1", "openai", ANSWER, [citation("https://example.org/missing", "", end=20)])
    settle(sources)
    entries = source_entries(sources.collect([comparison("c1", [answer("openai", ["https://example.org/missing"])])]))
    assert entries == [{"url": "https://example.org/missing", "title": "T0", "cited_by": 1}]


def test_a_stopped_turn_ends_the_wait_for_pages():
    gate = threading.Event()
    sources = SourceEvidence(fetch=Pages(block=gate), limits=object())
    def stop():
        raise RuntimeError("stopped")
    try:
        sources.record("c1", "openai", ANSWER, [citation("https://example.org/slow", "", end=20)])
        with pytest.raises(RuntimeError):
            sources.collect([comparison("c1", [answer("openai", ["https://example.org/slow"])])],
                            wait_seconds=5, check=stop)
    finally:
        gate.set()


def test_close_stops_fetches_that_have_not_started():
    gate = threading.Event()
    pages = Pages(block=gate)
    sources = SourceEvidence(fetch=pages, limits=object())
    try:
        sources.record("c1", "openai", ANSWER, [citation(f"https://example.org/{i}", "", end=20) for i in range(4)])
        sources.close()
        sources.record("c2", "gemini", ANSWER, [citation("https://example.org/after", "", end=20)])
    finally:
        gate.set()
    settle(sources)
    assert "https://example.org/after" not in pages.calls
    assert len(pages.calls) <= 3  # only the pool's running fetches


# Google grounding redirects become their pages when an answer arrives.

GOOGLE = "https://vertexaisearch.cloud.google.com/grounding-api-redirect/"
RATES = "https://www.ecb.europa.eu/stats/key_ecb_interest_rates/html/index.de.html"


@pytest.fixture
def google_redirects(monkeypatch):
    """Resolution as in production, against a fixed table instead of Google."""
    from app.services import agent_read_source, source_redirects
    targets, asked = {}, []
    monkeypatch.setattr(source_redirects, "_enabled", lambda: True)
    monkeypatch.setattr(agent_read_source, "resolve_redirect", lambda url: asked.append(url) or targets.get(url, ""))
    return targets, asked


def test_grounding_redirects_become_their_pages_and_keep_their_claims(google_redirects):
    targets, _ = google_redirects
    targets[GOOGLE + "rates"] = RATES  # GOOGLE + "gone" does not resolve
    # Enough multibyte characters that offsets read as bytes once too often
    # land in the sentence before.
    text = ("Der Einlagesatz für Banken: 2,50 %. Ökonomen äußern sich über Größe, Maß und Übergänge – überwiegend "
            "zufrieden, Bürger süß, Käufer froh. Fazit: stabil.")
    first, size = len("Der Einlagesatz für Banken: 2,50 %.".encode()), len(text.encode())
    last = size - len("Fazit: stabil.")
    citations = [citation(GOOGLE + "rates", start=0, end=first), citation(GOOGLE + "gone", start=last, end=size),
                 citation(GOOGLE + "rates", start=0, end=first)]
    sources = [{"url": GOOGLE + "rates", "title": "europa.eu"}, {"url": GOOGLE + "gone", "title": "econmesh.com"},
               {"url": RATES, "title": "Key ECB interest rates"}]
    resolved, kept = evidence.resolve_redirects(text, citations, sources)
    cited = answer_citations(text, resolved)
    # Google counts bytes: converted before the URL hides where it came from...
    assert cited[RATES]["claims"] == ["Der Einlagesatz für Banken: 2,50 %."]
    # ...and only once, also for a redirect that stays.
    assert cited[GOOGLE + "gone"]["claims"] == ["Fazit: stabil."]
    # One source per page; a redirect that did not resolve stays, nothing is lost.
    assert kept == [{"url": RATES, "title": "europa.eu"}, {"url": GOOGLE + "gone", "title": "econmesh.com"}]
    assert citations[0]["url"] == GOOGLE + "rates" and sources[0]["url"] == GOOGLE + "rates"  # inputs unchanged
    # All resolved: no redirect host is left to recognise the bytes by.
    targets[GOOGLE + "gone"] = "https://econmesh.com/zinsen"
    cited = answer_citations(text, evidence.resolve_redirects(text, citations, sources)[0])
    assert cited[RATES]["claims"] == ["Der Einlagesatz für Banken: 2,50 %."]
    assert cited["https://econmesh.com/zinsen"]["claims"] == ["Fazit: stabil."]


def test_answers_without_a_resolved_redirect_stay_exactly_as_they_were(google_redirects, monkeypatch):
    from app.services import source_redirects
    _, asked = google_redirects
    citations = [citation("https://example.org/a", end=5), citation(GOOGLE + "gone", end=5)]
    sources = [{"url": "https://example.org/a", "title": "A"}, {"url": GOOGLE + "gone", "title": "x.org"}]
    assert evidence.resolve_redirects(ANSWER, citations, sources) == (citations, sources)
    assert asked == [GOOGLE + "gone"]  # only Google's host is asked, each redirect once
    assert evidence.resolve_redirects(ANSWER, [], []) == ([], [])
    calls = []
    monkeypatch.setattr(source_redirects, "resolve_urls", lambda urls, **kw: calls.append(kw) or {})
    evidence.resolve_redirects(ANSWER, citations, sources)
    assert calls == [{"budget_seconds": evidence.REDIRECT_BUDGET_SECONDS}]

    def broken(urls, **kw):
        raise RuntimeError("resolver down")
    monkeypatch.setattr(source_redirects, "resolve_urls", broken)
    assert evidence.resolve_redirects(ANSWER, citations, sources) == (citations, sources)


def test_a_comparison_answer_cites_the_page_behind_a_grounding_redirect(store, monkeypatch, google_redirects):
    from test_agent_web_fetch import Plan, compare, run
    targets, _ = google_redirects
    targets[GOOGLE + "rates"] = RATES
    fetched = []
    monkeypatch.setattr(evidence, "fetch_document",
                        lambda url, limits: fetched.append(url) or {"text": long_text("the deposit facility rate")})
    plan = Plan(steps=[[compare()]], cited=(GOOGLE + "rates", RATES, "https://example.net/other"))
    loop, _, saved = run(store, plan)
    answers = saved["agent_review"]["comparisons"][0]["answers"]
    assert answers and all([s["url"] for s in a["sources"]] == [RATES, "https://example.net/other"] for a in answers)
    assert GOOGLE not in json.dumps(saved["sources"]) and RATES in json.dumps(saved["sources"])
    # The agent sees the page in the comparison result (the only way excerpts
    # reach it), and the excerpt was fetched from the page itself.
    [result] = [json.loads(m["content"]) for m in loop.messages if m.get("role") == "tool"]
    [page] = [s for s in result["sources"] if s["url"] == RATES]
    assert "deposit facility rate" in page["excerpt"]
    assert all(a["sources"] == [RATES, "https://example.net/other"] for a in result["answers"])
    assert GOOGLE not in json.dumps(result)
    # Nothing the agent reads before writing the answer names the redirect.
    assert GOOGLE not in json.dumps(plan.answer_messages, ensure_ascii=False)
    assert GOOGLE + "rates" not in fetched and RATES in fetched


# The real client: citations keep text and position, sources stay small.

def test_client_keeps_citation_text_and_offsets_in_memory_only(monkeypatch):
    from app.services.llm.agent_client import AgentCompletion, resolve_agent_model
    from test_agent_loop import packet, transport, usage
    annotation = lambda url, content, start, end: {"type": "url_citation", "url_citation": {
        "url": url, "title": "T", "content": content, "start_index": start, "end_index": end}}
    many = [annotation(f"https://example.org/{i}", "text", 0, 6) for i in range(12)]
    snapshot = [annotation("https://example.org/0", "first", 0, 6), annotation("javascript:alert(1)", "x", 0, 6)]
    transport(monkeypatch, [[packet({"content": "Answer.", "annotations": many}),
                             packet({"annotations": snapshot + [{"type": "url_citation", "url_citation": {
                                 "url": "https://example.org/0", "content": "x" * 9000, "start_index": True}}]}),
                             packet(finish="stop", usage=usage(1))]])
    completion = AgentCompletion()
    events = list(completion.stream(model=resolve_agent_model("claude-haiku-4-5"),
                                    messages=[{"role": "user", "content": "Question"}], api_key="test"))
    assert completion.text == "Answer."
    assert [s["url"] for s in completion.sources] == [f"https://example.org/{i}" for i in range(10)]
    assert all(set(s) == {"url", "title"} for s in completion.sources)
    citations = completion.citations
    assert [c["url"] for c in citations[:10]] == [s["url"] for s in completion.sources]
    # The stream position includes the text of the chunk the citation came with.
    assert citations[0] == {"url": "https://example.org/0", "content": "text", "start_index": 0, "end_index": 6,
                            "fallback_end_index": len("Answer.")}
    # Repeated snapshots are dropped; an invalid offset becomes no offset.
    assert len(citations) == 11
    assert citations[-1]["start_index"] is None and len(citations[-1]["content"]) == 4000
    # Source text is evidence for the agent, never an event or stored activity.
    assert "x" * 100 not in json.dumps(events) + json.dumps(completion.activity)


# Text a model writes before its search results arrive is no part of the answer.

NARRATION = "Ich werde die aktuellen Informationen zur EZB-Geldpolitik für Sie recherchieren."
REPLY = ("Basierend auf den Suchergebnissen:\n\n**Einlagesatz:** 2,50 % seit dem 16. September 2026. "
         "Die nächste Zinsentscheidung ist am 29. Oktober 2026.")


def search_result(url, start=0, end=0, content="Original text of the page."):
    return {"type": "url_citation", "url_citation": {"url": url, "title": "T", "content": content,
                                                     "start_index": start, "end_index": end}}


def stream_answer(monkeypatch, packets):
    from app.services.llm.agent_client import AgentCompletion, resolve_agent_model
    from test_agent_loop import transport
    transport(monkeypatch, [packets])
    completion = AgentCompletion()
    events = []
    try:
        for event in completion.stream(model=resolve_agent_model("claude-haiku-4-5"),
                                       messages=[{"role": "user", "content": "Question"}], api_key="test"):
            events.append(event)
    except RuntimeError as exc:
        events.append(exc)
    return completion, events


def test_client_drops_what_the_model_wrote_before_its_search_results(monkeypatch):
    from test_agent_loop import packet, usage
    # Recorded shape of Claude Haiku 4.5 with its own search (2026-10-10): the
    # announcement streams, OpenRouter searches, then content-free chunks
    # bring every result with 0/0 offsets, then the answer.
    completion, events = stream_answer(monkeypatch, [
        packet({"content": NARRATION[:30]}), packet({"content": NARRATION[30:]}),
        *[packet({"content": "", "annotations": [search_result(f"https://example.org/{i}")]}) for i in range(3)],
        packet({"content": REPLY[:40]}), packet({"content": REPLY[40:]}), packet(finish="stop", usage=usage(1))])
    assert completion.text == REPLY
    # Live deltas showed it; the answer, its card and the evidence do not.
    assert "".join(e["text"] for e in events if e["type"] == "delta") == NARRATION + REPLY
    assert [c["fallback_end_index"] for c in completion.citations] == [0, 0, 0]
    assert all((c["start_index"], c["end_index"]) == (0, 0) for c in completion.citations)
    cited = answer_citations(completion.text, completion.citations)
    assert all(entry["claims"] == [] and entry["content"] for entry in cited.values())


# OpenAI's own citation marks (private-use characters), recorded in merged
# Agent answers of GPT-6 Luna on 2026-10-14; shown as "citeturn2search0".
O, C, S = CITE_OPEN, CITE_CLOSE, CITE_SEP
MARKED = (f"Breite ETFs streuen das Risiko. {O}cite{S}https://www.finra.org/investors/x{C}\n\n"
          f"Einzelaktien bündeln es. {O}cite{S}turn2search0{S}turn2search1{C}\n- Fazit. "
          f"{O}https://a.example/1{S}https://b.example/2\n\nEnde.{S}")
# The URLs become links like the agent writes them; other references go.
LINKED = ("Breite ETFs streuen das Risiko. [finra.org](https://www.finra.org/investors/x)\n\n"
          "Einzelaktien bündeln es. \n- Fazit. [a.example](https://a.example/1) · [b.example](https://b.example/2)"
          "\n\nEnde.")


@pytest.mark.parametrize("size", [1, 7, 50, len(MARKED)])
def test_client_turns_openai_citation_marks_into_links_while_streaming(monkeypatch, size):
    from test_agent_loop import packet, usage
    chunks = [MARKED[i:i + size] for i in range(0, len(MARKED), size)]
    completion, events = stream_answer(monkeypatch, [*(packet({"content": c}) for c in chunks),
                                                     packet(finish="stop", usage=usage())])
    assert completion.text == LINKED
    # Live text never shows a mark, also when one is split across chunks.
    assert "".join(e["text"] for e in events if e["type"] == "delta") == LINKED


def test_a_citation_mark_without_a_web_url_leaves_nothing(monkeypatch):
    from test_agent_loop import packet, usage
    completion, events = stream_answer(monkeypatch, [
        packet({"content": f"Antwort. {O}cite{S}javascript:alert(1){S}https://user:pw@example.org/{C} Ende. "}),
        packet({"content": f"{O}cite{S}tu"}), packet({"content": "rn0search"}),
        packet(finish="stop", usage=usage())])
    # A mark cut off at the end of the stream is no text either.
    assert completion.text == "Antwort.  Ende. "
    assert "".join(e["text"] for e in events if e["type"] == "delta") == completion.text


def test_a_url_mark_still_open_when_the_stream_ends_becomes_a_link(monkeypatch):
    """Luna ends an answer with a URL-only mark and no closing mark: held for
    its end, it would go with the stream and the answer would lose its
    source."""
    from test_agent_loop import packet, usage
    completion, events = stream_answer(monkeypatch, [
        packet({"content": "Der Einlagesatz bleibt bei 2,00 %. "}),
        packet({"content": f"{O}https://www.ecb.europa.eu/press/pr"}), packet(finish="stop", usage=usage())])
    assert completion.text == "Der Einlagesatz bleibt bei 2,00 %. [ecb.europa.eu](https://www.ecb.europa.eu/press/pr)"
    assert "".join(e["text"] for e in events if e["type"] == "delta") == completion.text


def test_citation_offsets_move_with_replaced_marks(monkeypatch):
    from test_agent_loop import packet, usage
    raw = (f"Erster Satz. {O}cite{S}https://example.org/q{C} Zweiter Satz. {O}cite{S}turn0search0{C}"
           " Dritter Satz.")
    start = raw.index("Dritter")
    completion, _ = stream_answer(monkeypatch, [
        packet({"content": raw, "annotations": [search_result("https://example.org/a", start, len(raw))]}),
        packet(finish="stop", usage=usage(1))])
    assert completion.text == "Erster Satz. [example.org](https://example.org/q) Zweiter Satz.  Dritter Satz."
    citation = completion.citations[0]
    assert completion.text[citation["start_index"]:citation["end_index"]] == "Dritter Satz."


def test_client_keeps_text_when_no_results_preceded_it(monkeypatch):
    from test_agent_loop import packet, usage
    # OpenAI cites spans while it writes, Gemini after the answer: no arrival.
    first, claim = "Der Einlagesatz beträgt 2,50 %.\n\n", "Er gilt seit dem 16. September 2026."
    completion, _ = stream_answer(monkeypatch, [
        packet({"content": first}),
        packet({"content": claim, "annotations": [search_result("https://example.org/a", len(first),
                                                                len(first) + len(claim))]}),
        packet({"content": " " + REPLY}),
        packet({"annotations": [search_result("https://example.org/b", 0, len(first) - 2)]}),
        packet(finish="stop", usage=usage(1))])
    assert completion.text == first + claim + " " + REPLY
    assert [(c["start_index"], c["end_index"]) for c in completion.citations] == [
        (len(first), len(first) + len(claim)), (0, len(first) - 2)]
    # Exa: results before the first word.
    completion, _ = stream_answer(monkeypatch, [
        packet({"content": "", "annotations": [search_result("https://example.org/a")]}),
        packet({"content": REPLY}), packet(finish="stop", usage=usage(1))])
    assert completion.text == REPLY
    # An answer from memory that the search merely confirms stays whole.
    completion, _ = stream_answer(monkeypatch, [
        packet({"content": REPLY}), packet({"content": "", "annotations": [search_result("https://example.org/a")]}),
        packet({"content": " Confirmed."}), packet(finish="stop", usage=usage(1))])
    assert completion.text == REPLY + " Confirmed."


def test_client_drops_it_from_a_partial_answer_too(monkeypatch):
    from test_agent_loop import packet
    completion, events = stream_answer(monkeypatch, [
        packet({"content": NARRATION}), packet({"content": "", "annotations": [search_result("https://example.org/a")]}),
        packet({"content": REPLY}), RuntimeError("connection reset")])
    assert isinstance(events[-1], RuntimeError)
    assert completion.text == REPLY


def test_open_brackets_in_a_cited_sentence_cost_one_pass():
    """The search for links holds the GIL: its time is everyone's."""
    text = "Reuters says so " + "![" * 20000 + " [Reuters](https://reuters.com/a) at length."
    started = time.perf_counter()
    assert evidence._plain(text).endswith("![ Reuters at length.")
    assert time.perf_counter() - started < 1
