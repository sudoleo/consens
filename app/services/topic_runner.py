"""Executable research and scheduling flow for public Topic tickers."""

from __future__ import annotations

import asyncio
import logging
import time
from urllib.parse import urlsplit

import app.core.config as cfg
from app.core.background_tasks import task_succeeded
from app.core.observability import correlation_scope, record_metric, safe_exception
from app.services import (
    drift_signal, mailer, notification_delivery, notification_outbox, topic_benchmarks,
    topic_figures, topic_images, topic_pictures, topic_pipeline, topics,
)
from app.services.agent_background import agent_background
from app.services.public_markdown import strip_chat_framing
from app.services.llm.mock_llm import mock_llm_enabled


# Topics run daily at most, a drift's confirmation 20 minutes after its
# signal (drift_signal.CONFIRMATION_DELAY): a look every 5 minutes is soon
# enough. Each look is a query, a read even when nothing is due.
TOPIC_SCHEDULER_INTERVAL_SECONDS = 300
# The recent runs a check is classified against (a re-check confirms or
# sets aside the run before it, drift_signal).
RECENT_RUNS = 8


def _guard_mock_mode() -> None:
    """A MOCK_LLM instance talks to the same production Firestore as the live
    deployment, so a mock run would publish fixture text as a real snapshot and
    steal the due slot from the deployment. Refuse before anything is claimed,
    written or mailed."""
    if mock_llm_enabled():
        raise topics.TopicError(
            "mock_mode", "Topic runs are disabled while MOCK_LLM=1."
        )


def _research_question(topic: dict) -> str:
    rules = topic.get("source_rules") or {}
    preferred = ", ".join(rules.get("preferred_domains") or [])
    notes = str(rules.get("notes") or "").strip()
    guidance = [
        "Research the current state of this topic using live web sources.",
        "Prioritize primary, recent evidence such as official announcements, "
        "documentation, GitHub releases, and attributable public posts.",
        "Include source URLs through the provider's citation tools. Do not rely "
        "on links saved on an earlier Topic run.",
    ]
    if preferred:
        guidance.append("Prefer these domains when relevant: " + preferred + ".")
    if notes:
        guidance.append("Editorial source guidance: " + notes)
    return str(topic.get("lead_question") or "").strip() + "\n\n" + "\n".join(guidance)


def _source_type(url: str, preferred: list[str], *, title="", publisher="") -> str:
    """The detected role of a source. Source rules never relabel it."""
    return topics.classify_evidence(
        url, preferred_domains=preferred, title=title, publisher=publisher
    )["role"]


def _evidence_order(preferred):
    def key(item):
        classification = topics.classify_evidence(
            item["url"], item["type"], preferred, title=item["title"],
            publisher=item["publisher"],
        )
        return classification["rank"], not classification["is_preferred"]
    return key


def evidence_from_sources(sources, source_rules: dict) -> list[dict]:
    """Evidence allowed by the Topic's source rules, best first."""
    return split_evidence_from_sources(sources, source_rules)[0]


def split_evidence_from_sources(sources, source_rules: dict):
    """Split sources into (allowed evidence, excluded sources).

    A source whose detected role is not allowed is excluded, not relabeled:
    a news report stays a report even under a primary-only rule. Excluded
    sources keep their citation ID, so a reference to them never points at
    a different source.
    """
    allowed = list(source_rules.get("allowed_types") or topics.EVIDENCE_TYPES)
    preferred = [
        str(domain or "").lower().removeprefix("www.")
        for domain in source_rules.get("preferred_domains") or []
    ]
    evidence, excluded = [], []
    for index, source in enumerate(sources or []):
        if not isinstance(source, dict) or not source.get("url"):
            continue
        url = topics.canonical_evidence_url(source["url"])
        host = (urlsplit(url).hostname or "").removeprefix("www.")
        # Web-search tools sometimes hand back a bare citation index ("7") as
        # the title; fall back to the host so cards never show a lonely number.
        raw_title = str(source.get("title") or "").strip()
        title = raw_title if raw_title and not raw_title.isdigit() else host or url
        publisher = str(source.get("provider") or host)[:120]
        item = {
            # Ranking affects display order, never the citation's identity.
            "id": source.get("id", source.get("source_id", f"S{index + 1}")),
            "type": _source_type(url, preferred, title=title, publisher=publisher),
            "title": title[:240],
            "url": url,
            "publisher": publisher,
            "published_at": "",
            "excerpt": "",
        }
        (evidence if item["type"] in allowed else excluded).append(item)
    evidence.sort(key=_evidence_order(preferred))
    return evidence, excluded


