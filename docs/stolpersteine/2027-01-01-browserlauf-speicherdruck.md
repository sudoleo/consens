# Beim Speicherstopp ging der Name des fehlgeschlagenen Browsertests verloren

- Status: neu
- Bereich: Tests
- Bremse: hoch

**Passiert:** consens beendete einen Browserlauf wegen Speicherdruck. Im Fortschritt stand ein Fehler. Der Name des betroffenen Tests und die noch ausstehenden Tests ließen sich nach dem Abbruch aus dem Protokoll nicht entnehmen.

**Belege:** Am 01.01.2027 endete `dev.ps1 check browser` mit 62 Dateien und sechs Prozessen bei 95 Prozent mit Exitcode 143. consens meldete 5,8 GB für den beendeten Befehl. Die Ausgabe von `pytest -q` in `dev.ps1:564` zeigte nur ein „F“. Der Testcache enthielt ausschließlich den vorigen Lauf.

Die Warteschlange nannte zehn Minuten später den abgebrochenen Lauf weiterhin als aktiven Besitzer. Der Prozess war beendet. Die tatsächlich auf den Emulatorports lauschenden Prozesse gehörten laut `lsof` zu einem anderen Verzeichnis.

**Vorschlag:** Die Namen fehlschlagender Tests sofort protokollieren und eine kleinere Zahl gleichzeitiger Browserprozesse wählbar machen.
