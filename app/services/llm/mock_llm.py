"""Deterministische LLM-Mocks fuer die Playwright-E2E-Suite (MOCK_LLM=1).

Kein Produktionspfad: alle Hooks pruefen mock_llm_enabled() und sind No-ops,
solange die Env-Variable nicht gesetzt ist. Die Mocks setzen bewusst an den
untersten Seams an (Provider-Call in _run_ask, Engine-Dispatch in
consensus_engine), damit SSE-Packing, JSON-Parsing, Anchor-/Quote-
Verifikation und Agreement-Score im Test echt durchlaufen.

Fixture-Vertrag (wichtig fuer die Zitat-Verifikation in consensus_engine):
- Die Judge-Prompts fassen jede Modellantwort in einen Block
  <response label="Model X">...</response> (_response_block); der Mock liest
  Labels und Text aus diesen Bloecken.
- Alle Antworten ausser Grok enthalten SHARED_FACT woertlich; Grok enthaelt
  DISSENT_FACT. Quotes im Mock-Differences-JSON sind Substrings dieser Saetze,
  sonst leert _verify_differences_data sie.
- Differences zeigen ueber die Satznummer ("s") in die Konsensantwort, der
  Coverage-Judge ueber die Satz-ID ("s3"). Beide liest der Mock aus dem
  nummerierten Konsenstext im Prompt (_mock_sentence_number).
- Der Coverage-Mock deckt die verbindliche ID-Liste VOLLSTAENDIG ab; sonst
  laeuft im Test die Nachforderung an, die es in der Fixture nicht gibt.
"""

import json
import os
import re
import time


def mock_llm_enabled() -> bool:
    return os.environ.get("MOCK_LLM") == "1"


def _delay_seconds() -> float:
    """Delta-Delay, damit Streaming im Test als Zwischenzustand sichtbar ist."""
    try:
        return max(0.0, float(os.environ.get("MOCK_LLM_DELAY_MS", "25"))) / 1000.0
    except ValueError:
        return 0.025


SHARED_FACT = "The Eiffel Tower is located in Paris and was completed in 1889."
DISSENT_FACT = "The Eiffel Tower was completed in 1887, two years earlier than commonly stated."

MOCK_MODEL_ANSWERS = {
    "OpenAI": f"**OpenAI mock answer.** {SHARED_FACT} It stands about 330 metres tall.",
    "Mistral": f"**Mistral mock answer.** {SHARED_FACT} It was built for the World's Fair.",
    "Anthropic": f"**Claude mock answer.** {SHARED_FACT} Gustave Eiffel's company built it.",
    "Gemini": f"**Gemini mock answer.** {SHARED_FACT} It is visited by millions of people each year.",
    "DeepSeek": f"**DeepSeek mock answer.** {SHARED_FACT} It was the world's tallest structure until 1930.",
    "Grok": f"**Grok mock answer.** {DISSENT_FACT} It stands about 330 metres tall.",
}

MOCK_CONSENSUS_TEXT = (
    "## Mock consensus\n\n"
    f"{SHARED_FACT} It stands about 330 metres tall and was built for the World's Fair.\n\n"
    "One model dates the completion to 1887, which contradicts the other responses."
)


def mock_fetched_page(url: str) -> dict:
    """The page read_source (agent_read_source) opens, without a fetch or cost.

    Settles the fixture's contradiction: the page states SHARED_FACT."""
    return {"status": "completed", "url": url, "title": "Mock source page", "http_status": 200, "error": "",
            "text": f"# Mock source page\n\n{SHARED_FACT} The opening was on 31 March 1889."}


def _record_usage(prompt: str, text: str) -> None:
    """Ein plausibler gemessener Call, damit lokale Mock-Laeufe das
    Tokenkonto bewegen (Ring/Panel sind sonst im Test nie sichtbar belastet)."""
    from app.services.llm.usage_meter import record_mock_call
    record_mock_call(prompt, text)


def _chunks(text: str, size: int = 12):
    for start in range(0, len(text), size):
        yield text[start:start + size]


