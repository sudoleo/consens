"""Where a corrected sentence meets the text beside it
(agent_review_feedback.widened_place, surroundings, read_reply): a place is
whole sentences with their own citations, the agent sees what stands next to
it, and a reply that says it again is refused. All examples are invented."""
import json

import pytest

from app.services import agent_review_feedback as fb

SOURCE = "https://example.org/bericht"


def place(answer, words):
    spans = fb.sentence_spans(answer)
    numbers = [i for i, (start, end) in enumerate(spans, 1) if words in answer[start:end]]
    assert numbers, words
    return fb.correction_items(answer, [{"id": "s1", "sentences": numbers}])


def before(answer, words):
    return place(answer, words)["s1"][2]


def reply(answer, words, sentence, sources=None):
    items = place(answer, words)
    results, rejected, fault = fb.read_reply(
        json.dumps({"findings": [{"id": "s1", "sentence": sentence}]}), items, sources,
        fb.table_cells(answer, items), fb.surroundings(answer, items))
    assert fault is None
    return (fb.corrected_answer(answer, items, results) if results else None), rejected.get("s1")


# --- A place is whole sentences ---------------------------------------------------

@pytest.mark.parametrize("line, words, whole", [
    ("Der Fahrplan gilt seit gestern (11.12.) — die Linie fährt seitdem öfter.", "die Linie fährt",
     "Der Fahrplan gilt seit gestern (11.12.) — die Linie fährt seitdem öfter."),
    ("Die Termine im Advent (7.12. Chor, 8.12. Orgel) waren alle ausverkauft.", "ausverkauft",
     "Die Termine im Advent (7.12. Chor, 8.12. Orgel) waren alle ausverkauft."),
], ids=["dash", "bracket"])
def test_a_piece_of_a_sentence_goes_with_the_rest_of_it(line, words, whole):
    answer = f"Eine Einleitung mit genug Wörtern.\n\n{line} Danach folgt noch ein Satz.\n\nSchluss mit genug Wörtern."
    assert before(answer, words) == whole


def test_a_whole_sentence_stays_alone_in_its_place():
    answer = "Der Turm ist 330 Meter hoch. Er steht in Paris. Er wurde 1889 eröffnet."
    assert before(answer, "steht in Paris") == "Er steht in Paris."


@pytest.mark.parametrize("left, right, goes_on", [
    ("Gestern (11.12.)", "— seitdem öfter.", True), ("Laut D.A.", "Muster steigt er.", True),
    ("Stand Okt.", "2025 waren es zwei.", True), ("Er sagt es.", "und geht.", True),
    ("Es kostet 134 Mrd.", "Euro im Jahr.", True), ("Der Turm ist hoch.", "Er steht in Paris.", False), ("Der Turm ist hoch.", "**Neu** ist er nicht.", False),
    ("Es waren 14.", "Danach kam keiner.", False), ("", "und so weiter.", False),
])
def test_a_cut_inside_a_sentence_shows_at_its_signs(left, right, goes_on):
    assert fb._goes_on(left, right) is goes_on


# --- Citations belong to the sentence they follow ---------------------------------

def test_a_citation_after_the_sentence_is_part_of_its_place():
    answer = f"Der Turm ist 300 Meter hoch. ([Bericht]({SOURCE})) Er steht in Paris."
    assert before(answer, "300 Meter") == f"Der Turm ist 300 Meter hoch. ([Bericht]({SOURCE}))"
    assert before(answer, "steht in Paris") == "Er steht in Paris."


def test_a_link_that_begins_a_sentence_stays_with_it():
    answer = f"Der Turm ist hoch. [Der Bericht]({SOURCE}) nennt 300 Meter."
    assert before(answer, "300 Meter") == f"[Der Bericht]({SOURCE}) nennt 300 Meter."
    assert before(answer, "ist hoch") == "Der Turm ist hoch."


@pytest.mark.parametrize("sentence", ["Der Turm ist 330 Meter hoch.",
                                      f"Der Turm ist 330 Meter hoch. ([Bericht]({SOURCE}))"], ids=["left-out", "kept"])
def test_the_citation_stands_once_after_a_correction(sentence):
    answer = f"Der Turm ist 300 Meter hoch. ([Bericht]({SOURCE})) Er steht in Paris."
    text, rule = reply(answer, "300 Meter", sentence)
    assert rule is None and text == f"Der Turm ist 330 Meter hoch. ([Bericht]({SOURCE})) Er steht in Paris."


def test_a_reviewers_source_takes_the_citations_place():
    other = "https://example.org/amtlich"
    answer = f"Der Turm ist 300 Meter hoch. [Bericht]({SOURCE})"
    text, rule = reply(answer, "300 Meter", f"Der Turm ist 330 Meter hoch. [Amt]({other})", {"s1": {other}})
    assert rule is None and text == f"Der Turm ist 330 Meter hoch. [Amt]({other})"


# --- What stands beside the place ---------------------------------------------------

LINE = "Der Turm ist sehr hoch. Er ist 300 Meter hoch. Im Jahr 1889 wurde er für die Besucher eröffnet."
TABLE = ("Die Preise folgen hier.\n\n| Preis | Getränk | Ort |\n|---|---|---|\n"
         "| 6 € | Kinderpunsch | Hütte am Markt |\n| 7 € | Glühwein | Hütte am Tor |\n\nSchluss mit genug Wörtern.")


def test_the_agent_sees_what_stands_beside_its_sentence():
    items = place(LINE, "300 Meter")
    finding = {"id": "s1", "kind": "wrong", "voices": {"A"}, "notes": []}
    message = fb.correction_message([finding], items, (), fb.surroundings(LINE, items))
    assert '"before": "Der Turm ist sehr hoch."' in message
    assert '"after": "Im Jahr 1889 wurde er für die Besucher eröffnet."' in message


def test_the_agent_sees_the_column_and_row_of_a_cell():
    items = place(TABLE, "Hütte am Markt")
    assert fb.surroundings(TABLE, items)["s1"] == {"column": "Ort", "row": ["6 €", "Kinderpunsch"]}


def test_long_neighbours_are_clipped_at_a_word():
    beside = fb._beside_for_agent({"before": "Wort " * 200, "after": "Wort " * 200})
    assert beside["before"].startswith("…Wort") and beside["after"].endswith("Wort…")
    assert max(map(len, beside.values())) <= fb.BESIDE_CHARS + 1


@pytest.mark.parametrize("answer, words, sentence", [
    (LINE, "300 Meter", "Er ist 330 Meter hoch, im Jahr 1889 wurde er für die Besucher eröffnet."),
    (TABLE, "Hütte am Markt", "Kinderpunsch (6 bis 8 €)"),
], ids=["next-sentence", "next-cell"])
def test_a_reply_that_says_its_neighbour_again_is_refused(answer, words, sentence):
    assert reply(answer, words, sentence) == (None, "repeats")


def test_a_shared_name_is_no_repetition():
    text, rule = reply(LINE, "300 Meter", "Der Turm ist 330 Meter hoch.")
    assert rule is None and "Der Turm ist 330 Meter hoch. Im Jahr 1889" in text


def test_a_reply_that_opens_a_bracket_is_refused():
    assert reply(LINE, "300 Meter", "Er ist (mit Antenne 330 Meter hoch.") == (None, "brackets")
