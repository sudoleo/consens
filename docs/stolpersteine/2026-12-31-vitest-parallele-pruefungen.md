# Zwei JavaScript-Tests überschreiten bei parallelen Prüfungen fünf Sekunden

- Status: neu
- Bereich: Tests
- Bremse: mittel

**Passiert**
Bei mehreren gleichzeitigen Projektprüfungen brach `check changed` schon im JavaScript-Teil ab. Zwei unveränderte Tests waren im vorherigen Lauf auf demselben Rechner durchgelaufen. Vermutlich war der Rechner überlastet.

**Belege**
Am 01.01.2027 lief `tests/js/later.test.mjs:53` bei 65 ausgewählten Dateien in dasselbe Zeitlimit (5949 ms). Die mittlere Systemlast über eine Minute lag bei rund 60.

Am 31.12.2026 meldete Vitest „TestTimeoutError: Test timed out in 5000ms.“ für `tests/js/project-page.test.mjs:834` (7013 ms) und `tests/js/start-order.test.mjs:88` (6832 ms).

Am 01.01.2027 überschritten bei 54 ausgewählten Dateien zwölf Tests das Zeitlimit, darunter erneut `tests/js/project-page.test.mjs:834` und `tests/js/start-order.test.mjs:88`. Die mittlere Systemlast über eine Minute lag kurz darauf bei 304.

**Vorschlag**
Bei parallelen Prüfungen die Zahl der Vitest-Prozesse je Lauf begrenzen.
