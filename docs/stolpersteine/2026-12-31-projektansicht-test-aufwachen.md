# Der Test zur Projektansicht nach dem Aufwachen scheitert gelegentlich

- Status: neu
- Bereich: Tests
- Bremse: mittel

**Passiert:** Die Prüfung der geänderten Dateien stoppte vor den Backend- und Connect-Tests. Der Test der unveränderten Projektansicht war im ersten Lauf grün, im zweiten blieb die Ansicht gesperrt.

**Belege:** Am 31.12.2026 meldete `tests/js/connect-projects.test.mjs:442` bei `keeps a complete page through a transient error checking the project on wake` den Fehler `AssertionError: expected true to be false`. Nach dem Verbindungswechsel wartet der Test mit `settle(15)`. Vermutlich ist das bei paralleler Last zu kurz.

**Vorschlag:** Die Rückkehr der Verbindung und das Ende der erneuten Abfrage im Test gezielt abwarten.
