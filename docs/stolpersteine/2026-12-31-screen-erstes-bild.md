# Der Connect-Test für Eingabefelder wartet vergeblich auf das erste Bild

- Status: neu
- Bereich: Tests
- Bremse: mittel

**Passiert:** `pwsh ./dev.ps1 check changed` brach auf dem Mac im Test für
verdeckte Eingaben ab. Die Prüfung erreichte die Eingaben gar nicht.
Ein Zusammenhang mit parallel laufenden Prüfungen wird vermutet.

**Belege:** Am 31.12.2026 nach 20 Sekunden in
`tests/connect/screen.test.mjs:1767` mit
`Error: waited in vain: () => watcher.state?.tabs[0]?.title === "Test" && watcher.pictures.length`.
In zwei vorigen Läufen bestand derselbe Test in 1,2 und 4,8 Sekunden,
einzeln danach in 1,3 Sekunden.
Am 01.01.2027 blieb in `screen.test.mjs:211` das Bild nach einem Klick aus.
Nach 20,5 Sekunden brach der Test ab. Einzeln bestand er in 5,5 Sekunden.

Am 01.01.2027 traf dieselbe Meldung in `check changed` nach 20 Sekunden auch die Prüfung der vollständigen Seitenansicht (`tests/connect/screen.test.mjs:603`). Der vorherige Durchlauf dieses Tests hatte in 13,6 Sekunden bestanden, der folgende in 9 Sekunden.

**Vorschlag:** Bei einem Zeitlimit getrennt ausgeben, ob der Seitentitel
oder das erste Bild ausblieb.
