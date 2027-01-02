# Zwei JavaScript-Tests überschreiten bei parallelen Prüfungen fünf Sekunden

- Status: neu
- Bereich: Tests
- Bremse: mittel

**Passiert**
Bei mehreren gleichzeitigen Projektprüfungen brach `check changed` schon im JavaScript-Teil ab. Zwei unveränderte Tests waren im vorherigen Lauf auf demselben Rechner durchgelaufen. Vermutlich war der Rechner überlastet.

**Belege**
Am 01.01.2027 überschritten bei einer mittleren Systemlast von 162 auf 12 Kernen auch `agent-live-flows.test.mjs:29`, `project-page.test.mjs:834` und `start-order.test.mjs:88` die fünf Sekunden. Mit einem Vitest-Prozess und immer noch hoher Last (124) blieb ein Timeout bei `project-page.test.mjs:834`.

Am 01.01.2027 lief `tests/js/later.test.mjs:53` bei 65 ausgewählten Dateien in dasselbe Zeitlimit (5949 ms). Die mittlere Systemlast über eine Minute lag bei rund 60.

Am 31.12.2026 meldete Vitest „TestTimeoutError: Test timed out in 5000ms.“ für `tests/js/project-page.test.mjs:834` (7013 ms) und `tests/js/start-order.test.mjs:88` (6832 ms).
Am 01.01.2027 lief `start-order.test.mjs` auch mit vier Vitest-Prozessen in die Grenze (6284 ms). Bei hoher Last scheiterten zudem 13 Fälle in sechs Dateien. Die gezielte Prüfung dieser Dateien mit drei Prozessen bestand ohne Änderung der Zeitgrenze.

Am 01.01.2027 überschritt `tests/js/project-page.test.mjs:834` die fünf Sekunden bei drei Vitest-Prozessen (13.747 ms) und einzeln (9.708 ms). Die mittlere Systemlast über eine Minute lag bei rund 486.

2027-01-01 trat derselbe Fehler in `tests/js/project-page.test.mjs:834` bei 5913 ms auf. Derselbe Test hatte im vorherigen Lauf bestanden.

2027-01-01 meldete Vitest parallel zur Browserprüfung mit zwei Prozessen „TestTimeoutError: Test timed out in 5000ms.“ in `tests/js/later.test.mjs:53`, `modal-dialogs.test.mjs:52`, `motion-tokens.test.mjs:134` und `project-page.test.mjs:834`.

2027-01-01 meldete Vitest bei zwei parallelen Testprozessen in `tests/js/agent-live-flows.test.mjs:29` „TestTimeoutError: Test timed out in 5000ms.“ (13298 ms). Die mittlere Systemlast über eine Minute lag bei rund 304. Beim nächsten Lauf bestand dieser Test, während `tests/js/later.test.mjs:53` nach 7952 ms dasselbe Zeitlimit meldete.

2027-01-01 meldete Vitest bei einem einzelnen Testprozess und mehreren gleichzeitigen Prüfungen einen Fehler in `tests/js/project-page.test.mjs:834` nach 12528 ms. Die mittlere Systemlast über eine Minute lag bei rund 262.

Am 01.01.2027 überschritten bei 54 ausgewählten Dateien zwölf Tests das Zeitlimit, darunter erneut `tests/js/project-page.test.mjs:834` und `tests/js/start-order.test.mjs:88`. Die mittlere Systemlast über eine Minute lag kurz darauf bei 304.

Am 01.01.2027 meldete `check changed` bei 68 Dateien „TestTimeoutError: Test timed out in 5000ms.“ für `tests/js/later.test.mjs:53` (6856 ms), `tests/js/project-page.test.mjs:834` (7933 ms) und `tests/js/start-order.test.mjs:88` (5089 ms). Die mittlere Systemlast über eine Minute lag bei 139.

**Vorschlag**
Bei parallelen Prüfungen die Zahl der Vitest-Prozesse je Lauf begrenzen.
