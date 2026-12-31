# Die Übersetzungsprüfung bricht an einem Apostroph im regulären Ausdruck ab

- Status: neu
- Bereich: Tests
- Bremse: niedrig

**Passiert:** Ein von Node akzeptierter regulärer Ausdruck mit Apostroph in einer Template-Interpolation ließ die Übersetzungsprüfung für das ganze Projekt abbrechen. Die Meldung nannte keine Quelldatei. Auslagern des Ausdrucks vor das Template half.

**Belege:** 31.12.2026, `scripts/i18n.py missing`, `scripts/i18n.py:278`, `ValueError: unterminated template literal`. Beispiel für den Ausdruck im Template ist `value.replace(/[']/g, "$&$&")`.
