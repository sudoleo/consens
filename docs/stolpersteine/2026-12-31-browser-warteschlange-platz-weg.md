# Ein wartender Browser-Lauf bricht ab, weil seine Datei in der Warteschlange fehlt

- Status: neu
- Bereich: Tests
- Bremse: mittel

**Passiert:** Ein Lauf stand mit `dev.ps1 check browser` rund 17 Minuten an. Als er an der Reihe
war, war der Firestore-Port schon belegt, er stellte sich wieder an und brach dann mit einem Fehler
ab, statt weiter zu warten. Erwartet war, dass er seinen Platz behält. Alle Tests mussten neu anstehen.

**Belege:** 2026-12-31, macOS, mehrere Läufe zugleich, Last über 100. Nacheinander im Protokoll:
„Firestore port taken before tests started. Rejoining the queue.“, „port 8085 is held by java …
outside dev.ps1“, „ERROR: An object at the specified path …/check-firebase-queue/….ticket does not
exist.“ Wartedatei: `dev.ps1`, `Join-QueueLine` und `Get-RunsAhead`. Vermutet: Zwischen Öffnen und
Sperren hielt ein anderer Lauf die alte Datei für verwaist und löschte sie.

2027-01-01, macOS, sechs bis neun Läufe zugleich: Zwei wartende Läufe endeten in derselben Minute mit
`exit 1`, ohne Portwechsel. Die Datei, die fehlte, war die eines **anderen** Laufs. Stelle: `Get-RunsAhead`,
`Remove-Item` auf ein verwaistes Ticket, das ein zweiter Lauf im selben Moment schon gelöscht hat;
`-ErrorAction SilentlyContinue` fängt das nicht ab.

2027-01-01, macOS, Last zwischen 17 und 30: gleiche Meldung nach rund 30 Minuten Warten, drei Läufe vor dem Ziel, ohne dass der Port vorher
frei wurde. `Get-RunsAhead` löscht eine fremde Wartedatei, deren Zeitstempel älter als 10 s ist und die sich öffnen lässt.

**Vorschlag:** In `Get-RunsAhead` mit `[IO.File]::Delete` löschen, das eine fehlende Datei hinnimmt. Fehlt die eigene Datei, legt der Lauf sie unter demselben Namen neu an.
