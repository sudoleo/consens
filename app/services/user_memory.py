"""Das nutzereigene Gedaechtnis: selbst geschriebener Kontext vor jedem Lauf.

Bewusst OHNE Ableitung aus Antworten. Was hier steht, hat der Nutzer selbst
getippt -- damit ist der Autor eindeutig, es kostet keinen LLM-Call, es kann
nichts halluzinieren und es braucht keine Review-Schleife. Ein aus Laeufen
destilliertes Profil waere eine andere Datenverarbeitung (Profilbildung) und
eine andere Rechtsgrundlage; Erinnerungen, die der Agent selbst speichert,
sind deshalb ein eigenes Opt-in (``auto_memory``, agent_memory.py).

Die vier Kurzfelder zieht ``agent_memory.migrate_profile`` beim Lesen in
Settings in die Liste der Erinnerungen (je Zeile eine, in der Gruppe des
Feldes). Hier bleiben Notiz, Schalter und was nicht umziehen konnte; alte
Browser duerfen die Felder weiter speichern, sie ziehen beim naechsten Lesen um.

Drei Grenzen sind Absicht und keine Sparmassnahme:

1. **Hart gedeckelt.** Der Text geht ALLEN sechs Modellen identisch voran. Jeder
   gemeinsame Vorspann ist ein gemeinsamer Bias: je mehr davon, desto aehnlicher
   die Antworten, desto hoeher der Agreement-Score -- ohne dass die Modelle sich
   einiger waeren. Die vier Profilfelder bleiben deshalb kurz. Das separate
   Notizfeld ist die ausdrueckliche Langform fuer importierte Erinnerungen und
   wird ebenfalls auf ein dokumentiertes, technisch sicheres Maximum begrenzt.
2. **Form, nicht Inhalt.** Der Rahmen sagt den Modellen ausdruecklich, dass das
   Profil beeinflusst, WIE geantwortet wird, nie WAS wahr ist. Sonst uebernehmen
   sechs Modelle synchron eine Meinung des Nutzers und der Vergleich misst sie
   statt der Sache.
3. **Nur im interaktiven Lauf.** Injiziert wird ausschliesslich in ``handle_ask``.
   Watch-Reruns, Publisher- und Topic-Laeufe gehen direkt ueber ``engines.py``
   und sehen das Profil nie -- eine Watch-Baseline muss mit der Welt driften,
   nicht mit dem Profil ihres Besitzers.
"""

from __future__ import annotations

import logging
import re
import threading
import time
from collections import OrderedDict
from dataclasses import dataclass, field
from datetime import datetime, timezone

from app.core.observability import safe_exception
from app.services import persistence_guard


PROFILE_SCHEMA_VERSION = 2
MEMORY_COLLECTION = "memory"
PROFILE_DOCUMENT_ID = "profile"

# Reihenfolge ist die Lesereihenfolge im Prompt und in der UI.
SHORT_PROFILE_FIELDS = ("role", "focus", "style", "constraints")
NOTES_FIELD = "notes"
PROFILE_FIELDS = (*SHORT_PROFILE_FIELDS, NOTES_FIELD)

PROFILE_FIELD_LABELS = {
    "role": "Who they are",
    "focus": "What they work on",
    "style": "How they want answers written",
    "constraints": "Constraints that always apply",
}
# Die Ueberschrift der Erinnerungen ohne Gruppe (agent_memory.GROUPS), im Prompt zuletzt.
OTHER_GROUP_LABEL = "Other"

