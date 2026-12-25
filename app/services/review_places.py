"""The places a review's open notes stand on: the server's count.

One place is one note for the reader, however many reviewers made it. The
page counts by the same rule (``placesOf`` in static/js/agent-review.js), so
does the consens programme (connect/counted.mjs), and
tests/fixtures/review_places.json holds the cases all must agree on: a shared
page or a mail never names another number than the chat.
"""

import re


def _flat(text):
    """A quote as a key: without its Markdown, whatever its case and blanks."""
    return " ".join(re.sub(r"[*_~`|\\#>]", " ", str(text or "")).split()).casefold()


def _rows(value):
    return [row for row in value if isinstance(row, dict)] if isinstance(value, list) else []


def corrected_ids(audit):
    """The findings whose sentence the agent corrected: their notes are no
    longer about the answer."""
    feedback = audit.get("feedback") if isinstance(audit.get("feedback"), dict) else {}
    return {row.get("id") for row in _rows(feedback.get("findings")) if row.get("state") == "corrected"}


def places_of(audit):
    """``[{"work", "claims", "items"}]``: the answer's places in its order,
    then the notes whose words it does not hold, then those on the work.

    Whoever marks a sentence somebody else marked joins that place, and a mark
    over several sentences (the same ``mark`` number, or their shared
    ``finding``) joins them. On the work a place is the line of a file, else
    the log entry.
    """
    audit = audit if isinstance(audit, dict) else {}
    settled = corrected_ids(audit)
    places = []

    def put(items, own, work, claim=None):
        items = [item for item in items if not item.get("finding") or item["finding"] not in settled]
        if not items:
            return
        keys = {own} if own else set()
        for item in items:
            if item.get("mark") is not None:
                keys.add(("mark", item["mark"]))
            if item.get("finding") and not own:
                keys.add(("finding", item["finding"]))
        met = [place for place in places if place["work"] == work and place["keys"] & keys]
        place = met[0] if met else {"work": work, "keys": set(), "claims": [], "items": {}}
        if not met:
            places.append(place)
        for other in met[1:]:
            place["keys"] |= other["keys"]
            place["claims"] += other["claims"]
            place["items"] |= other["items"]
            places.remove(other)
        place["keys"] |= keys
        if claim is not None:
            place["claims"].append(claim)
        for item in items:
            key = item["mark"] if item.get("mark") is not None else (item.get("model"), item.get("kind"), item.get("note"))
            place["items"].setdefault(key, item)

    claims = _rows(audit.get("claims"))
    for index, claim in enumerate(claims):
        put(_rows(claim.get("dissent")), None, False, index)
    for item in _rows(audit.get("unplaced")):
        put([item], ("quote", _flat(item["quote"])) if item.get("quote") else None, False)
    for item in _rows(audit.get("process")):
        put([item], ("file", item["file"], item.get("line")) if item.get("file")
            else ("entry", item["entry"]) if item.get("entry") else None, True)
    return [{"work": place["work"], "claims": [claims[index] for index in sorted(place["claims"])],
             "items": list(place["items"].values())} for place in places]
