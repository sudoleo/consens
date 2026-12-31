# Der Test zur Ordnerwahl wartet nicht auf die Kopie der Aufgabe

- Status: neu
- Bereich: Tests
- Bremse: mittel

**Passiert:** Beim Prüfen der geänderten Dateien fehlte im Test zur Ordnerwahl die erwartete Kopie einer Aufgabe. Einzeln bestand derselbe Test sofort.

**Belege:** Am 31.12.2026 meldete `tests/connect/coordinate.test.mjs:875` unter paralleler Last `AssertionError [ERR_ASSERTION]: the task has its own copy of the project` mit `actual: undefined`. Vermutlich lag die Abfrage vor dem Anlegen der Kopie.

**Vorschlag:** Prüfen, ob der Test wie in Zeile 130 auf die fertige Kopie warten muss.
