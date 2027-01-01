# Der Test zur Ordnerwahl wartet nicht auf die Kopie der Aufgabe

- Status: neu
- Bereich: Tests
- Bremse: mittel

**Passiert:** Beim Prüfen der geänderten Dateien fehlte im Test zur Ordnerwahl die erwartete Kopie einer Aufgabe. Einzeln bestand derselbe Test sofort.

**Belege:** Am 31.12.2026 meldete `tests/connect/coordinate.test.mjs:875` unter paralleler Last `AssertionError [ERR_ASSERTION]: the task has its own copy of the project` mit `actual: undefined`. Vermutlich lag die Abfrage vor dem Anlegen der Kopie.

Am 01.01.2027 meldete die Linux-Prüfung erneut an Zeile 875 denselben Fehler mit `actual: undefined`. Die lokale Prüfung bestand. Der Test liest das erste gespeicherte Chat-Objekt. `connect/runs.mjs` wartet in `parted` asynchron auf die Kopie, `connect/projects.mjs` speichert dafür ein weiteres Objekt. Mit 500 ms Verzögerung vor dem Kopieren reproduziert. Nach dem Ende der Aufgabe hatte der neu gelesene Chat eine Kopie, das zuerst gelesene Objekt weiterhin keine.

**Vorschlag:** Prüfen, ob der Test wie in Zeile 130 auf die fertige Kopie warten muss.