def _model_stances(opinion_map: dict, provider: str) -> list[str]:
    stances = []
    for dimension in (opinion_map or {}).get("dimensions") or []:
        for position in dimension.get("positions") or []:
            if provider in (position.get("models") or []):
                stance = str(position.get("stance") or "").strip()
                if stance and stance not in stances:
                    stances.append(stance)
    return stances


def opinion_changes_from_maps(current: dict, previous: dict) -> list[dict]:
    changes = []
    for model in (current or {}).get("models") or []:
        if not model.get("moved"):
            continue
        provider = str(model.get("provider") or "").strip()
        old = _model_stances(previous, provider)
        new = _model_stances(current, provider)
        summary = str(model.get("summary") or "").strip()
        changes.append({
            "model": provider,
            "from": " · ".join(old)[:180],
            "to": " · ".join(new)[:180],
            "summary": (
                summary
                or f"{provider} materially changed its position on this Topic."
            )[:400],
        })
    return changes


def run_outcome(recent_runs, change_type: str, cause) -> dict:
    """The drift verdict for a new Topic run on top of its recent record."""
    latest = drift_signal.annotate_runs(
        list(recent_runs or []) + [{"change_type": change_type, "cause": cause}]
    )[-1]
    return {
        "signal": latest["signal"],
        "accepted": latest["accepted"],
        "recheck": latest["signal"] in drift_signal.RECHECK_SIGNALS,
    }


def execute_claimed_topic(claimed: dict, *, actor_uid: str, db=None,
                          now=None, executor=None, notifications=None) -> dict:
    """Collect sources, run the selected models, and persist one immutable point."""
    _guard_mock_mode()
    db = db if db is not None else topics.db_firestore
    now = now or topics.utcnow()
    executor = executor or topic_pipeline.execute_topic
    # The next check is compared with the answer that stands, not with the
    # newest run: a run whose search missed the evidence must not become the
    # yardstick (docs/watch-evidence-model.md).
    standing_id = str(claimed.get("accepted_run_id") or claimed.get("latest_run_id") or "")
    standing = topics.get_run(claimed["id"], standing_id, db=db) or {}
    recent = topics.list_runs(claimed["id"], db=db, max_items=RECENT_RUNS)
    latest = recent[-1] if recent else standing
    run_config = claimed.get("run_config") or {}
    # The stored plan names models as they were when the Topic was saved. A
    # rerun runs them as they are today: migrated IDs in their current form,
    # a removed model replaced by its family's default. The Topic document
    # and its earlier runs keep what they stored.
    provider_models = cfg.runnable_provider_models(run_config.get("provider_models"))
    try:
        result = executor(
            _research_question(claimed),
            str(standing.get("consensus_md") or ""),
            previous_opinion_map=latest.get("opinion_map"),
            model_overrides=provider_models,
            previous_sources=(
                list(standing.get("evidence") or [])
                + list(standing.get("excluded_evidence") or [])
            ),
            previous_models=standing.get("models") or [],
        )
        changed = bool(result.get("changed"))
        change_type = (
            str(result.get("severity") or "minor")
            if changed else "stable"
        )
        if change_type not in {"minor", "major"}:
            change_type = "minor" if changed else "stable"
        # Figures from the answer as the page shows it; failing here only
        # costs the figures, never the check (topic_figures.py).
        figures = topic_figures.build(
            str(claimed.get("lead_question") or ""),
            strip_chat_framing(result.get("consensus") or ""),
            engine=str(result.get("consensus_model") or "OpenAI"),
        )
        # The family's standing on Artificial Analysis, independent of what
        # the searches found; failing only costs the chart (topic_benchmarks.py).
        benchmark = topic_benchmarks.build(claimed.get("benchmark"), today=now.date())
        source_rules = topics.normalize_source_rules(claimed.get("source_rules") or {})
        evidence, excluded_evidence = split_evidence_from_sources(
            result.get("sources"), source_rules
        )
        run = topics.create_run(
            claimed["id"],
            {
                "observed_at": now,
                "consensus_md": result.get("consensus"),
                "agreement_score": result.get("agreement_score"),
                "change_type": change_type,
                "change_summary": (
                    result.get("change_summary")
                    or ("First consensus established." if not standing else "No material shift.")
                ),
                "cause": result.get("cause"),
                "held_summary": result.get("held_summary"),
                "evidence_sources": result.get("evidence_sources"),
                "opinion_changes": opinion_changes_from_maps(
                    result.get("opinion_map") or {},
                    latest.get("opinion_map") or {},
                ),
                "evidence": evidence,
                "excluded_evidence": excluded_evidence,
                "models": result.get("included_models") or topics.topic_model_labels(
                    provider_models
                ),
                "differences_data": result.get("differences_data") or {},
                "opinion_map": result.get("opinion_map") or {},
                "figures": figures,
                "benchmark": benchmark,
                "run_mode": "automatic",
            },
            actor_uid=actor_uid,
            db=db,
            now=now,
            run_id=str(claimed.get("current_run_id") or ""),
            expected_claim_id=str(claimed.get("current_run_id") or ""),
            notifications=notifications,
            outcome=run_outcome(recent, change_type, result.get("cause")),
        )
    except Exception as exc:
        topics.fail_topic_run(
            claimed["id"],
            f"topic_run_failed:{safe_exception(exc)}",
            db=db,
            now=now,
            expected_claim_id=str(claimed.get("current_run_id") or ""),
        )
        raise
    try:
        # The picture from this check's sources, in the background; a failure
        # here never touches the stored check (topic_images.py).
        topic_images.schedule_after_run(claimed["id"], claimed, evidence)
    except Exception as exc:
        logging.warning("Topic image scheduling failed category=%s", safe_exception(exc))
    try:
        # Pictures for the Direct-links cards, from the pages the standing
        # answer cites (topic_pictures.py); same worker, same rule.
        topic_pictures.schedule_after_run(claimed["id"])
    except Exception as exc:
        logging.warning("Topic picture scheduling failed category=%s", safe_exception(exc))
    return run


