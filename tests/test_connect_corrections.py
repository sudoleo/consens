"""The correction of a plan's answer by its own author has to go as with consens' agent.

`connect/corrections.mjs` holds the rules of agent_review_feedback.py for the
program on the user's computer. `tests/fixtures/connect_corrections.json` holds
what this code makes of the same reviews and replies;
tests/connect/corrections.test.mjs holds the program to it. After a wanted
change of the rules: CONNECT_MARKS_WRITE=1 pytest tests/test_connect_corrections.py,
then bring connect/corrections.mjs along.
"""
import hashlib
import json
import os
import random
import re
from pathlib import Path

from app.services import agent_audit
from app.services import agent_review_feedback as fb
from tests.test_connect_marks import EDGES, TABLE, TEXT, mark

FIXTURE = Path(__file__).parent / "fixtures" / "connect_corrections.json"
LINKS = """Im Jahr 2024 lebten dort 83,6 Millionen Menschen. ([Destatis](https://www.destatis.de/a?utm_source=openai), \
[Eurostat](https://ec.europa.eu/b)) Der Anteil lag bei 12 %. [Quelle](https://example.org/c_(d)) Er stieg seit 2020.

**Kurz gesagt: Der Preis liegt bei 17–20 $/Monat. Er steigt** 2027 auf 25 $/Monat (Stand: Okt. 2025). ~~Alt~~ gilt nicht mehr, \
siehe www.example.org/preise und `my_var`. Die Formel $E = mc^2$ steht hier, und $a_1$ kostet 5 $.

1. Der Preis (netto. Ohne Steuer) beträgt 5 Euro. D. A. Müller nennt 134 Mrd. Euro.
2. Es bleibt bei rund 36 Tagen; danach endet die Frist. [Amt](https://example.org/amt) meldet drei Fälle mehr.

> Dieses Zitat bleibt, wie es ist, mit allen Wörtern."""
ANSWERS = [TEXT, TABLE, EDGES, LINKS]
SOURCE = "https://example.org/beleg"


def found(answer, reviews):
    """The findings as AnswerAudit registers them, and the marks that name them."""
    claims, unplaced, process = agent_audit.place_marks(answer, reviews)
    register = fb.Findings()
    register.placed(claims, process)
    register.annotate(claims, unplaced, process)
    return register, claims, unplaced


def case(index, reviews, reply):
    answer = ANSWERS[index]
    register, claims, unplaced = found(answer, reviews)
    placed_claims, placed_unplaced, _ = agent_audit.place_marks(answer, reviews)
    due, rest, items = register.correctable(answer)
    cells, beside = fb.table_cells(answer, items), fb.surroundings(answer, items)
    message = fb.correction_message(due, items, cells, beside)
    data = json.loads(message[message.index('{"findings"'):message.index("\n\nFor each finding")])["findings"]
    sources = {finding["id"]: {url for note in finding["notes"] for url in map(
        agent_audit.source_url, [note.get("source"), *fb._urls(note["note"])]) if url} for finding in due}
    text = reply([item["id"] for item in data], {item["id"]: item["sentence"] for item in data})
    taken = register.marked(answer) + [(start, end) for start, end, _ in items.values()]
    results, _, _ = fb.read_reply(text, items, sources, cells, beside, also=lambda named: fb.also_places(answer, named, taken))
    corrected = fb.corrected_answer(answer, items, results)
    given = {
        "answer": index, "claims": placed_claims, "unplaced": placed_unplaced, "data": data,
        "findings": sorted((dict(finding, notes=finding["notes"]) for finding in register.snapshot()["findings"]),
                           key=lambda finding: int(finding["id"][1:])),
        "cut": [finding["id"] for finding in rest],
    }
    return given, {
        "reply": text,
        "results": {key: {"state": state, ("sentence" if state == "corrected" else "reason"): said,
                          **({"also": [{"before": old, "after": new} for old, new in also[0]]} if also else {})}
                    for key, (state, said, *also) in results.items()},
        "text": hashlib.sha256(corrected.encode()).hexdigest()[:16],
    }


def grouped():
    """Every review once, with what each reply to it does."""
    reviews = {}
    for given in cases():
        review, outcome = case(*given)
        reviews.setdefault(json.dumps(review, ensure_ascii=False), {**review, "replies": []})["replies"].append(outcome)
    return list(reviews.values())


