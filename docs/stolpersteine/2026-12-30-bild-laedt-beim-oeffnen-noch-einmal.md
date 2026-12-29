# Ein einzelnes Bild lädt beim Öffnen noch einmal, obwohl es schon im Chat steht

- Status: neu
- Bereich: Chat, Connect
- Bremse: mittel

**Passiert:** Ein Klick auf ein Bild in der Antwort zeigt teils 5 bis 10 Sekunden
„Vorschau wird geladen…“ in einem leeren Fenster. Erwartet: Das Bild, das im Chat
schon zu sehen ist, steht sofort groß da.

**Belege:** 30.12.2026, vom Nutzer gemeldet, Dauer nicht nachgemessen.
`static/js/attachment-viewer.js`: `showGalleryPicture` zeigt sofort die Fassung
aus dem Chat (`pictureOnPage`), greift aber erst ab zwei Bildern
(`showGalleryPlace`, `items.length > 1`). Ein einzelnes geht durch
`showStoredAttachment`, das erst `openFile` abwartet. Bei Chats auf dem eigenen
Computer ist das dieselbe Datei wie im Chat: In `connect/` wertet nichts
`preview=1` aus. Sie geht vom Computer über den Server, höchstens 256 KB auf
einmal (`app/services/connect_hub.py`, `WINDOW_BYTES`).

**Vorschlag:** Auch ein einzelnes Bild über den Weg der Galerie öffnen.
