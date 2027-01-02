# Unter Last scheitern Frontend-Prüfungen am Zeitlimit

- Status: neu
- Bereich: Tests
- Bremse: mittel

**Passiert:** Bei mehreren parallelen Aufgaben auf demselben Mac wählte
`check changed` alle 346 JavaScript-Testdateien aus. Zwei Tests außerhalb
der Änderung überschritten die fünf Sekunden, der Lauf endete vor den
Backend-Tests. Vermutete Ursache ist die gleichzeitige Last der Prüfungen.

**Belege:** 2026-12-31, „TestTimeoutError: Test timed out in 5000ms.“ in
`tests/js/start-order.test.mjs:88` und `tests/js/agent-live-flows.test.mjs:29`.
Die Last über eine Minute lag während des Laufs über 200.
Im Prüflauf mit zwei Vitest-Prozessen stand bei
`tests/js/connect-outbox.test.mjs:470` nach 60 ms noch „Sending…“ statt
„Not sent“. Der einzelne Test bestand im Anschluss. Vermutet wird eine
verzögerte Rückmeldung aus der Browserdatenbank im Test.
Am 01.01.2027 lief `tests/js/agent-live-flows.test.mjs:29` trotz nur
zweier Vitest-Prozesse bei niedriger Priorität in dasselbe Zeitlimit.
Der Test dauerte 5.854 ms, die Minutenlast lag am Ende des Laufs bei 34.

Am 01.01.2027 in `tests/js/connect-outbox.test.mjs:1161,1171` nach 120 ms
„expected [] to deeply equal [ ObjectContaining{…} ]“. Die Nachricht war
schon beim Empfänger, der neue Chat auf der Seite noch nicht geöffnet.

**Vorschlag:** Bei gleichzeitigen Läufen auf einem Rechner die Zahl der
Vitest-Prozesse begrenzen.
