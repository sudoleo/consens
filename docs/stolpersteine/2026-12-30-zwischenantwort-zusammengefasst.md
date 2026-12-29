# Eine Antwort während der Arbeit kam nur als zusammengefasster Satz an

- Status: neu
- Bereich: Connect, Claude
- Bremse: hoch

**Passiert:** Der Nutzer stellte während der Arbeit eine Frage. Der Agent
antwortete mit einer Liste aus fünf Punkten, bevor er den nächsten Schritt
begann. Im Chat stand davon nur ein Satz, die Frage wirkte unbeantwortet. Der
Agent bemerkt das nicht: Für ihn steht die volle Antwort im Verlauf.

**Belege:** 30.12.2026, vom Nutzer gemeldet; auch andere Zwischentexte derselben
Antwort standen dort umformuliert. `connect/providers/claude.mjs`
(`content_block_start`, `thinking`): Claude Code schickt solche Texte als
Denkblock, consens zeigt dessen Text als Zwischenmeldung. Vermutet: Der Text ist
dort schon zusammengefasst. Der rohe Datenstrom wurde nicht mitgeschnitten.

**Vorschlag:** Antworten auf Zwischenfragen über ein eigenes Werkzeug schicken,
dessen Text consens wörtlich zeigt.
