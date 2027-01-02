# Die Browser-Warteschlange nennt bei mehreren Wartenden den laufenden Test nicht

- Status: neu
- Bereich: Tests
- Bremse: niedrig

**Passiert:** Beim Warten auf den Browserplatz war über mehrere Minuten nicht zu sehen, welcher Test den Platz belegt und seit wann. Die gemeinsame Statusdatei enthielt beides.

**Belege:** Am 01.01.2027 auf macOS meldete `dev.ps1` in `Enter-EmulatorQueue` wiederholt „Queued behind: another browser or rules run (1 earlier run(s) waiting too)“. Wenn schon jemand wartet, liest der Befehl nur die Datei im temporären Verzeichnis. In `check-firebase.lock.txt` im gemeinsamen Cache stand der laufende Test.

Am 01.01.2027 auch mit „another browser or rules run (11 earlier run(s) waiting too)“ reproduziert.

Am 01.01.2027 auch bei neun wartenden Läufen. Die gemeinsame Statusdatei zeigte den aktiven Lauf mit Startzeit.

Am 01.01.2027 stand bei acht früher eingereihten Läufen nach mehr als zehn Minuten weiter „another browser or rules run“. Die gemeinsame Statusdatei nannte die aktive Messung und deren Beginn.

**Vorschlag:** Bei fehlender lokaler Angabe auch für weitere Wartende in der gemeinsamen Statusdatei nachsehen.
