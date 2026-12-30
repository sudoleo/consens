# Lokale Projektkopien vergrößern die Testauswahl für eine kleine Änderung

- Status: neu
- Bereich: Tests
- Bremse: mittel

**Passiert:** Für sieben geänderte Dateien wählte `check changed` alle Backend- und Frontend-Tests aus. Zwei nicht versionierte Ordner enthielten jeweils mehrere Tausend Dateien.

**Belege:** Am 30.12.2026 meldete die Auswahl „7464 changed file(s) against origin/main“ und „browser, not started here: 157 of 215 test files“. `scripts/check_changed.py`, Zeilen 659–660, zählt auch die Ausgabe von `git ls-files --others --exclude-standard` mit.

Beim Chatwechsel auf dem iPhone am 30.12.2026 meldete die Auswahl „7472 changed file(s) against origin/main“. Auf die Änderung entfielen 15 Dateien, auf die beiden lokalen Projektkopien zusammen 7.386.

**Vorschlag:** Bei sehr vielen neuen Dateien die größten Verzeichnisse in der Ausgabe nennen, damit sich die Ursache vor dem Lauf erkennen lässt.