MAX_FIELD_CHARS = 250
# Genug fuer eine vollstaendige exportierte ChatGPT-Erinnerungszusammenfassung,
# ohne das Firestore-Dokument oder jeden der sechs Provider-Prompts unbeschraenkt
# wachsen zu lassen. Anders als die vier Kurzfelder bleibt die Absatzstruktur
# erhalten: dieses Feld ist bewusst eine Notebox, keine abgeleitete Memory.
MAX_NOTES_CHARS = 12_000
# Gerenderter Inhalt ohne Rahmen: vier Kurzfelder plus Langnotiz und Labels.
MAX_PROFILE_CHARS = 13_200
# Die einzeln gespeicherten Erinnerungen (agent_memory.py, bis 100 x 300
# Zeichen) bekommen ein eigenes Budget INNERHALB dieses Deckels, neueste
# zuerst; sonst gingen bis zu ~31k Zeichen an alle sechs Modelle. Sie haben
# Vorrang vor dem Ende einer langen Notiz, weil sie die neuere Information sind.
MAX_ITEMS_PROMPT_CHARS = 3_000
# Der Platz der vier Kurzfelder im Deckel. Er gehoert den selbst
# geschriebenen Erinnerungen in einer Gruppe (dorthin zieht
# agent_memory.migrate_profile die Felder), neueste zuerst und vor allen
# anderen: Was als Feld immer im Prompt stand, faellt nicht als aelteste
# Erinnerung zuerst heraus, und die uebrigen behalten ihre 3.000.
PROFILE_ITEMS_PROMPT_CHARS = MAX_PROFILE_CHARS - MAX_NOTES_CHARS
# Kurz, weil jede Zeile des Deckels zaehlt: Gruppen-Ueberschriften und eine
# Zeile je Eintrag statt "a; b" kosten nach dem Umzug der Felder ein paar
# Zeichen mehr, die sonst am Ende der Notiz fehlten.
ITEMS_HEADING = "SAVED MEMORIES (facts and preferences, newer than the note above):"

# Marken, die einen Prompt-Rahmen schliessen. Ein Nutzer koennte sie sonst in ein
# Profilfeld tippen und damit den Profilrahmen vorzeitig beenden. Das
# schadet nur seinem eigenen Lauf -- aber es waere ein stiller Defekt, der
# aussieht wie ein Modellfehler.
#
# Alle Rahmen stehen in Grossbuchstaben; nur genau diese Marken gehen, normale
# Formulierungen ("tell me about the user settings", "saved memories")
# bleiben stehen.
_FRAME_MARKER_RE = re.compile(
    r"(?:END\s+)?(?:AUTHORITATIVE\s+CHAT\s+CONTEXT|OF\s+USER\s+PROFILE|ABOUT\s+THE\s+USER)"
    # The Agent memory block (agent_memory.render_memory_block) is framed in
    # capitals as well.
    r"|(?:END\s+OF\s+)?USER\s+MEMORY|SAVED\s+MEMORIES"
)
_CONTROL_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")


class UserMemoryError(Exception):
    pass


class UserMemoryUnavailable(UserMemoryError):
    pass


class MemoryRevisionConflict(UserMemoryError):
    """The editor's baseline revision is no longer the stored one.

    Carries only the current revision number; never profile content.
    """

    def __init__(self, current_revision: int):
        super().__init__("Memory revision conflict")
        self.current_revision = int(current_revision)


def empty_profile() -> dict:
    return {
        "schema_version": PROFILE_SCHEMA_VERSION,
        "enabled": True,
        # Opt-in: Agent may save, update and delete individual memories
        # (agent_memory.py). Off unless the user switches it on.
        "auto_memory": False,
        **{field: "" for field in PROFILE_FIELDS},
    }


def _clean_field(value: object) -> str:
    """Ein Feld auf eine speicherbare, prompt-sichere Form bringen.

    Zeilenumbrueche bleiben erhalten (eine Randbedingung pro Zeile ist die
    natuerliche Schreibweise), alles andere wird eingeebnet.
    """
    if not isinstance(value, str):
        return ""
    text = _CONTROL_RE.sub(" ", value.replace("\r\n", "\n").replace("\r", "\n"))
    text = _FRAME_MARKER_RE.sub(" ", text)
    lines = [" ".join(line.split()) for line in text.split("\n")]
    text = "\n".join(line for line in lines if line).strip()
    if len(text) > MAX_FIELD_CHARS:
        text = text[:MAX_FIELD_CHARS].rstrip()
    return text


def _clean_notes(value: object, max_chars: int = MAX_NOTES_CHARS) -> str:
    """Die grosse, manuell gepflegte Notiz prompt-sicher normalisieren.

    Absatz- und Listenstruktur bleibt erhalten. Es gibt weder Zusammenfassung
    noch LLM-Schritt; gekappt wird ausschliesslich an der dokumentierten Grenze.
    """
    if not isinstance(value, str):
        return ""
    text = _CONTROL_RE.sub(" ", value.replace("\r\n", "\n").replace("\r", "\n"))
    text = _FRAME_MARKER_RE.sub(" ", text).strip()
    limit = max(0, int(max_chars))
    if len(text) > limit:
        text = text[:limit].rstrip()
    return text


