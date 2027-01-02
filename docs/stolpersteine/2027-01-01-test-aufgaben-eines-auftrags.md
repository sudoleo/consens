# Die Prüfung zusammengehöriger Aufgaben scheitert unter Last

- Status: neu
- Bereich: Tests
- Bremse: mittel

**Passiert:** Bei der Prüfung der geänderten Dateien scheiterte ein zuvor grüner Test zur Zuordnung von Aufgaben. Der Rechner war stark ausgelastet.

**Belege:** Am 01.01.2027 meldete der Testlauf „✖ the tasks of one order stand together, those that a result brought included (16153.787958ms)“ in `tests/connect/coordinate.test.mjs:761`. Ein Zusammenhang mit der Last wird vermutet.

**Vorschlag:** Die Reihenfolge zwischen dem Eintreffen einer Antwort und der nächsten Frage im Test überprüfen.

In Zeile 770 endete das Warten mit „Error: waited in vain“. Im selben Lauf erhielt `tests/connect/twin.test.mjs:860` beim Fortsetzen nach einem Abbruch „accepted“ statt „final“. Beide Tests bestanden einzeln nacheinander mit unveränderten Zeitgrenzen.
In einem weiteren Lauf bestanden beide. Unter hoher Last fehlte in `tests/connect/behind.test.mjs:206` die erwartete zweite Zeile „Built.“.
Auch die Versionsabfrage im unveränderten Test `tests/test_agent_workspace.py:1900` blieb unter Last einmal leer.
