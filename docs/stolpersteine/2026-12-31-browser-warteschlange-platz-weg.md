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

Am 01.01.2027 endete das Warten nach rund 32 Minuten mit derselben Meldung. Zuletzt waren vier weitere Läufe vor diesem eingereiht. Diesmal gab es vorher weder einen Portkonflikt noch einen gestarteten Browsertest.

**Vorschlag:** Fehlt die eigene Datei, legt der Lauf sie unter demselben Namen neu an.