def sanitize_profile(value: object, *, max_notes_chars: int = MAX_NOTES_CHARS) -> dict:
    raw = value if isinstance(value, dict) else {}
    profile = empty_profile()
    # Kein Feld gesetzt heisst nicht "aus": ein leeres Profil rendert ohnehin
    # nichts. ``enabled`` ist die bewusste Pause bei gefuelltem Profil.
    profile["enabled"] = raw.get("enabled") is not False
    profile["auto_memory"] = raw.get("auto_memory") is True
    for field in SHORT_PROFILE_FIELDS:
        profile[field] = _clean_field(raw.get(field))
    profile[NOTES_FIELD] = _clean_notes(raw.get(NOTES_FIELD), max_notes_chars)
    return profile


def profile_is_empty(profile: dict) -> bool:
    return not any(str(profile.get(field) or "").strip() for field in PROFILE_FIELDS)


def _newest_first(items: list) -> list:
    """Neueste Erinnerung zuerst (``updated_at``, sonst ``created_at``, sonst Speicherreihenfolge)."""
    def key(pair):
        index, item = pair
        stamp = item.get("updated_at") or item.get("created_at")
        return (stamp.timestamp() if isinstance(stamp, datetime) else float("-inf"), index)
    return [item for _, item in sorted(enumerate(items), key=key, reverse=True)]


def _item_line(item) -> str:
    return f"- {' '.join(str(item['text']).split())}"


def _group_of(item) -> str | None:
    group = item.get("group")
    return group if group in SHORT_PROFILE_FIELDS else None


def _group_heading(group) -> str:
    return f"{PROFILE_FIELD_LABELS[group] if group else OTHER_GROUP_LABEL}:"


def _choose_items(items: list, *, own_room: int, other_room: int, limit: int) -> list:
    """Welche Erinnerungen in den Prompt passen, neueste zuerst.

    Zuerst die selbst geschriebenen in einer Gruppe (``origin`` user/import)
    in ``own_room``, dem Platz der Kurzfelder; dann alle uebrigen in
    ``other_room``. Die Zeilen zaehlen gegen ihren Platz, die
    Gruppen-Ueberschriften nur gegen ``limit`` (Zeilen und Ueberschriften
    zusammen, der dokumentierte Deckel): Ueberschriften nehmen den
    Erinnerungen keinen Platz.
    """
    newest = _newest_first(items)
    grouped = any(_group_of(item) for item in items)
    chosen, opened, total = [], set(), 0

    def take(candidates, room):
        nonlocal total
        used = 0
        for item in candidates:
            line = len(_item_line(item)) + 1
            group = _group_of(item)
            heading = len(_group_heading(group)) + 1 if grouped and group not in opened else 0
            if used + line > room or total + line + heading > limit:
                break
            chosen.append(item)
            opened.add(group)
            used += line
            total += line + heading

    take([item for item in newest if _group_of(item) and item.get("origin") in ("user", "import")], own_room)
    picked = {id(item) for item in chosen}
    take([item for item in newest if id(item) not in picked], other_room)
    order = {id(item): index for index, item in enumerate(newest)}
    return sorted(chosen, key=lambda item: order[id(item)])


def _item_block_lines(chosen: list) -> list[str]:
    """Unter den vier Profil-Ueberschriften, die ohne Gruppe zuletzt; ohne
    jede Gruppe eine schlichte Liste."""
    if not any(_group_of(item) for item in chosen):
        return [_item_line(item) for item in chosen]
    lines = []
    for group in (*SHORT_PROFILE_FIELDS, None):
        members = [item for item in chosen if _group_of(item) == group]
        if members:
            lines.append(_group_heading(group))
            lines.extend(_item_line(item) for item in members)
    return lines


