"""The review the program on the user's computer has to read like consens' own.

`connect/marks.mjs` finds a reviewer's quotes in an answer without handing the
chat to consens. `tests/fixtures/connect_marks.json` holds what this code makes
of the same replies; tests/connect/marks.test.mjs holds the program to it.
After a wanted change of agent_audit.parse_review, place_marks or the sentence
index: CONNECT_MARKS_WRITE=1 pytest tests/test_connect_marks.py, then bring
connect/marks.mjs along.
"""
import json
import os
import random
from pathlib import Path

from app.services import agent_audit, connect_review

FIXTURE = Path(__file__).parent / "fixtures" / "connect_marks.json"
MODEL = "Anthropic"

TEXT = """# Der Eiffelturm im Überblick

Der **Eiffelturm** wurde am 31. März 1889 eröffnet.[S1] Er ist ca. 330 m hoch, z. B. höher als das Chrysler Building. \
Der Umsatz lag bei 6,7 Mrd. $ in 2024. „Er war nie beliebt“, schrieb J. R. Müller. Kurz.
Laut der [offiziellen Seite](https://www.toureiffel.paris/de) kostet ein Ticket 14 Euro. Laut der offiziellen Seite ist er täglich offen…

- **Höhe.** Mit Antenne misst er 330 Meter, die Fläche beträgt 125 m² und CO₂ spielt keine Rolle.
- [x] `npm run build` erzeugt die Seite neu.
  1. Der 3. Platz ging an Lyon. der Rest folgt klein geschrieben.
> Ein Zitat steht hier — mit ‚einfachen‘ Zeichen und Cafe\u0301 am Rand.

![Turm](picture:p1)

```python
print("Dieser Satz steht nur im Code.")
```

$$
E = mc^2 ist eine Formel im Block
$$

---

Er ist täglich offen. Er ist täglich offen. **Er ist täglich offen.**"""
TABLE = """Zwei Ansätze im Vergleich:

| Kriterium | Wärmepumpe | Gasheizung |
|:---|:---:|---:|
| **Kosten** | 12.000 € nach Förderung | 8.000 € ohne Förderung |
| Kontrolle | Keine | Keine: der Anbieter liest den Zähler ab |
| a \\| b | Läuft auch bei -15 °C zuverlässig 😀 | Läuft immer |

Ohne Rahmen geht es auch:

Jahr | Preis
--- | ---
2023 | 14 Euro je Ticket
2024 | 16 Euro je Ticket

Nach der Tabelle steht noch ein Satz mit 😀 und **zwei Sätzen. Fett über beide** hinweg."""
EDGES = """~~~
kein Satz im anderen Zaun
~~~
\\[ x^2 + y^2 = z^2 \\]
Die Straße kostet 5 €. İstanbul und ΣΊΣΥΦΟΣ stehen hier. Ein Link auf [OpenAI](https://openai.com/index/gpt-6) nennt den Namen zweimal!
Is this true?  **Yes**, heat\u200b pumps work. "They do (mostly)." No. e.g. in old houses."""
ANSWERS = [TEXT, TABLE, EDGES, "", "Zu kurz.",
           "Do heat pumps work in old buildings? Many ask this:\n\nHeat pumps work in old buildings if they are insulated.",
           "Anfang Anfang Mitte Ende.", "Anfang hier.\n\nAnfang Mitte Ende."]


def reply(*marks):
    return json.dumps({"marks": list(marks)}, ensure_ascii=False)


def mark(quote, kind="doubtful", note="Das stimmt so nicht.", **more):
    return {"quote": quote, "kind": kind, "note": note, **more}


