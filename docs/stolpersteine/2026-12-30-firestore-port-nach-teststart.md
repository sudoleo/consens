# Firestore kann erst nach dem Start des Testskripts eine Portkollision melden

- Status: neu
- Bereich: Tests
- Bremse: mittel

**Passiert:** Ein Browserlauf wartete in der Warteschlange auf andere Läufe. Firebase startete das Testskript und erst danach meldete der Emulator eine belegte Adresse. Der Aufruf endete mit Fehler, obwohl die ausgewählten 14 Fälle für echte Anbieter planmäßig übersprungen wurden.

**Belege:** Am 30.12.2026 meldete das Firestore-Protokoll „java.net.BindException: Address already in use“. In `dev.ps1` ab Zeile 525 verhindert „Running script“ bewusst die automatische Wiederholung bereits angelaufener Tests. Ob der andere Prozess dieselbe Version der Warteschlange nutzte, ist offen.

**Vorschlag:** Die Startbereitschaft des Emulators vor Übergabe an das Testskript prüfen. Bereits begonnene Tests dürfen keine zweite Ausführung auslösen.
