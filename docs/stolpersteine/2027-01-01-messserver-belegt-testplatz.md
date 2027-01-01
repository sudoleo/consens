# Ein offener Messserver blockiert die Browsertests nach Ende der Antwort

- Status: neu
- Bereich: Tests
- Bremse: hoch

**Passiert:** Ein zum Prüfen offen gehaltener Messserver belegte den gemeinsamen Testplatz weiter, als der zuständige Chat sein Kontingent aufgebraucht hatte. Andere Browserprüfungen warteten auf die Freigabe. Die Nachricht an den Chat erreichte ihn erst einmal nicht.

**Belege:** 2027-01-01, macOS. „This run starts by itself once the port is free.“ (`dev.ps1`, `Enter-EmulatorQueue` ab Zeile 249). Während der Testprozess weiterlief, meldete `message_chat` für den zuständigen Chat „The plan it works with is used up, so it does not go on by itself.“

**Vorschlag:** Die verbleibende Laufzeit für Wartende anzeigen, wenn die Messung wie hier ein Zeitlimit hat.
