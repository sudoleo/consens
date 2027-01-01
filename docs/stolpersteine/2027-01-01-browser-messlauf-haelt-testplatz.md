# Ein Messlauf hält den Browser-Testplatz nach dem Ende des Chats

- Status: neu
- Bereich: Tests
- Bremse: hoch

**Passiert:** Ein länger laufender Browser-Messaufbau blieb nach Erreichen des Modelllimits aktiv. Die übrigen Browserprüfungen warten weiter. Erwartet wäre, dass nach dem Ende des betreuenden Chats ein ungenutzter Messaufbau den Platz wieder freigibt.

**Belege:** 01.01.2027, macOS, `dev.ps1 check browser` meldete wiederholt „Queued behind: another browser or rules run (9 earlier run(s) waiting too)“. Der aktive Lauf `measure_feel.py` lief seit über 30 Minuten. Im zugehörigen Chat war ein früherer Durchgang über eine Stoppdatei beendet worden. Ob und wann dieser Lauf von selbst endet, ist unklar.

Nach rund 35 Minuten wurde der Platz wieder frei und die Warteschlange rückte weiter.
