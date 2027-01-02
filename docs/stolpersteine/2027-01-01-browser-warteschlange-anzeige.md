# Die Browserwarteschlange nennt bei mehreren Wartenden den laufenden Test nicht

- Status: neu
- Bereich: Tests
- Bremse: mittel

**Passiert:** Vor einem kurzen Browserlauf war rund 19 Minuten unklar, welcher Lauf den Emulator belegt. Die Zahl der Wartenden war zu sehen, der laufende Test erst unmittelbar vor dem eigenen Start.

**Belege:** 2027-01-01, macOS. „Queued behind: another browser or rules run (6 earlier run(s) waiting too).“ In `dev.ps1` ab Zeile 249, `Enter-EmulatorQueue`, wird die rechnerweite Statusdatei erst gelesen, wenn der eigene Lauf den Mutex erreicht. Die Datei enthielt während der Wartezeit bereits den Testnamen.

**Vorschlag:** Die Meldung kann auch weiter hinten den Namen des laufenden Tests und dessen Startzeit anzeigen.