QUOTES = [
    (0, ["Der Eiffelturm wurde am 31. März 1889 eröffnet.", "330 m hoch", "z. B. höher als das Chrysler", "6,7 Mrd. $",
         "\"Er war nie beliebt\", schrieb J. R. Müller", "offiziellen Seite", "Laut der offiziellen Seite kostet ein Ticket",
         "Er ist täglich offen", "125 m2 und CO2", "npm run build", "Dieser Satz steht nur im Code.", "E = mc^2",
         "Der Eiffelturm im Überblick", "mit 'einfachen' Zeichen und Café", "Der 3. Platz", "der Rest folgt klein",
         "Der Eiffelturm wurde ... täglich offen", "Höhe. Mit Antenne ... keine Rolle", "Kurz", "Er", "",
         "wurde am 31. März 1889 eröffnet. Er ist ca. 330 m hoch, z. B. höher als das Chrysler Building. Der Umsatz lag"]),
    (1, ["12.000 € nach Förderung", "| **Kosten** | 12.000 € nach Förderung |", "| Kontrolle | der Anbieter liest den Zähler ab |",
         "| Kontrolle | Keine |", "Keine", "| Kosten | 8.000 € ohne Förderung |", "2023 | 14 Euro je Ticket",
         "Läuft auch bei -15 °C", "| Kriterium | Wärmepumpe |", "| Kosten | 12.000 € nach Förderung | 8.000 € ohne Förderung |",
         "zwei Sätzen. Fett über beide hinweg", "noch ein Satz mit 😀 und", "a | b", "| gibt es | nicht |"]),
    (2, ["strasse kostet 5 €", "İstanbul", "σίσυφος stehen", "OpenAI", "yes, heat pumps work", "They do (mostly)", "x^2 + y^2",
         "in old houses", "Is this true? Yes"]),
    (3, ["nichts da"]), (4, ["Zu kurz"]),
    (5, ["heat pumps work in old buildings ... if they are insulated."]),
    (6, ["Anfang … Mitte … Ende"]), (7, ["Anfang … Mitte … Ende"]),
]

REPLIES = [
    'Source: [2026 Report](https://example.org/year)\n' + reply(mark("330 m hoch")),
    '{"marks":[],"summary":"OK"}\nSources:\n- [2026 Report](https://example.org/year)',
    '{"marks":[]}\n- [2026 Report](https://example.org/year)\n{"marks":[',
    '{"marks":[]} [', '{"marks":[]} {',
    'Review: []', 'Review: [null,{"marks":[]}]', 'Review: [] {"marks":[]}',
    reply(mark("abc def ghi", note="n")) + " See [1].",
    reply(mark("abc def ghi", note="n")) + " See {x}.",
    '{"marks":[]} See [1].',
    "As in [1]: " + reply(mark("abc def ghi", note="n")),
    '{"marks":[]} ' + reply(mark("abc def ghi", note="n")),
    '{"marks":[]} {"summary":"x","marks":[{"quo',
    '{"marks":[]} [{"quote":"abc',
    '{"marks":[]} ["The figure is wrong"]',
    "", "No objections.", "{}", '{"marks": []}', "[]", '{"marks": [{"quote": "Er', '{"marks": "none"}',
    "```json\n" + reply(mark("330 m hoch")) + "\n```",
    "Here is my review:\n" + reply(mark("330 m hoch")) + "\nThat is all.",
    '{"marks": [{"quote": "330 m hoch", "kind": "doubtful", "note": "Heute "nur" 330 m,\nseit 2022.",},]}',
    reply(mark("330 m hoch")) + "\n" + reply(),
    json.dumps([mark("330 m hoch")]),
    reply(mark("330 m hoch", "wrong"), mark("330 m hoch", "Error", source="https://example.org/a"),
          mark("330 m hoch", " 'missing' "), mark("330 m hoch", "praise"), mark("330 m hoch", note=" "), mark("330 m hoch"),
          mark("330 m hoch"), {"kind": "wrong", "note": "Ohne Zitat."}, "text", None, mark(7), mark("330 m hoch", 5)),
    reply(*(mark("330 m hoch", note=f"Nr. {n}") for n in range(30))),
    reply(mark("330 m hoch " + "x" * 500, note="😀" * 700)),
    reply(*(mark("330 m hoch", "wrong", note=f"Quelle {n}", source=source) for n, source in enumerate([
        "https://en.wikipedia.org/wiki/Mercury_(planet)", "(https://en.wikipedia.org/wiki/Mercury_(planet))",
        "[Wikipedia](https://en.wikipedia.org/wiki/Mercury_(planet))", "<https://example.org/a>", "https://example.org/a)",
        "see https://example.org/a", "ftp://example.org/a", "https://user:pw@example.org/", ["", "https://example.org/b"],
        "javascript:alert(1)", "https://", "“HTTPS://Example.org/a”", "https://example.org/" + "a" * 1000, 3]))),
]