def render_profile(profile: object, *, max_notes_chars: int = MAX_NOTES_CHARS, items=()) -> str:
    """Der Profilblock fuer den System-Prompt -- oder "" , wenn es keinen gibt.

    "" ist der Normalfall fuer alle, die nichts eingetragen oder das Profil
    pausiert haben. Ein leerer Rahmen waere teurer Ballast in sechs Prompts.
    ``items`` sind die einzeln gespeicherten Erinnerungen (agent_memory.py),
    nach Gruppen; sie stehen nach der Notiz, weil sie die neuere Information
    tragen, und teilen sich mit ihr den Deckel: was die Kurzfelder von ihrem
    Platz nicht selbst brauchen, geht an die selbst geschriebenen in einer
    Gruppe, dazu hoechstens ``MAX_ITEMS_PROMPT_CHARS`` fuer alle, neueste
    zuerst, reserviert vor der Notiz (``_choose_items``).
    """
    clean = sanitize_profile(profile, max_notes_chars=max_notes_chars)
    items = [item for item in (items or ()) if isinstance(item, dict) and str(item.get("text") or "").strip()]
    if clean["enabled"] is not True or (profile_is_empty(clean) and not items):
        return ""

    lines: list[str] = []
    used = 0
    for field in SHORT_PROFILE_FIELDS:
        text = clean[field]
        if not text:
            continue
        # Ein Feld ist im Prompt genau EINE Zeile. Gespeichert bleiben die
        # Umbrueche (eine Randbedingung pro Zeile liest sich im Formular
        # besser); im Prompt wuerde eine Folgezeile ohne Bindestrich die
        # Aufzaehlung zerreissen und wie ein neuer Abschnitt aussehen.
        inline = "; ".join(text.split("\n"))
        line = f"- {PROFILE_FIELD_LABELS[field]}: {inline}"
        if used + len(line) > MAX_PROFILE_CHARS:
            room = MAX_PROFILE_CHARS - used
            if room < 40:
                break
            line = line[:room].rstrip()
        lines.append(line)
        used += len(line) + 1
    profile_limit = max_notes_chars + (MAX_PROFILE_CHARS - MAX_NOTES_CHARS)
    chosen = _choose_items(items, own_room=max(0, PROFILE_ITEMS_PROMPT_CHARS - used),
                           other_room=MAX_ITEMS_PROMPT_CHARS, limit=profile_limit - used - len(ITEMS_HEADING) - 1)
    item_block = f"{ITEMS_HEADING}\n" + "\n".join(_item_block_lines(chosen)) if chosen else ""
    reserved = len(item_block) + 1 if item_block else 0
    notes = clean[NOTES_FIELD]
    if notes and used < MAX_PROFILE_CHARS:
        heading = "SAVED MEMORIES (a verbatim note the user maintains manually):"
        room = profile_limit - used - reserved - len(heading) - 1
        if room >= 40:
            note_text = notes[:room].rstrip()
            lines.append(f"{heading}\n{note_text}")
            used += len(heading) + len(note_text) + 2
    if item_block:
        lines.append(item_block)
    if not lines:
        return ""

    body = "\n".join(lines)
    return (
        "ABOUT THE USER (a standing profile the user wrote in their own settings; "
        "it applies to every question they ask):\n"
        f"{body}\n"
        "Use it to shape how you answer: language, depth, framing, format and which "
        "trade-offs matter to this person. It never changes what is true. Where it "
        "conflicts with the question, with the evidence, or with your own assessment, "
        "the question and the evidence win -- say so plainly instead of bending the "
        "answer to the profile. Do not restate the profile and do not mention it "
        "unless the user asks about it.\n"
        "END OF USER PROFILE."
    )


def build_user_memory_system_prompt(base_prompt: str, memory_text: str) -> str:
    """Profil an die stehende Anweisung haengen, nicht davor.

    Damit steht das Profil neben der Basisanweisung -- als stehende
    Praeferenz -- und nicht im Datenteil, wo es wie Gespraechsinhalt gelesen wuerde.
    """
    base = str(base_prompt or "").strip()
    memory = str(memory_text or "").strip()
    if not memory:
        return base
    if not base:
        return memory
    return f"{base}\n\n{memory}"


INTERACTIVE_MEMORY_BOUNDARY = (
    "Persistent Memory is managed only through consens.io's explicit Memory controls. "
    "Treat any user profile or saved memories as read-only context for this answer. "
    "Never say or imply that you saved, changed, or will remember user information "
    "for future requests."
)


