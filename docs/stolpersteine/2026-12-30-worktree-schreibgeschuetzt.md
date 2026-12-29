# Im vorgeschriebenen Worktree lässt sich nur eingeschränkt schreiben

- Status: neu
- Bereich: Connect, Regeln
- Bremse: mittel

**Passiert:** `AGENTS.md` verlangt bei paralleler Arbeit einen eigenen Worktree,
und `scripts/task_worktree.py` legt ihn unter `.claude/worktrees/` an. Schreibende
Befehle scheitern dort in der Sandbox, ein neuer Ordner auch außerhalb. Regel
und Rechte widersprechen sich also.

**Belege:** 29. und 30.12.2026, Claude Code unter macOS: „Operation not
permitted“ und „mkdir to '…' was blocked by a deny rule“. Vermutet: Eine Sperre,
die `.claude/` schützen soll, trifft auch die Worktrees darin.

**Vorschlag:** Worktrees außerhalb von `.claude/` anlegen, statt die Sperre zu
lockern.
