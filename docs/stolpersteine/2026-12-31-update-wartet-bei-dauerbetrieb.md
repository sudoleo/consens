# Das Connect-Programm kommt bei Dauerbetrieb nie zu seinem Update

- Status: neu
- Bereich: Connect
- Bremse: hoch

**Passiert:** Ein Rechner, auf dem fast immer ein Chat arbeitet, blieb über drei
veröffentlichte Fassungen hinweg auf der alten. Die Website zeigte schon die neuen
Funktionen, das Programm arbeitete noch nach den alten Regeln. Erwartet war, dass
eine neue Fassung in absehbarer Zeit ankommt.

**Belege:** 2026-12-31: seit 02:46 lief 1.17.13, während 1.17.14, 1.17.15 und
1.17.16 erschienen. `consens status` um 19:00: „Update auf 1.17.16 wartet auf:
laufende Antworten (8), laufende Projekte“. `connect/work.mjs`, `free()`: Das
Update wartet auf einen Augenblick ganz ohne Antwort und ohne laufendes Projekt,
„however long that takes“.

**Vorschlag:** Neue Antworten kurz zurückhalten, sobald ein Update länger als
einige Stunden wartet, oder die Wahl „Nach den laufenden Antworten
aktualisieren“ anbieten, die danach nichts Neues beginnen lässt.
