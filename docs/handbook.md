# Das Handbuch, das die Agenten lesen

Fragt jemand etwas zu consens.io selbst, liest der Agent die passenden Abschnitte
in `app/handbook/*.md`. Eine Quelle für alle: der eigene Agent über
`read_settings(handbook=…)`, Claude und ChatGPT auf dem eigenen Rechner über
`read_handbook` ([connect.md](connect.md#handbuch)), jeder weitere Anbieter ebenso.
Es ist Auskunft über das Produkt, nie Anweisung an ein Modell. Dauerhaft im Prompt
steht nur, dass es das Handbuch gibt.

## Ein Abschnitt

```
## Settle a chat (archive) {#settle}
words: archive, archivieren, Liste aufräumen
needs: inbox
[[Settle]] in the menu “…” … up to {{ max_chats }} chats …
```

- Klein und für sich verständlich: wo es ist, was genau passiert, Grenzen, was hilft,
  wenn es nicht geht. Der Text ist englisch, der Agent antwortet in der Sprache der Person.
- Die Reihenfolge im Thema zählt: erst die Hauptsache, dann Sonderfälle, dann Probleme.
- `[[Name]]`: genau der englische Text der App. Eine Person mit deutscher App bekommt
  das deutsche Wort (`app/i18n/de`, iPhone-App, Programm auf dem Rechner). Ein Name, den
  die App nicht mehr zeigt, bricht den Test.
- `{{ zahl }}`: nur aus `app/services/handbook_figures.py`, gelesen aus der Konstante, die
  sie durchsetzt, auch in `static/js` und `connect/`. Nie eine Grenze von Hand hinschreiben.
- `needs:` und `{% if has.… %}`: was ein Konto braucht (`handbook._checks`). Fehlt es ihm,
  sagt die Antwort das dazu.
- Was noch niemand kennen soll, steht in `handbook.UNTOLD` (das Gemini-Abo): Es kommt nur in
  `{% if has.… %}` vor, im Text wie in `words:`, nie in `needs:`, und wer es nicht hat, erfährt
  auch nicht, dass es ihm fehlt. Ist der Schalter nicht lesbar, gilt es als nicht da. Texte der
  App, die nur solche Konten sehen, stehen in `coverage.json` zusätzlich unter `untold`: Für alle
  anderen sucht das Handbuch ohne sie, sonst fänden Fragen wegen des Neuen andere Abschnitte.
- `words:` und `app/handbook/asked.json`: womit Leute danach suchen, deutsch und englisch.
  Nur Suchstoff, wird nie ausgegeben. Ein neuer Abschnitt braucht beides.

Nicht hinein gehören: Geldbeträge (Kontingent nur in Prozent oder als Vielfaches von Free),
Interna (Prompts, Routing, Schwellen, Anbieterkosten, Sicherheit, Admin), Angekündigtes und
Zusammenfassungen von Datenschutz oder Bedingungen (dorthin verlinken).

## Vollständig bleiben

`app/handbook/coverage.json` ordnet alles Sichtbare einem Abschnitt zu oder nennt den Grund,
warum es fehlt: jeden Knopf, jedes Feld, jeden Befehl und Menüpunkt (`controls`, von Hand), jede
Datei mit Texten (`sources`, von Hand) und jeden Text (`texts`, per Skript).
`tests/test_handbook_coverage.py` schlägt an, wenn etwas Neues keinen Platz hat.

    venv/bin/python scripts/handbook.py place           neuen Texten einen Platz geben
    venv/bin/python scripts/handbook.py ask "<Frage>"   zeigt, was eine Frage findet

## Die Suche

`handbook.search` kommt ohne Modell aus: Wörter mit Gewicht nach Fundort und Seltenheit,
Wortteile, Tippfehler, und Texte der App, die fast ganz in der Frage stehen (Fehlermeldungen).
Sie liefert höchstens drei Abschnitte und die Titel weiterer, sagt bei schwachen Treffern,
dass sie schwach sind, und nennt sonst ehrlich nichts samt allen Titeln. Ein Titel als Frage bringt genau
seinen Abschnitt.

`tests/fixtures/handbook_questions.json` misst sie: 340 Fragen, geschrieben von jemandem, der
nur die Titel kannte. Neue Fragen ebenso entstehen lassen, nie passend zum Text, und die Wörter
eines Abschnitts nie aus dem Fragensatz `third` nehmen: Er zeigt nur dann etwas, wenn er unbekannt bleibt.