def run_topic_now(topic_id: str, *, actor_uid: str, db=None, now=None,
                  executor=None, notifications=None) -> dict:
    _guard_mock_mode()
    db = db if db is not None else topics.db_firestore
    now = now or topics.utcnow()
    claimed = topics.claim_topic_run(topic_id, force=True, db=db, now=now)
    return execute_claimed_topic(
        claimed, actor_uid=actor_uid, db=db, now=now, executor=executor,
        notifications=notifications,
    )


def topic_notification_builder(topic_id: str, *, db=None, now=None):
    """Durable follower items that commit together with a Topic run.

    Followers are read before the run transaction; the send path re-checks
    each follower before every attempt, so a later unsubscribe still wins.
    """
    followers = []
    if not mock_llm_enabled() and mailer.is_configured():
        followers = [
            follower["id"]
            for follower in topics.list_followers(topic_id, db=db)
            if follower.get("id")
        ]

    def build(topic_before: dict, run_id: str, run: dict, outcome: dict) -> list:
        # Followers hear about what moved on evidence, nothing else.
        if not followers or outcome.get("signal") != drift_signal.SIGNAL_MOVED:
            return []
        return notification_outbox.topic_follower_items(
            topic_before, run_id, run, followers, now=now or topics.utcnow(),
        )

    return notification_outbox.StagedIds(build)


async def deliver_topic_notifications(item_ids) -> None:
    """First attempt right after the run commit; the outbox pass retries."""
    if not item_ids or mock_llm_enabled():
        return
    try:
        await notification_delivery.deliver_many(item_ids)
    except Exception as exc:
        logging.error(
            "Topic follower notification failed category=%s", safe_exception(exc)
        )


async def run_due_topic_tick() -> int:
    if mock_llm_enabled():
        return 0
    ran = 0
    due_ids = await asyncio.to_thread(topics.list_due_topic_ids)
    for topic_id in due_ids:
        if agent_background.shutting_down:
            # This process ends before the run would; the next one takes it.
            break
        try:
            claimed = await asyncio.to_thread(
                topics.claim_topic_run, topic_id, force=False
            )
            staged = await asyncio.to_thread(topic_notification_builder, topic_id)
            await asyncio.to_thread(
                execute_claimed_topic, claimed, actor_uid="topic-scheduler",
                notifications=staged,
            )
            await deliver_topic_notifications(staged.ids)
            ran += 1
        except topics.TopicError as exc:
            if exc.code != "conflict":
                logging.warning(
                    "Topic scheduler skipped category=%s", safe_exception(exc)
                )
        except Exception as exc:
            logging.error(
                "Scheduled Topic run failed category=%s",
                safe_exception(exc),
            )
    return ran


async def topic_scheduler_loop() -> None:
    while True:
        started = time.monotonic()
        with correlation_scope(prefix="topic-tick"):
            try:
                ran = await run_due_topic_tick()
            except Exception:
                record_metric(
                    "scheduler", "topics",
                    duration_ms=(time.monotonic() - started) * 1000,
                    outcome="failure",
                )
                raise
            record_metric(
                "scheduler", "topics",
                duration_ms=(time.monotonic() - started) * 1000,
                processed=ran,
            )
        task_succeeded("topic-scheduler", runs=ran)
        await asyncio.sleep(TOPIC_SCHEDULER_INTERVAL_SECONDS)