def cases():
    found = [(index, reply(mark(quote))) for index, quotes in QUOTES for quote in quotes]
    found += [(0, text) for text in REPLIES]
    # Several marks on one sentence, the most severe one gives it its colour.
    found.append((0, reply(mark("330 m hoch", "incomplete"), mark("Chrysler Building", "wrong", source="https://example.org/a"),
                           mark("31. März"), mark("Er ist täglich offen"))))
    # Pieces cut anywhere, as a model that miscounts would quote.
    dice = random.Random(7)
    for index in (0, 1, 2) * 40:
        start = dice.randrange(len(ANSWERS[index]))
        found.append((index, reply(mark(ANSWERS[index][start:start + dice.randrange(4, 90)]))))
    return found


def read(answer, text):
    try:
        marks = agent_audit.parse_review(text)
    except agent_audit.ReviewUnreadable:
        return {"marks": None}
    claims, unplaced, _ = agent_audit.place_marks(answer, [(MODEL, marks, False)])
    return {"marks": marks, "claims": claims, "unplaced": unplaced}


SUMMARIES = [
    '{"marks":[],"summary":"See [2026 Report](https://example.org/year)."}\nSources:\n- [2026 Report](https://example.org/year)',
    json.dumps({"marks": [], "summary": " Die Angaben zur\n Höhe stimmen. "}, ensure_ascii=False),
    json.dumps({"summary": "Eins 😀. " * 2600, "marks": []}, ensure_ascii=False),
    json.dumps({"marks": [], "summary": "Zwei Dinge:  \r\n\r\n\r\n\r\n- `a.js`: fehlt\n  - auch hier\n- der Rest stimmt\n"}, ensure_ascii=False),
    '```json\n{"marks": [], "summary": "Das Jahr stimmt.",}\n```', '{"marks": [], "summary": "Er sagt "nur" 330 m."}',
    '{"marks": []}', '{"marks": [], "summary": ["Nein"]}', '{"marks": [], "summary": null}', '[]', '', 'Alles gut.', '{"summary": "Ohne Marken."}',
]


def test_the_fixture_still_shows_how_the_server_reads_a_review():
    current = {
        # Both ways of the check ask in the same words, all but the date, and
        # a mark means there what it means to the agent's reviewers.
        "instructions": [connect_review.INSTRUCTIONS_HEAD, *connect_review.INSTRUCTIONS_BODY, connect_review.INSTRUCTIONS_REPLY],
        "halting": agent_audit.REVIEW_PROMPT_BODY[
            agent_audit.REVIEW_PROMPT_BODY.index("While the agent works, you may also stop it"):
            agent_audit.REVIEW_PROMPT_BODY.index("Never in the final round.") + len("Never in the final round.")],
        "own_words": agent_audit.REVIEW_PROMPT_INSTRUCTIONS,
        "model": MODEL, "answers": ANSWERS,
        "summaries": [{"reply": text, "summary": connect_review.read_summary(text)} for text in SUMMARIES],
        "cases": [{"answer": index, "reply": text, **read(ANSWERS[index], text)} for index, text in cases()],
    }
    if os.environ.get("CONNECT_MARKS_WRITE"):
        FIXTURE.write_text(json.dumps(current, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    assert json.loads(FIXTURE.read_text(encoding="utf-8")) == current
