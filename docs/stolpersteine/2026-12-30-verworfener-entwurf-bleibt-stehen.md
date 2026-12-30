# Ein verworfener Entwurf bleibt im Chat stehen wie ein gültiger

- Status: neu
- Bereich: Chat, Connect
- Bremse: mittel

**Passiert:** Ein Agent zeigt während der Arbeit einen Entwurf mit `show_pictures`,
der Nutzer lehnt ihn ab, der Agent baut etwas anderes. Der alte Entwurf bleibt ohne
Hinweis im Verlauf, und der Nutzer hielt ihn später für das Ergebnis. Erwartet: Ein
überholtes Bild ist als solches zu erkennen.

**Belege:** 30.12.2026, vom Nutzer gemeldet. `connect/show_tool.mjs` kennt nur das
Zeigen („stand there under your last words and stay“), `Writer.shows` in
`connect/frames.mjs` legt jedes Mal einen neuen Eintrag an. Einen Weg, ein gezeigtes
Bild zu ersetzen oder zu kennzeichnen, gibt es dort nicht. An welcher Stelle der
Nutzer das Bild sah, ist nicht geklärt.

**Vorschlag:** `show_pictures` kann ein früher gezeigtes Bild ersetzen oder als
überholt kennzeichnen.