def mock_ask_stream(provider_label: str, question: str):
    """Ersatz fuer streaming.stream_model_query: liefert dieselben StreamEvents
    ({type: delta/final}), die streaming_model_response erwartet."""
    text = MOCK_MODEL_ANSWERS.get(provider_label, f"**{provider_label} mock answer.** {SHARED_FACT}")
    delay = _delay_seconds()
    for chunk in _chunks(text):
        if delay:
            time.sleep(delay)
        yield {"type": "delta", "text": chunk}
    _record_usage(question, text)
    yield {"type": "final", "result": {"text": text, "sources": []}}


def mock_ask_result(provider_label: str, question: str):
    """Ersatz fuer engines.query_model (nicht-streamender Pfad)."""
    text = MOCK_MODEL_ANSWERS.get(provider_label, f"**{provider_label} mock answer.** {SHARED_FACT}")
    _record_usage(question, text)
    return {"text": text, "sources": []}


def _mock_sentence_number(prompt: str, needle: str, default: int) -> int:
    """Nummer des Konsens-Satzes, der `needle` enthaelt.

    Der Judge referenziert Saetze ueber ihre Nummer statt ueber eine
    Abschrift (siehe _enumerate_consensus_sentences). Der Mock liest die
    Nummern aus dem echten Prompt aus, damit die Fixture nicht an einer
    hartkodierten Zaehlung haengt, sobald sich MOCK_CONSENSUS_TEXT aendert.
    """
    _, _, numbered = prompt.partition("Consensus answer (sentences numbered):")
    # Bis zur naechsten Marke, nicht bis zum Zeilenende: mehrere Saetze koennen
    # in derselben Zeile stehen.
    for number, text in re.findall(r"\[(\d+)\]\s*([^\[\n]*)", numbered):
        if needle in text:
            return int(number)
    return default


def _mock_labels(prompt: str):
    """(labels, dissentierendes Label) aus dem echten Prompt.

    Die Anonymisierung (Model A/B/...) wird pro Aufruf zufaellig gemischt;
    der Mock ermittelt das dissentierende Label daher aus dem Prompt selbst:
    es ist die Antwortzeile, die den DISSENT_FACT-Marker "1887" enthaelt.
    """
    labeled = re.findall(r'<response label="(Model [A-Z])">\n(.*?)\n</response>', prompt, flags=re.DOTALL)
    labels = [label for label, _ in labeled]
    dissent_label = next((label for label, text in labeled if "1887" in text), None)
    return labels, dissent_label


def _build_mock_coverage_json(prompt: str) -> str:
    """Baut das Coverage-JSON aus dem echten Coverage-Prompt.

    Deckt die verbindliche ID-Liste vollstaendig ab - genau das prueft der
    Server danach. Der dritte Konsens-Satz ("One model dates ...") wird
    bewusst als `context_only` eingestuft: so laeuft im Test auch der Pfad
    durch, auf dem ein Satz ausdruecklich KEINE Marke bekommt.
    """
    labels, dissent_label = _mock_labels(prompt)
    _, _, listed = prompt.partition("Binding list of sentence ids (one entry each, in this order):")
    ids = re.findall(r'"(s\d+)"', listed.split("\n\n", 1)[0])

    disputed = f"s{_mock_sentence_number(prompt, '1889', 1)}"
    meta = f"s{_mock_sentence_number(prompt, 'One model dates', 3)}"

    sentences = []
    for key in ids:
        if key == meta:
            sentences.append({
                "id": key,
                "classification": "context_only",
                "models": {label: "not_addressed" for label in labels},
                "counter_quotes": [],
            })
            continue
        contradicts = key == disputed and bool(dissent_label)
        sentences.append({
            "id": key,
            "classification": "claim",
            "models": {
                label: ("contradicts" if contradicts and label == dissent_label else "supports")
                for label in labels
            },
            "counter_quotes": (
                [{"model": dissent_label, "quote": "was completed in 1887", "target": "1889"}]
                if contradicts else []
            ),
        })
    return json.dumps({"sentences": sentences})


