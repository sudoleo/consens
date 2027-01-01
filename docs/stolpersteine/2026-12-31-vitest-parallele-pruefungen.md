# Zwei JavaScript-Tests überschreiten bei parallelen Prüfungen fünf Sekunden

- Status: neu
- Bereich: Tests
- Bremse: mittel

**Passiert**
Bei mehreren gleichzeitigen Projektprüfungen brach `check changed` schon im JavaScript-Teil ab. Zwei unveränderte Tests waren im vorherigen Lauf auf demselben Rechner durchgelaufen. Vermutlich war der Rechner überlastet.

**Belege**
Am 31.12.2026 meldete Vitest „TestTimeoutError: Test timed out in 5000ms.“ für `tests/js/project-page.test.mjs:834` (7013 ms) und `tests/js/start-order.test.mjs:88` (6832 ms).

Am 01.01.2027 meldete `check changed` bei 68 Dateien „TestTimeoutError: Test timed out in 5000ms.“ für `tests/js/later.test.mjs:53` (6856 ms), `tests/js/project-page.test.mjs:834` (7933 ms) und `tests/js/start-order.test.mjs:88` (5089 ms). Die mittlere Systemlast über eine Minute lag bei 139.

**Vorschlag**
Bei parallelen Prüfungen die Zahl der Vitest-Prozesse je Lauf begrenzen.
