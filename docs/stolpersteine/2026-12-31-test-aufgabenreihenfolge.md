# Zwei Aufgaben fragen in einer anderen Reihenfolge als im Browsertest

- Status: neu
- Bereich: Tests
- Bremse: mittel

**Passiert:** Im Projektchat stand die Frage der zweiten Testaufgabe vorn. Der Test erwartet zuerst die Freigabe der ersten Aufgabe.

**Belege:** 31.12.2026, `tests/e2e/test_project_tasks_real.py:290` erwartete „Alte Fotos löschen“ und sah „Links im Fuß prüfen“. Der Aufruf für die Aufgabenliste dauerte im selben Lauf 13,31 Sekunden. Ein Zusammenhang ist nicht belegt. Im gezielten Vergleich bestand der Fall sowohl auf main als auch auf dem Integrationsstand.

**Vorschlag:** Im Test festhalten, welche Aufgabe zuerst gefragt hat. Die Startreihenfolge allein belegt das nicht.