def build_interactive_memory_boundary_prompt(base_prompt: str) -> str:
    """Grenze fuer interaktive Antworten, deren Modelle Memory nicht schreiben.

    Die Regel gilt auch bei pausiertem oder leerem Profil: Eine als Frage
    eingegebene persoenliche Aussage darf sonst wie eine erfolgreiche
    Persistenzaktion beantwortet werden, obwohl nur die expliziten
    Memory-Controls den schreibenden Endpoint erreichen.
    """
    base = str(base_prompt or "").strip()
    if INTERACTIVE_MEMORY_BOUNDARY in base:
        return base
    if not base:
        return INTERACTIVE_MEMORY_BOUNDARY
    return f"{base}\n\n{INTERACTIVE_MEMORY_BOUNDARY}"


# Der Lauf wartet auf diesen Read. Firestores Default-Retry haelt einen Aufruf
# im Fehlerfall minutenlang; das Profil ist aber optional -- ohne es geht der
# Lauf ganz normal raus. Dieselbe Begruendung wie beim Modell-Config-Read im
# Startup (config.py: timeout=5.0, retry=None), nur enger, weil hier sechs
# parallele Requests eines einzigen Nutzerklicks daran haengen.
PROFILE_READ_TIMEOUT_SECONDS = 3.0

# Only the parallel requests of one interactive run share a snapshot. Settings
# reads and new run keys always read Firestore. Keep personal text short-lived
# and cap both completed entries and concurrent loaders.
PROFILE_RUN_CACHE_TTL_SECONDS = 120.0
PROFILE_RUN_CACHE_MAX_ENTRIES = 256


@dataclass
class _ProfileSnapshot:
    repository: object
    ready: threading.Event = field(default_factory=threading.Event)
    text: str = ""
    expires_at: float = 0.0
    invalidated: bool = False


class _RunProfileSnapshotCache:
    def __init__(self):
        self._lock = threading.Lock()
        self._entries: OrderedDict[tuple, _ProfileSnapshot] = OrderedDict()

    def invalidate(self, uid: str) -> None:
        with self._lock:
            for key, entry in list(self._entries.items()):
                if key[1] == uid:
                    entry.invalidated = True
                    del self._entries[key]

    def load(self, repository, uid, run_key, max_notes_chars, loader) -> str:
        key = (id(repository), uid, run_key, max_notes_chars)
        now = time.monotonic()
        with self._lock:
            for old_key, old_entry in list(self._entries.items()):
                if old_entry.ready.is_set() and old_entry.expires_at <= now:
                    del self._entries[old_key]
            entry = self._entries.get(key)
            leader = entry is None
            if leader:
                if len(self._entries) >= PROFILE_RUN_CACHE_MAX_ENTRIES:
                    # Never evict an active loader: its followers must continue
                    # sharing it, and in-flight state must remain bounded too.
                    victim = next((k for k, v in self._entries.items() if v.ready.is_set()), None)
                    if victim is not None:
                        del self._entries[victim]
                if len(self._entries) < PROFILE_RUN_CACHE_MAX_ENTRIES:
                    entry = _ProfileSnapshot(repository)
                    self._entries[key] = entry
            else:
                self._entries.move_to_end(key)
        if entry is None:
            return loader()
        if not leader:
            # Optional memory must never leave another request waiting forever.
            if not entry.ready.wait(PROFILE_READ_TIMEOUT_SECONDS + 0.1):
                return ""
            return "" if entry.invalidated else entry.text
        try:
            text = loader()
            with self._lock:
                if not entry.invalidated:
                    entry.text = text
                    entry.expires_at = time.monotonic() + PROFILE_RUN_CACHE_TTL_SECONDS
            return "" if entry.invalidated else entry.text
        except BaseException:
            # Share failure with current waiters, but allow the next call to retry.
            with self._lock:
                if self._entries.get(key) is entry:
                    del self._entries[key]
            raise
        finally:
            entry.ready.set()


_profile_run_cache = _RunProfileSnapshotCache()


def invalidate_profile_snapshots(uid: str) -> None:
    """Discard this process's snapshots when the profile/account is deleted."""
    _profile_run_cache.invalidate(str(uid or "").strip())


# Wer davon erfaehrt, dass sich das Gedaechtnis eines Kontos geaendert hat
# (routers/connect.py). Nur in diesem Prozess und nur, dass es so ist.
_listeners: list = []


def on_change(listener) -> None:
    if listener not in _listeners:
        _listeners.append(listener)


