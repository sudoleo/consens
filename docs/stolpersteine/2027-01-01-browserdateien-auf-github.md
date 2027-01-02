# Auf GitHub fehlen gezielte Browserläufe

- Status: neu
- Bereich: Tests
- Bremse: mittel

**Passiert:** Der lokale Browserplatz war belegt. Im regulären GitHub-Workflow ließ sich für die betroffenen Dateien nur die gesamte Browser- und Rules-Suite auswählen. Für die Dateiauswahl brauchte es einen eigenen Prüfzweig mit einem separaten Workflow.

**Belege:** Am 01.01.2027 warteten zwei Läufe seit mehr als 15 Minuten. In `.github/workflows/tests.yml` ab Zeile 18 bietet `workflow_dispatch` nur die Auswahl der Suite.

**Vorschlag:** Für Browserläufe optional dieselbe Dateiauswahl wie bei `dev.ps1 check browser -TestPath` anbieten.
