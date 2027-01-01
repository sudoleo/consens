# Die Testauswahl braucht auch für reine Desktop-Änderungen die Python-Testumgebung

- Status: neu
- Bereich: Tests
- Bremse: niedrig

**Passiert:** Im frischen Klon ohne lokale Installationen endet die Prüfung vor der Auswahl. Welche Tests auf einem anderen Rechner laufen sollen, erfährt man so nicht.

**Belege:** Am 01.01.2027 meldete `pwsh ./dev.ps1 check changed` in `dev.ps1:457` schon vor `scripts/check_changed.py` den Fehler `Missing venv/bin/python. Create it with python -m venv venv; see docs/testing.md.`

**Vorschlag:** Die Auswahl mit vorhandenem Python zuerst ausgeben. Die Testumgebung erst für die Tests verlangen, die sie brauchen.

Auch am 01.01.2027 mit einer ausdrücklich angegebenen Vergleichsbasis im frischen Klon. Die Auswahl lässt sich im vorbereiteten CI-Lauf ausführen.
