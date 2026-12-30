"""A chat as one Markdown document (GET /bookmarks/{id}/markdown).

What the chat says: each question, its answer with the model and the time,
and the answer's sources as links. The check of an answer (reviewers, their
notes, comparisons) stays in the app."""
from __future__ import annotations

from datetime import datetime, timezone
import re
from zoneinfo import ZoneInfo

from app.core import i18n
from app.services import quote_refs, share_snapshots
from app.services.agent_memory import QUOTE_ONLY_PREFIX, QUOTE_TYPED_MARKER
from app.services.chat_store import TURN_PAGE_SIZE_MAX, turn_detail

# What a document needs of a turn: an Agent turn keeps its activity beside
# its answer, up to about a megabyte.
TURN_FIELDS = (
    "status", "question", "execution_mode", "assistant_response", "consensus", "sources", "attachments",
    "included_models", "consensus_model", "agent_settings", "agent_answer_fixed_at", "created_at", "completed_at",
    "made_images", "agent_user_notes",
)
# "![…](picture:p2)" names a file only the app can show (agent_web_images.py).
_PICTURE_RE = re.compile(r"!\[[^\]\n]*\]\(\s*picture:[A-Za-z0-9_-]{1,64}\s*\)")
_CODE_RE = re.compile(r"(^ {0,3}(`{3,}|~{3,}).*?^ {0,3}\2[`~]*[ \t]*$|(?<!`)`+(?!`)[^\n]*?(?<!`)`+(?!`))", re.DOTALL | re.MULTILINE)
_CITATION_RE = re.compile(r"\[(S\d+(?:,\s*S?\d+)*)\](?!\()", re.IGNORECASE)


def load_turns(store, uid, chat_id) -> list[dict]:
    """Every message of the chat, oldest first, page after page. Without
    the one still being written."""
    turns, cursor = [], ""
    turns_ref = store._chat_ref(uid, chat_id).collection("turns")
    while True:
        page = store._list_turn_snapshots(uid, chat_id, limit=TURN_PAGE_SIZE_MAX, cursor=cursor,
                                          fields=TURN_FIELDS, checked=bool(cursor))
        rows = [(snapshot.id, snapshot.to_dict() or {}) for snapshot in page["snapshots"]]
        rows = [(turn_id, data) for turn_id, data in rows
                if data.get("status") in {"completed", "failed"} or data.get("agent_answer_fixed_at") is not None]
        answers = store._page_model_answers(turns_ref, rows)
        for turn_id, data in rows:
            turn = turn_detail(turn_id, data, answers.get(turn_id, {}))
            if data.get("agent_user_notes"):
                turn["agent_user_notes"] = data["agent_user_notes"]
            turns.append(turn)
        cursor = page["next_cursor"]
        if not page["has_more"] or not cursor:
            return turns


def bookmark_turns(bookmark) -> list[dict]:
    """The same from a sidebar entry older than saved chats: it holds its
    texts itself."""
    responses = bookmark.get("responses") if isinstance(bookmark.get("responses"), dict) else {}
    labels = bookmark.get("model_labels") if isinstance(bookmark.get("model_labels"), dict) else {}
    return [{
        "question": bookmark.get("query"),
        "consensus": responses.get("consensus"),
        "consensus_model": bookmark.get("consensus_model"),
        "model_answers": {
            provider: {"answer": responses[provider], "model_label": labels.get(provider)}
            for provider in share_snapshots.PROVIDER_ORDER if isinstance(responses.get(provider), str)
        },
        "sources": share_snapshots.sanitize_sources(bookmark.get("sources")),
        "attachments": bookmark.get("attachments"),
        "created_at": bookmark.get("timestamp"),
    }]


def _line(value) -> str:
    return re.sub(r"\s+", " ", str(value or "")).strip()


def _words(value) -> str:
    """Plain text as Markdown: a file or page name is no markup."""
    return re.sub(r"([\\`*_\[\]<>])", r"\\\1", _line(value))


def _url(value) -> str:
    # As the target of a link: a bracket or space would end it early.
    return (_line(value).replace(" ", "%20").replace("(", "%28").replace(")", "%29")
            .replace("<", "%3C").replace(">", "%3E"))


