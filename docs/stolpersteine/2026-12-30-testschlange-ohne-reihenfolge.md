# Die Warteschlange der Browser-Tests hält keine Reihenfolge ein

- Status: neu
- Bereich: Tests
- Bremse: hoch

**Passiert:** Ein Browser-Lauf wartete über 17 Minuten, während mindestens ein
rund 14 Minuten später gestarteter Lauf vor ihm an die Reihe kam. Erwartet war,
dass der am längsten wartende zuerst startet.

**Belege:** 30.12.2026 gegen 02:01, Vergleich der Laufzeiten der wartenden
`dev.ps1 check browser`. `dev.ps1` `Enter-EmulatorQueue`: Jeder Wartende fragt
alle paar Sekunden selbst nach, ob frei ist, und merkt sich keinen Platz. Nach
`$queueMaxMinutes` (120) bricht ein Lauf ab, den immer andere überholen.

**Vorschlag:** Jeder Lauf legt beim Anstellen eine Marke mit Zeit und PID ab,
starten darf nur die älteste noch lebende.
