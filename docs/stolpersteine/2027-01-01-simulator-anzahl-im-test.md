# Die Prüfung mit dem nachgebildeten Simulator zählt je nach Lauf unterschiedlich viele Eingaben

- Status: neu
- Bereich: Tests
- Bremse: mittel

**Passiert:** Ein Windows-Lauf meldete beim Vergleich zweier Zählerstände eine Abweichung. Der Test verwendet einen nachgebildeten Simulator.

**Belege:** Am 01.01.2027 auf GitHub in `tests/connect/simulator.test.mjs:293` lautete die Meldung `2 !== 0`. Derselbe Test mit denselben Connect-Dateien bestand im vorherigen Windows-Lauf und in der lokalen Änderungsprüfung.

**Vorschlag:** Prüfen, wann die beiden Ereignisse im Testprotokoll angekommen sind.
