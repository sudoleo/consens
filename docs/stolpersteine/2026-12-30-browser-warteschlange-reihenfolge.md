# Später gestartete Browserprüfungen können ältere in der Warteschlange überholen

- Status: neu
- Bereich: Tests
- Bremse: mittel

**Passiert:** Ein Browserlauf wartete über 15 Minuten auf den gemeinsamen Testserver. Zwischendurch kamen mehrere andere Läufe zum Zug, darunter mindestens einer, der acht Minuten später angefordert worden war.

**Belege:** Am 30.12.2026 auf macOS startete der erste Aufruf laut Prozesszeit um 01:34 Uhr und meldete wiederholt „Queued behind“. Um 01:47 Uhr erhielt ein um 01:42 Uhr gestarteter Aufruf die Sperre. Der erste wartete um 01:49 Uhr weiterhin. In `dev.ps1` ab Zeile 209 prüft `Enter-EmulatorQueue` eine Sperre und die Ports wiederholt. Die Reihenfolge der Anmeldungen hält es dabei nicht fest.

Bei einem weiteren Aufruf mit zwei Browserdateien wechselte die Meldung zwischen vier anderen Läufen. Laut „Started after“ startete dieser Aufruf nach 1.076 Sekunden.

**Vorschlag:** Die älteste noch aktive Anmeldung zuerst starten und abgebrochene Anmeldungen beim nächsten Durchgang auslassen.
