# Getrennt gepushte Arbeiten landen teilweise im Projektordner

- Status: neu
- Bereich: Connect
- Bremse: hoch

**Passiert:** Mehrere Chats arbeiteten in eigenen Kopien und pushten ihre Branches. Die App meldete anschließend für einzelne Dateien Konflikte bei der Übernahme. Im Projektordner lagen uncommittete Teilstände aus mehreren Arbeiten. Für die gemeinsame Prüfung war ein neuer Worktree nötig.

**Belege:** 31.12.2026, Chatübersicht „Not in the project, because the project has other changes at the same places since“. Git-Status im Projektordner mit geänderten Quellen und mehreren Ausgaben desselben Bundles unter `static/dist/`.

**Vorschlag:** Vor einer automatischen Übernahme anzeigen, welche Branches bereits gepusht sind und welche Dateien die App übernehmen würde.
