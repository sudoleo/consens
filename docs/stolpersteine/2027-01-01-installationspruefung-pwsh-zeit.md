# Die Prüfung der Installationszeile lief beim Start von PowerShell in die Zeitgrenze

- Status: neu
- Bereich: Tests
- Bremse: mittel

**Passiert:** In einem Lauf von `check changed` auf macOS blieb der Test für die Meldung bei fehlenden Werkzeugen ohne Ergebnis. Es liefen mehrere Prüfungen gleichzeitig.

**Belege:** 2027-01-01, `tests/test_connect_line.py:1857`, `subprocess.TimeoutExpired` nach 15 Sekunden beim Start von `pwsh -NoProfile -NonInteractive`. Hohe Last als Ursache ist vermutet.

**Vorschlag:** Die Startzeit des Programms bei gleichzeitigen Testläufen getrennt von der eigentlichen Prüfung erfassen.
