# Die Prüfung der Limits liest auf dem Handy eine leere Liste

- Status: neu
- Bereich: Tests
- Bremse: mittel

**Passiert:** Auf dem Mac kam im Browserlauf beim Öffnen der Limits in der schmalen Ansicht eine leere Liste zurück.

**Belege:** Am 01.01.2027 in `tests/e2e/test_connect_frontend.py:2201`, `test_limits_say_from_when_they_are[handy-hell]`, „ValueError: not enough values to unpack (expected 3, got 0)“. Die breite Ansicht bestand.

**Vorschlag:** Die Anzeige der Limits und den Zeitpunkt der Abfrage in der schmalen Ansicht prüfen.