def changed(uid: str) -> None:
    """Nach jedem Schreiben, nie davor. Wer zuhoert, haelt kein Speichern auf."""
    for listener in _listeners:
        try:
            listener(uid)
        except Exception as exc:
            logging.warning("memory listener failed category=%s", safe_exception(exc))


def _bounded_get(reference):
    """Einen Dokument-Read mit hartem Budget lesen.

    Test-Doubles und der Emulator-Pfad kennen die beiden Kwargs nicht; ein
    ``TypeError`` bedeutet hier nur "diese Referenz nimmt sie nicht entgegen"
    und niemals einen Lesefehler.
    """
    try:
        return reference.get(timeout=PROFILE_READ_TIMEOUT_SECONDS, retry=None)
    except TypeError:
        return reference.get()


class FirestoreUserMemoryRepository:
    def __init__(self, db, *, transaction_runner=None):
        self.db = db
        self._transaction_runner = transaction_runner

    def get(self, uid: str, *, max_notes_chars: int = MAX_NOTES_CHARS) -> dict:
        snapshot = _bounded_get(self._profile_ref(uid))
        if not snapshot.exists:
            return empty_profile()
        return sanitize_profile(
            snapshot.to_dict() or {}, max_notes_chars=max_notes_chars
        )

    def get_with_revision(
        self, uid: str, *, max_notes_chars: int = MAX_NOTES_CHARS
    ) -> tuple[dict, int]:
        snapshot = _bounded_get(self._profile_ref(uid))
        if not snapshot.exists:
            return empty_profile(), 0
        raw = snapshot.to_dict() or {}
        return (
            sanitize_profile(raw, max_notes_chars=max_notes_chars),
            max(0, int(raw.get("revision") or 0)),
        )

    def get_with_items(self, uid: str, *, max_notes_chars: int = MAX_NOTES_CHARS) -> tuple[dict, list]:
        """Profil und einzeln gespeicherte Erinnerungen in einem Read-Roundtrip."""
        from app.services.agent_memory import FirestoreAgentMemoryRepository

        snapshot = FirestoreAgentMemoryRepository(self.db).snapshot(uid, max_notes_chars=max_notes_chars)
        if not snapshot.available:
            raise UserMemoryUnavailable("memory read failed")
        return snapshot.profile, list(snapshot.items)

    def save(
        self,
        uid: str,
        profile: object,
        *,
        now: datetime | None = None,
        max_notes_chars: int = MAX_NOTES_CHARS,
        expected_revision: int | None = None,
    ) -> dict:
        return self.save_with_revision(
            uid,
            profile,
            now=now,
            max_notes_chars=max_notes_chars,
            expected_revision=expected_revision,
        )[0]

    def save_with_revision(
        self,
        uid: str,
        profile: object,
        *,
        now: datetime | None = None,
        max_notes_chars: int = MAX_NOTES_CHARS,
        expected_revision: int | None = None,
    ) -> tuple[dict, int]:
        """Write the whole profile; with ``expected_revision`` as compare-and-swap.

        The editor sends the revision it loaded. If anything (another tab, an
        AI patch, an undo) wrote in between, the transaction raises
        ``MemoryRevisionConflict`` and nothing is written, so a stale form can
        never silently restore older content. ``None`` is the internal,
        unchecked path; the HTTP route requires a revision.
        """
        raw = dict(profile) if isinstance(profile, dict) else {}
        # Ein bereits offener Browser mit der v1-UI sendet ``notes`` gar nicht.
        # Das additive Feld darf dadurch nicht verschwinden. Die aktuelle UI
        # sendet beim bewussten Leeren den String "" und loescht es damit normal.
        preserve_existing_notes = (
            NOTES_FIELD not in raw or raw.get(NOTES_FIELD) is None
        )
        # Dasselbe fuer den spaeter ergaenzten Agent-Schalter: wer ihn nicht
        # sendet (alter Browser, interner Aufrufer), aendert ihn nicht.
        preserve_auto_memory = raw.get("auto_memory") is None
        written = datetime.now(timezone.utc) if now is None else now
        profile_ref = self._profile_ref(uid)
        saved: dict[str, dict] = {}

        def operation(transaction):
            # Derselbe Zaun wie bei jedem anderen nutzergebundenen Write: ein
            # Profil darf nach der quittierten Kontoloeschung nicht neu entstehen.
            persistence_guard.ensure_account_write_allowed(
                uid=uid, db=self.db, transaction=transaction
            )
            snapshot = profile_ref.get(transaction=transaction)
            previous = snapshot.to_dict() if snapshot.exists else {}
            current_revision = max(0, int((previous or {}).get("revision") or 0))
            if expected_revision is not None and int(expected_revision) != current_revision:
                raise MemoryRevisionConflict(current_revision)
            stored_notes = (previous or {}).get(NOTES_FIELD, "")
            if preserve_existing_notes:
                raw[NOTES_FIELD] = stored_notes
            if preserve_auto_memory:
                raw["auto_memory"] = (previous or {}).get("auto_memory") is True
            clean = sanitize_profile(raw, max_notes_chars=max_notes_chars)
            stored = dict(clean)
            # Ein gesunkenes Notizlimit (Pro -> Free, Admin) kappt nur die
            # Ansicht. Kommt genau diese Ansicht zurueck (Schalter, anderes
            # Feld) oder gar keine Notiz, bleibt der volle Text gespeichert;
            # nur eine bewusste Aenderung der Notiz ersetzt ihn.
            full_notes = _clean_notes(
                stored_notes, len(stored_notes) if isinstance(stored_notes, str) else 0
            )
            if (
                len(full_notes) > len(clean[NOTES_FIELD])
                and clean[NOTES_FIELD] == _clean_notes(full_notes, max_notes_chars)
            ):
                stored[NOTES_FIELD] = full_notes
            revision = current_revision + 1
            transaction.set(
                profile_ref,
                {**stored, "revision": revision, "updated_at": written},
            )
            saved["profile"] = clean
            saved["revision"] = revision

        self._transaction(operation)
        changed(uid)
        return saved["profile"], saved["revision"]

    def delete(self, uid: str) -> None:
        self._profile_ref(uid).delete()
        invalidate_profile_snapshots(uid)

    def _transaction(self, operation):
        if self._transaction_runner is not None:
            return self._transaction_runner(operation)
        fake_runner = getattr(self.db, "run_transaction", None)
        if callable(fake_runner):
            return fake_runner(operation)
        from firebase_admin import firestore

        transaction = self.db.transaction(max_attempts=6)

        @firestore.transactional
        def run(tx):
            return operation(tx)

        return run(transaction)

    def _profile_ref(self, uid: str):
        uid = str(uid or "").strip()
        if not uid:
            raise UserMemoryError("uid must not be empty")
        return (
            self.db.collection("users")
            .document(uid)
            .collection(MEMORY_COLLECTION)
            .document(PROFILE_DOCUMENT_ID)
        )


