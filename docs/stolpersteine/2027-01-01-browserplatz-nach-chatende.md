# Ein offener Messserver belegt den Browserplatz über das Ende seines Chats hinaus

- Status: neu
- Bereich: Tests
- Bremse: hoch

**Passiert:** Ein Chat mit einer lokalen Browserprüfung endete vorzeitig. Sein Messserver wartete weiter. Alle folgenden Browserprüfungen in der gemeinsamen Warteschlange standen still.

**Belege:** Am 01.01.2027 lief dieselbe Prüfung laut gemeinsamer Statusdatei über 30 Minuten und mehr als fünf Minuten nach Ende des Chats. `dev.ps1` meldete in `Enter-EmulatorQueue`, Zeile 300, weiter „Queued behind: another browser or rules run (2 earlier run(s) waiting too)“.

**Vorschlag:** Messserver sollten ohne Aktivität nach einer begrenzten Zeit selbst enden und den Testplatz regulär freigeben.
