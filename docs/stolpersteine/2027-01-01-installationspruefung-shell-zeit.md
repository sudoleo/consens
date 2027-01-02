# Die Prüfung der Unix-Installation überschreitet unter Last fünf Sekunden

- Status: neu
- Bereich: Tests
- Bremse: mittel

**Passiert:** Die Shell beendete die simulierte Installation mit vorhandener Laufzeit in einer parallelen Prüfung auf dem Mac nicht rechtzeitig. Die einzelne Datei bestand alle elf Prüfungen.

**Belege:** Am 01.01.2027 meldete `tests/connect/installer_guard.test.mjs:53` beim Fall in Zeile 130 „Error: spawnSync /bin/sh ETIMEDOUT“ nach 5050 ms. Der gleiche Fall brauchte einzeln 544 ms. Hohe Last ist als Ursache vermutet.
