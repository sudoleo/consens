# Zwei JavaScript-Tests überschreiten bei parallelen Prüfungen fünf Sekunden

- Status: neu
- Bereich: Tests
- Bremse: mittel

**Passiert**
Bei mehreren gleichzeitigen Projektprüfungen brach `check changed` schon im JavaScript-Teil ab. Zwei unveränderte Tests waren im vorherigen Lauf auf demselben Rechner durchgelaufen. Vermutlich war der Rechner überlastet.

**Belege**
Am 31.12.2026 meldete Vitest „TestTimeoutError: Test timed out in 5000ms.“ für `tests/js/project-page.test.mjs:834` (7013 ms) und `tests/js/start-order.test.mjs:88` (6832 ms).
Am 01.01.2027 lief `start-order.test.mjs` auch mit vier Vitest-Prozessen in die Grenze (6284 ms). Bei hoher Last scheiterten zudem 13 Fälle in sechs Dateien. Die gezielte Prüfung dieser Dateien mit drei Prozessen bestand ohne Änderung der Zeitgrenze.

**Vorschlag**
Bei parallelen Prüfungen die Zahl der Vitest-Prozesse je Lauf begrenzen.
