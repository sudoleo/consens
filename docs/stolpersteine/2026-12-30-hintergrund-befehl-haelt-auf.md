# Ein Befehl für den Hintergrund hält den Agenten bis zu seiner Zeitgrenze auf

- Status: neu
- Bereich: Connect, Regeln
- Bremse: niedrig

**Passiert:** `AGENTS.md` verlangt, die Prüfung auf GitHub nach dem Push im
Hintergrund zu beobachten und den Auftrag sofort abzuschließen. Der Befehl lief
trotzdem im Vordergrund und hielt die Antwort zwei Minuten auf.

**Belege:** 30.12.2026, `scripts/ci_status.py --wait` mit `run_in_background`:
„Command did not complete within its 120s timeout and was moved to the background“.
`inFront` in `connect/behind.mjs` nimmt den Wunsch absichtlich heraus; der Agent
erfährt davon nichts.

**Vorschlag:** Dem Agenten sagen, dass es hier keinen Hintergrund gibt, und die
Regel zur Prüfung nach dem Push für Chats in consens anpassen.