def _build_mock_differences_json(prompt: str) -> str:
    """Baut das Judge-JSON aus dem echten Differences-Prompt."""
    labels, dissent_label = _mock_labels(prompt)
    agree = [label for label in labels if label != dissent_label]

    disputed_sentence = _mock_sentence_number(prompt, "1889", 1)

    differences = []
    if dissent_label and agree:
        differences.append({
            "claim": "Completion year of the Eiffel Tower",
            # Zeigt bewusst auf denselben Satz wie der dissentierende Claim:
            # dort darf nur EIN sichtbares Signal stehen (Badge statt Marker).
            "s": disputed_sentence,
            "type": "contradiction",
            "severity": "major",
            "positions": [
                {"stance": "Completed in 1889", "models": agree[:2], "quote": "was completed in 1889",
                 "in_answer": True},
                {"stance": "Completed in 1887", "models": [dissent_label], "quote": "was completed in 1887",
                 "in_answer": False},
            ],
            "verify": "Check the completion year of the Eiffel Tower.",
        })

    return json.dumps({
        "differences": differences,
        "best_model": (agree or labels)[0] if labels else "Model A",
    })


# Feste Gruppenregel des Import-Mocks: das erste Stichwort entscheidet, in
# dieser Reihenfolge; ohne Stichwort keine Gruppe ("").
_MOCK_IMPORT_GROUPS = (
    ("role", re.compile(r"\b(?:i am|i'm|i work as|ich bin|ich arbeite als)\b", re.IGNORECASE)),
    ("style", re.compile(r"\b(?:prefers?|answers?|antworten?|bevorzugt?)\b", re.IGNORECASE)),
    ("constraints", re.compile(r"\b(?:always|never|immer|nie)\b", re.IGNORECASE)),
    ("focus", re.compile(r"\b(?:working on|building|project|plans?|arbeite an|projekt)\b", re.IGNORECASE)),
)


# Dateien eines Coding-Agenten (memory_import.CODING_RULES im Prompt): eine
# Regel fuer die eigene Arbeit des Agenten faellt weg, eine Vorliebe nur
# fuers Programmieren bekommt den Geltungsbereich vorne in den Satz.
_MOCK_AGENT_JOB = re.compile(r"(?i:\b(?:commit|push|deploy|worktree)\w*)|\bCI\b")
_MOCK_CODING_ONLY = re.compile(r"\b(?:code|coding|refactor\w*|tests?)\b", re.IGNORECASE)


def mock_review_text(given: dict) -> str:
    """Die Pruefung einer Abo-Antwort (connect_review): eine Marke auf den
    ersten Woertern der Antwort, keine bei einer Frage mit "no objection"."""
    if "no objection" in given["question"].lower():
        return '{"marks": [], "summary": "Mock: checked, no objection."}'
    line = next(line for line in given["answer"].splitlines() if line.strip())
    return json.dumps({"marks": [{
        "quote": " ".join(line.split()[:6]), "kind": "wrong", "note": "Mock: this is not right.",
        "source": "https://example.com/mock-review",
    }], "summary": "Mock: the beginning is not right."}, ensure_ascii=False)


def mock_import_memories(text: str, *, coding: bool = False) -> list[dict]:
    """Eine Erinnerung je nicht leerer Zeile oder Aufzaehlung (ohne
    Markdown-Ueberschriften), hoechstens 100, Gruppe nach _MOCK_IMPORT_GROUPS:
    ein Browser-Test spielt den Import damit ohne Modell durch. ``coding``
    (Quelle Claude Code oder Codex): ohne Zeilen zu Commit, Push, Deploy,
    Worktree oder CI, Zeilen zu Code oder Tests mit "When coding: " davor."""
    memories = []
    for line in text.splitlines():
        line = re.sub(r"^\s*(?:[-*•]|\d+[.)])\s+", "", line).strip()
        if not line or line.startswith("#"):
            continue
        group = next((name for name, pattern in _MOCK_IMPORT_GROUPS if pattern.search(line)), "")
        if coding and _MOCK_AGENT_JOB.search(line):
            continue
        if coding and _MOCK_CODING_ONLY.search(line):
            line = "When coding: " + line[:1].lower() + line[1:]
        memories.append({"text": line, "group": group})
    return memories[:100]


