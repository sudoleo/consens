# Der Test zur Projektansicht nach dem Aufwachen scheitert gelegentlich

- Status: neu
- Bereich: Tests
- Bremse: mittel

**Passiert:** Die Prüfung der geänderten Dateien stoppte vor den Backend- und Connect-Tests. Der Test der unveränderten Projektansicht war im ersten Lauf grün, im zweiten blieb die Ansicht gesperrt.

**Belege:** Am 31.12.2026 meldete `tests/js/connect-projects.test.mjs:442` bei `keeps a complete page through a transient error checking the project on wake` den Fehler `AssertionError: expected true to be false`. Nach dem Verbindungswechsel wartet der Test mit `settle(15)`. Vermutlich ist das bei paralleler Last zu kurz.

Am 01.01.2027 trat „AssertionError: expected true to be false“ im selben Test erneut auf. Alle 37 Prüfungen der Datei bestanden anschließend einzeln.

Am 01.01.2027 schlug bei 92 ausgewählten Dateien nur derselbe Test in Zeile 442 fehl. Im vorigen Lauf mit 90 Dateien bestand er. Test und Projektansicht waren unverändert.

**Vorschlag:** Die Rückkehr der Verbindung und das Ende der erneuten Abfrage im Test gezielt abwarten.
