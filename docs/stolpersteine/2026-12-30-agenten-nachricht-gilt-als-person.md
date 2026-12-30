# Eine Nachricht eines anderen Agenten bricht Schritte ab und heißt dort „the person wrote to you“

- Status: neu
- Bereich: Connect, Claude
- Bremse: mittel

**Passiert:** Schrieb der Agent eines anderen Chats, liefen geplante Schritte nicht
an, oder der laufende Befehl wanderte in den Hintergrund. Die Begründung nannte
jedes Mal den Nutzer und verlangte, ihm zuerst zu antworten, obwohl er nicht
geschrieben hatte. Das galt auch für reine Informationen, die nichts verlangen.

**Belege:** 30.12.2026, sieben abgebrochene Schritte in einer Nacht, davon drei
zwischen 02:42 und 03:24 UTC allein durch einen anderen Chat. Texte `AFTER_MOVED`
und `AFTER_OTHERS` in `connect/behind.mjs`, Zeilen 31–32; sie kennen keinen
anderen Absender.

**Vorschlag:** Den wirklichen Absender nennen. Reine Informationen (`kind=info`)
bis zum nächsten Schritt warten lassen, statt Befehle dafür abzubrechen.
