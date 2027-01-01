# Tests mit lokalen Prozessen scheitern bei parallelen Connect-Prüfungen

- Status: neu
- Bereich: Tests
- Bremse: mittel

**Passiert:** Beim Prüfen der geänderten Dateien endete die Prüfung eines Browserprozesses zu spät. Ein anderer Test erreichte den gerade gestarteten lokalen Testshop nicht. Der nachgebaute Anbieter antwortete.

**Belege:** Am 31.12.2026 meldete `tests/connect/browser_end.test.mjs:88` nach rund 31 Sekunden `Error: waited in vain: async () => !(await strays({ tmp })).length`. In Zeile 125 erschien anstelle des Testshops `answered with 502`. Gleichzeitig liefen mehrere Prüfungen auf dem Rechner. Ein Zusammenhang mit der Last wird vermutet.

Am selben Tag blieben bei einem weiteren Lauf Projektantwort und Adresse leer. `tests/connect/hosting.test.mjs:197` meldete `Received type undefined (undefined)`, `tests/connect/running.test.mjs:57` meldete `Cannot destructure property 'host' of 'object null' as it is null.` und `tests/connect/safety.test.mjs:65` meldete `Error: waited in vain: () => !session.alive`. Alle drei bestanden im vorherigen Lauf und unmittelbar darauf einzeln hintereinander.

Am 01.01.2027 in einem parallelen Browserlauf meldeten `tests/e2e/test_connect_projects_real.py:106` und `tests/e2e/test_connect_browser_real.py:72` beim Start des lokalen Testprojekts „Wartet auf MacBook Pro“. Beide Testverbindungen schlossen nach rund 40 Sekunden. Danach meldete der Server `503:device_offline`. Ein Zusammenhang mit der Last wird vermutet.

**Vorschlag:** Die Zahl der gleichzeitigen Connect-Tests bei paralleler Arbeit begrenzen und die Wartezeiten für Prozessabfragen separat messen.