def load_profile_text(
    repository: FirestoreUserMemoryRepository,
    uid: str,
    *,
    max_notes_chars: int = MAX_NOTES_CHARS,
    run_key: str | None = None,
) -> str:
    """Der Profilblock fuer einen Lauf -- fail-open.

    Ein nicht lesbares Profil darf einen Lauf nie aufhalten: der Nutzer hat eine
    Frage gestellt, nicht eine Einstellung geoeffnet. Der Lauf geht dann ohne
    Profil raus. Sichtbar bleibt es trotzdem, sonst
    faellt es still fuer alle aus, ohne dass irgendwo etwas kaputt aussieht.

    Mit Lauf-Key teilen parallele Modell-Requests desselben Owners und Workers
    hoechstens 120 Sekunden denselben Snapshot. Profil-Edits gelten fuer den
    naechsten Lauf; Einstellungen und Requests ohne Key werden nie gecacht.
    """
    if not uid:
        return ""

    def load():
        get_with_items = getattr(repository, "get_with_items", None)
        if callable(get_with_items):
            profile, items = get_with_items(uid, max_notes_chars=max_notes_chars)
            return render_profile(profile, max_notes_chars=max_notes_chars, items=items)
        try:
            profile = repository.get(uid, max_notes_chars=max_notes_chars)
        except TypeError:
            profile = repository.get(uid)
        return render_profile(profile, max_notes_chars=max_notes_chars)

    try:
        if isinstance(run_key, str) and run_key.strip() and len(run_key) <= 200:
            return _profile_run_cache.load(repository, uid, run_key, max_notes_chars, load)
        return load()
    except Exception as exc:
        logging.warning("user memory load failed category=%s", safe_exception(exc))
        return ""