def _mock_engine_output(prompt: str, json_mode: bool) -> str:
    if json_mode:
        if "<PASTED_TEXT>" in prompt:
            # Erinnerungen aus eingefuegtem Text (memory_import.PROMPT); zuerst,
            # weil der eingefuegte Text die Marken der anderen Prompts tragen kann.
            task, block = prompt.split("<PASTED_TEXT>", 1)
            block = block.rsplit("</PASTED_TEXT>", 1)[0]
            return json.dumps({"memories": mock_import_memories(block, coding="When coding:" in task)})
        if "You compare the STANDING answer" in prompt:
            change = {
                "changed": False, "severity": "minor", "cause": "none", "evidence": [],
                "change_summary": "No material change.",
                "held_summary": "The core answer is unchanged.",
            }
            if "<USER_GOAL_JSON>" in prompt:
                change.update({
                    "condition_status": "unknown",
                    "condition_reason": "The answer does not settle the goal yet.",
                    "condition_evidence": [],
                })
            return json.dumps(change)
        if "<CHAT_TITLE_QUESTION>" in prompt:
            # Sidebar-Titel (chat_titles.py): deterministisch aus der Frage.
            question = prompt.split("<CHAT_TITLE_QUESTION>", 1)[1].split("</CHAT_TITLE_QUESTION>", 1)[0]
            words = question.split()[:4]
            return json.dumps({"title": "Topic: " + " ".join(words).rstrip("?.!,"), "topic": " ".join(words[:2]).rstrip("?.!,")})
        if "<LAST_ANSWER>" in prompt:
            # Die naechste Nachricht (next_message.py): nur wo die Frage
            # danach verlangt, sonst faende jede andere Suite ein graues Wort im Feld.
            question = prompt.split("<LAST_USER_MESSAGE>", 1)[1].split("</LAST_USER_MESSAGE>", 1)[0].strip()
            _, wanted, message = question.partition("suggest: ")
            return json.dumps({"message": message if wanted else ""})
        if "<RECENT_CONVERSATIONS>" in prompt:
            # Vorhergesagte Beispielfragen (starter_questions.py): eine pro
            # Thema der neuesten Gespräche.
            block = prompt.split("<RECENT_CONVERSATIONS>", 1)[1].split("</RECENT_CONVERSATIONS>", 1)[0]
            topics = [
                line.split(". ", 1)[1].split(" (latest question:", 1)[0].strip()
                for line in block.strip().splitlines() if ". " in line
            ][:3]
            return json.dumps({"questions": [
                {"label": "More on " + " ".join(topic.split()[:2]) + "?",
                 "question": f"What should I know next about {topic}?"}
                for topic in topics
            ]})
        if "<MEMORIES>" in prompt:
            # Gruppen fuer Erinnerungen ohne Gruppe (memory_review.SORT_PROMPT):
            # jede unter "focus", damit ein Lauf sichtbar sortiert.
            block = prompt.split("<MEMORIES>", 1)[1].split("</MEMORIES>", 1)[0]
            ids = [line[2:].split(":", 1)[0].strip() for line in block.strip().splitlines() if line.startswith("- ")]
            return json.dumps({"groups": [{"id": item_id, "group": "focus"} for item_id in ids]})
        if '"goal_suggestions"' in prompt:
            return json.dumps({"goal_suggestions": [
                "It is officially announced", "A firm date is published",
            ]})
        if '"counter_quotes"' in prompt:
            return _build_mock_coverage_json(prompt)
        if '"differences"' in prompt:
            return _build_mock_differences_json(prompt)
        # Fremder Structured-Output-Call: neutrales, schema-kompatibles
        # Minimal-JSON statt Differences-Payload.
        return json.dumps({"decision": "maintain", "position": "Mock position.", "reason": "Mock reason."})
    return MOCK_CONSENSUS_TEXT


def mock_engine_text(prompt: str, json_mode: bool) -> str:
    """Ersatz fuer consensus_engine._call_engine_text."""
    text = _mock_engine_output(prompt, json_mode)
    _record_usage(prompt, text)
    return text


