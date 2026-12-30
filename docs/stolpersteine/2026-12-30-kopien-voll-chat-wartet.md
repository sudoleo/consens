# Sind alle Kopien belegt, wartet ein zweiter Chat stumm auf den Projektordner

- Status: Korrektur im Entwurf. Automatische Kopien können bei freiem Speicherplatz die Schwelle überschreiten. „Aufgaben ansehen“ führt bei Ordnerwartezeiten zur laufenden Arbeit.
- Bereich: Connect
- Zweiter Entwurf: Auch wartende Schreiber werden bei der Kopienwahl berücksichtigt. Die Rücknahme prüft den Arbeitsordner jeder Antwort.
- Bremse: hoch

**Passiert:** Ein zweiter Chat im selben Projekt bekam eine reine Frage und stand
über 11 Minuten auf „Wartet, bis dieser Ordner frei ist“, während ein anderer Chat
stundenlang arbeitete. Erwartet war eine eigene Kopie (`auto_workspace`) oder ein
Hinweis, warum es keine gibt.

**Belege:** 2026-12-30, 24 Chats mit `twin` auf dem Rechner, so viele wie
`MOST_TWINS`. `connect/api.mjs` (`automatic … && !this.runs.projects.full`) fällt
dann ohne Meldung auf das Warten zurück. `Projects.spare` räumt nur Kopien von
Aufgaben eines Projektchats. Der arbeitende Chat schrieb nicht im Ordner, sondern
in einem eigenen Worktree, hielt den Platz aber trotzdem.

**Vorschlag:** Automatische Kopien, von denen das Projekt nachweislich alles hat,
weichen wie bei Projektaufgaben. Ist trotzdem kein Platz, nennt die Wartezeile den
Grund und bietet an, Kopien aufzuräumen.
