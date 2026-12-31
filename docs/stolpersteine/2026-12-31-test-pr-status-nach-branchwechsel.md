# Der Browser zeigt nach dem Branchwechsel noch den Fehler der PR-Abfrage

- Status: neu
- Bereich: Tests
- Bremse: mittel

**Passiert:** Im Browserlauf zu den geänderten Dateien wurde nach einem nachgebauten GitHub-Ausfall und einem Branchwechsel der neue Commit angezeigt. Beim Pull Request blieb die Fehlermeldung stehen.

**Belege:** 31.12.2026, `tests/e2e/test_connect_git_real.py:520` erwartete „Geschlossen“ und sah nach fünf Sekunden noch „Der Pull Request konnte nicht aktualisiert werden.“ Mehrere Antworten des Relays für die PR-Abfrage hatten HTTP-Status 200. Im gezielten Vergleich bestand der Fall sowohl auf main als auch auf dem Integrationsstand.

**Vorschlag:** Die Rückgaben des nachgebauten GitHub und die Reihenfolge der Abfragen beim Wechsel aufzeichnen.
