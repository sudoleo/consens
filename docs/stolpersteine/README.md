# Stolpersteine

Was Agenten bei der Arbeit **in consens** aufgehalten hat, sofort notiert, damit
es geprüft und behoben werden kann. Die Regel dazu steht in
[`AGENTS.md`](../../AGENTS.md).

## Was hierher gehört

- Consens selbst hat gebremst oder in die Irre geführt: ein Werkzeug schlug
  fehl, eine Meldung war falsch, etwas kam beim Nutzer nicht an, eine Regel
  oder ein Testlauf stand im Weg.
- Nicht hierher: eigene Tippfehler, Fehler im gerade bearbeiteten Code und
  Störungen der Anbieter ohne Zutun von consens.

**Dieses Repo ist öffentlich.** Keine Namen, Adressen, Chat-Inhalte, Kennungen,
Schlüssel oder Bildschirmfotos. Eine mögliche Sicherheitslücke kommt nie in
diesen Ordner, sondern nur in die Antwort an den Nutzer.

## Ein Eintrag

Eine Datei je Fund, damit parallele Arbeit nie an derselben Stelle schreibt:
`JJJJ-MM-TT-kurzer-name.md`. Gibt es den Fund schon, kommt dort eine Zeile unter
„Belege“ dazu, statt eine zweite Datei anzulegen.

```markdown
# Ein Satz: was schiefging

- Status: neu
- Bereich: Chat | Connect | Browser | iPhone-App | Tests | Regeln | …
- Bremse: hoch | mittel | niedrig

**Passiert:** was zu sehen war und was stattdessen erwartet war.

**Belege:** Datum, Meldung im Wortlaut, Datei und Zeile. Vermutetes heißt „vermutet“.

**Vorschlag:** höchstens zwei Sätze, darf fehlen.
```

## Prüfung

Niemand behebt einen Fund nebenbei. Die tägliche Durchsicht fasst Doppeltes
zusammen, prüft jeden neuen Fund am Code und legt dem Nutzer eine Liste vor.
Erst was er freigibt, wird umgesetzt. Die Datei verschwindet mit dem Commit,
der den Fund behebt oder verwirft; der Verlauf steht in git.

Status: `neu` → `bestätigt` oder `nicht bestätigt` → `freigegeben`.