def _answer(text, sources) -> str:
    """The answer with each "[S1]" as a link to its source, code untouched."""
    urls = {source["id"].upper(): _url(source["url"]) for source in sources if source.get("id")}

    def cited(match):
        ids = ["S" + re.sub(r"\D", "", part) for part in match.group(1).split(",")]
        if not all(each in urls for each in ids):
            return match.group(0)
        return " ".join(f"[{each}]({urls[each]})" for each in ids)

    text = quote_refs.strip(str(text or "").replace("\r\n", "\n"))
    parts, end = [], 0
    for code in _CODE_RE.finditer(text):
        parts += [_prose(text[end:code.start()], cited), code.group(0)]
        end = code.end()
    parts.append(_prose(text[end:], cited))
    return "".join(parts).strip()


def _prose(text, cited) -> str:
    kept = _PICTURE_RE.sub("", text)
    if kept != text:
        kept = re.sub(r"\n{3,}", "\n\n", kept)
    return _CITATION_RE.sub(cited, kept)


def _time(value, zone) -> str:
    if not isinstance(value, datetime):
        return ""
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return value.astimezone(zone).strftime("%Y-%m-%d %H:%M")


def _model(turn) -> str:
    settings = turn.get("agent_settings") if isinstance(turn.get("agent_settings"), dict) else {}
    view = share_snapshots.consensus_model_view(turn.get("consensus_model"), settings.get("label") or "") or {}
    return _line(view.get("model") or view.get("label"))


def _note(*parts) -> str:
    said = " · ".join(part for part in parts if part)
    return f"*{said}*" if said else ""


def document(title, turns, *, language=None, zone=None) -> str:
    """The Markdown of ``turns`` (chat_store.turn_detail). A question whose
    answer failed stands on its own."""
    zone = zone or ZoneInfo("UTC")

    def words(text):
        return i18n.t(text, language)

    blocks = [f"# {_words(title)}"] if _line(title) else []
    for turn in turns:
        sources = turn.get("sources") or []
        blocks += [f"## {words('Question')}", _note(_time(turn.get("created_at"), zone)),
                   _question(turn.get("question"), words)]
        blocks.extend(note.strip() for note in turn.get("agent_user_notes") or [] if isinstance(note, str))
        files = [_words(item.get("name")) for item in turn.get("attachments") or [] if isinstance(item, dict)]
        blocks += ["\n".join(f"- {name}" for name in files if name)]
        # The time beside the question is all an entry without saved
        # messages knows.
        answered = _time(turn.get("completed_at"), zone)
        text = _answer(turn.get("consensus"), sources)
        made = share_snapshots.made_images(turn)
        if made:
            text = "\n\n".join(part for part in (_note(words(
                "A picture made with AI belongs here. It is in the chat." if made == 1 else
                "Pictures made with AI belong here. They are in the chat.")), text) if part)
        if text:
            blocks += [f"## {words('Answer')}", _note(_model(turn), answered), text]
        else:
            # Models side by side, nothing written from them.
            for provider, answer in (turn.get("model_answers") or {}).items():
                single = _answer(answer.get("answer"), answer.get("sources") or sources)
                if single:
                    blocks += [f"## {_model_name(provider, answer)}", _note(answered), single]
        blocks += [f"### {words('Sources')}" if sources else "", "\n".join(
            f"- {source['id'] + ': ' if source.get('id') else ''}[{_words(source['title'])}]({_url(source['url'])})"
            for source in sources)]
    return "\n\n".join(block for block in blocks if block) + "\n"


def _question(value, words) -> str:
    """A question about a passage carries it in the words the model reads
    (agent_memory.QUOTE_TYPED_MARKER); here they are the reader's."""
    text = str(value or "").strip()
    if text.startswith(QUOTE_ONLY_PREFIX):
        own, passage = "", text[len(QUOTE_ONLY_PREFIX):]
        said = words("Please comment on this passage from the previous answer:")
    elif QUOTE_TYPED_MARKER in text:
        own, passage = text.split(QUOTE_TYPED_MARKER, 1)
        said = words("Quoted from the previous answer:")
    else:
        return text
    passage = passage.removesuffix("\u201d").strip()
    quote = "\n".join(f"> {line}".rstrip() for line in passage.split("\n"))
    return "\n\n".join(part for part in (own.strip(), said, quote) if part)


def _model_name(provider, answer) -> str:
    return share_snapshots.clean_model_label(answer.get("model_label")) or str(provider)