def said(change):
    """A reply that gives each sentence as ``change`` makes it; a dict is an entry of its own."""
    def reply(ids, sentences):
        entries = []
        for key in ids:
            value = change(sentences[key])
            entries.append({"id": key, **(value if isinstance(value, dict) else {"sentence": value})})
        return json.dumps({"findings": entries}, ensure_ascii=False)
    return reply


def before_end(words):
    return lambda sentence: sentence.rstrip(".!?…") + words + "."


CHANGES = [
    lambda s: s.replace("1889", "1890").replace("330", "331").replace("2024", "2025").replace("5", "6"),
    lambda s: {"stands": "Das  stimmt so,\n laut Quelle."}, lambda s: s, lambda s: {"sentence": s, "stands": "Bleibt."},
    lambda s: {"sentence": ""}, lambda s: s[: len(s) // 3], lambda s: s + " " + "x" * 401, lambda s: s + "\nNeu.",
    before_end(" | neu"), before_end(" **offen"), before_end(" (offen"), before_end(" ~36 und ~~weg~~"), before_end(" [neu"),
    before_end(f" ([Beleg]({SOURCE}))"), before_end(" ([Anderswo](https://evil.example/x))"), before_end(f" <a href='{SOURCE}'>x</a>"),
    lambda s: s + f" [Beleg]({SOURCE}/?utm_source=openai)", lambda s: s + " [x](https://evil.example/)",
    lambda s: s.split(" [")[0].split(" (")[0], before_end(" mit $x^2$ und 5 $"), before_end(" picture:p1"),
    lambda s: s + " Noch ein Satz dazu. Und noch ein weiterer.", lambda s: s + " Noch ein ganzer Satz dazu.",
    lambda s: s.rstrip(".!?…"), lambda s: "Der Umsatz lag bei 6,7 Mrd. $ in 2024 und Er ist täglich offen.",
    lambda s: "8.000 € ohne Förderung", lambda s: s + " www.example.org/preise", lambda s: s.replace("https://", "HTTP://").replace("*", ""),
]
QUOTES = {
    0: ["31. März 1889", "330 m hoch", "6,7 Mrd. $", "schrieb J. R. Müller", "Laut der offiziellen Seite ist er", "Mit Antenne", "npm run build",
        "Der 3. Platz", "Ein Zitat steht hier"],
    1: ["12.000 € nach Förderung", "Keine: der Anbieter", "Läuft auch bei -15 °C", "2023 | 14 Euro je Ticket", "zwei Sätzen", "Kontrolle"],
    2: ["Straße kostet", "İstanbul", "OpenAI", "heat pumps", "in old houses"],
    3: ["83,6 Millionen", "12 %", "stieg seit 2020", "17–20 $/Monat", "steigt** 2027", "Stand: Okt.", "siehe www", "Die Formel", "netto", "134 Mrd.",
        "36 Tagen", "danach endet", "drei Fälle", "Dieses Zitat"],
}


# (answer, the marked words, the change of their sentence, the other places the reply names)
ALSO = [
    (0, "Laut der offiziellen Seite ist er", ("täglich", "werktags"), [{"was": "kostet ein Ticket 14 Euro", "now": "kostet ein Ticket 16 Euro"}]),
    (0, "31. März 1889", ("1889", "1890"), [{"was": "die Fläche beträgt 125 m²", "now": "die Fläche beträgt 130 m²"},
                                          {"was": "Der 3. Platz ging an Lyon.", "now": "Der 2. Platz ging an Lyon."},
                                          {"was": "Ein Zitat steht hier", "now": "Kein Zitat steht hier"}]),
    # Twice in the answer, not in it, its own place, a line break, a new link, nothing new, no text.
    (0, "31. März 1889", ("1889", "1890"), [
        {"was": "Er ist täglich offen.", "now": "Er ist werktags offen."}, {"was": "Der Turm ist rot.", "now": "Der Turm ist blau."},
        {"was": "31. März", "now": "1. April"}, {"was": "Kurz.", "now": "Kurz.\n\nLang."},
        {"was": "die Fläche beträgt 125 m²", "now": f"die Fläche beträgt [130 m²]({SOURCE})"}, {"was": "Kurz.", "now": " Kurz. "},
        {"was": 3, "now": "x"}, "kein Eintrag"]),
    (0, "31. März 1889", ("1889", "1890"), {"was": "Kurz.", "now": "Kurz gesagt."}),
    (1, "12.000 € nach Förderung", ("12.000", "11.000"), [{"was": "8.000 € ohne Förderung", "now": "9.000 € ohne Förderung"},
                                                        {"was": "14 Euro je Ticket", "now": "15 Euro je Ticket"},
                                                        {"was": "16 Euro je Ticket", "now": "17 Euro je Ticket"}]),
    (1, "12.000 € nach Förderung", ("12.000", "11.000"), [{"was": "Kosten", "now": "Preis | Preis"}, {"was": "Kriterium", "now": "Punkt"}]),
    (3, "17–20 $/Monat", ("17–20", "18–21"), [{"was": "$a_1$ kostet 5 $", "now": "$a_1$ kostet 6 $"}, {"was": "83,6 Millionen", "now": "84 Millionen"}]),
]


def cases():
    for index, quotes in QUOTES.items():
        for number, quote in enumerate(quotes):
            for change in CHANGES if number < 4 or index == 3 else CHANGES[:3]:
                yield index, [("Anthropic", [mark(quote, "wrong", source=SOURCE)], False)], said(change)
        many = [mark(quote, ("wrong", "doubtful", "incomplete")[n % 3], **({"source": SOURCE} if n % 3 == 0 else {}))
                for n, quote in enumerate(quotes)]
        two = [("Anthropic", many[::2], False), ("OpenAI", many[1:] + [mark("gibt es nicht im Text")], False)]
        for change in (CHANGES[0], CHANGES[1], CHANGES[16], before_end(" und mehr")):
            yield index, two, said(change)
    one = [("OpenAI", [mark("330 m hoch", note=f"Laut {SOURCE} anders.")], False)]
    yield 0, one, said(before_end(f" ([Beleg]({SOURCE}))"))
    for text in ("", "Alles gut.", "{}", '{"findings": []}', '{"findings": [{"id": "s9", "sentence": "x"}]}', '{"id": "s1", "stands": "Ja."}',
                 '[{"id": "s1", "stands": "Ja."}, {"id": "s1", "sentence": "Nein."}]', '{"findings": [{"id": ["s1"]}, 3, null]}',
                 'Here:\n```json\n{"findings": [{"id": "s1", "stands": "Er sagt "ja".",},]}\n```'):
        yield 0, one, lambda ids, sentences, text=text: text
    for index, quote, change, also in ALSO:
        yield index, [("Anthropic", [mark(quote, "wrong", source=SOURCE)], False)], said(
            lambda s, change=change, also=also: {"sentence": s.replace(*change), "also": also})
    dice = random.Random(3)
    for n in range(160):
        index = n % 4
        start = dice.randrange(len(ANSWERS[index]) - 60)
        marks = [mark(ANSWERS[index][at:at + dice.randrange(8, 80)]) for at in (start, dice.randrange(len(ANSWERS[index]) - 60))]
        yield index, [("Anthropic", marks[:1], False), ("OpenAI", marks[1:], False)], said(CHANGES[n % len(CHANGES)] if n % 3 else CHANGES[0])


def test_the_fixture_still_shows_how_the_server_corrects_an_answer():
    head, tail = fb.CORRECTION_REQUEST.format(findings="\0").split("\0")
    current = {"request": [head, tail], "open": fb.CONTEXT_OPEN, "more": fb.CONTEXT_MORE, "answers": ANSWERS,
               "reviews": grouped()}
    if os.environ.get("CONNECT_MARKS_WRITE"):
        FIXTURE.write_text(json.dumps(current, ensure_ascii=False).replace('{"answer": ', '\n{"answer": ') + "\n", encoding="utf-8")
    assert json.loads(FIXTURE.read_text(encoding="utf-8")) == json.loads(json.dumps(current))


def test_the_ai_hears_of_findings_while_it_works_in_the_same_words():
    root = Path(__file__).parents[1] / "connect"
    corrections = (root / "corrections.mjs").read_text(encoding="utf-8")
    header = re.search(r'^const HEADER = (".*");$', corrections, re.M)
    opening = re.search(r"^export const FINDINGS_OPEN = `(.*)`;$", corrections, re.M)
    assert opening.group(1).replace("${HEADER}", json.loads(header.group(1))) == fb.FINDINGS_OPEN
    along = (root / "along.mjs").read_text(encoding="utf-8")
    passed = re.search(r"^export const FINDINGS_PASSED = (\[.*\]);$", along, re.M)
    assert json.loads(passed.group(1)) == list(fb.FINDINGS_PASSED.values())
    assert re.search(r"^export const LIVE_FINDINGS = (\d+);$", along, re.M).group(1) == str(fb.LIVE_FINDINGS)
