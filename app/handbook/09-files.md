# Files, pictures and speaking
Attach files and photos, get documents and pictures made, look at them, and dictate.

## Attach files {#attach-files}
words: upload, PDF, Word, docx, CSV, Excel, xlsx, Text, attachment, Datei hochladen, anhängen, Dokument, Anhang, drag and drop, reinziehen, Foto, Bild, paste, einfügen, screenshot, Foto schicken, Dokument schicken, PDF lesen lassen, Bild 1, Image 1, Bild im Text nennen, welches Bild, Nummer am Bild, refer to a picture, which picture, send a photo, upload a document, Datei rein, wo lade ich hoch, Büroklammer, paperclip, how do I add a file, Rechnung hochladen, Vertrag prüfen lassen, Datei mitschicken
(+) at the message field → [[Files]], on a phone also [[Photos]] and [[Camera]]; or drag a file into the window, or paste a screenshot. Types: PDF, Word (.docx), TXT, MD, CSV, PNG, JPG, WebP.

Up to {{ files_per_message }} files per message, {{ file_mb }} MB each; photos may have up to {{ picture_mb }} MB, the page makes them smaller. Pictures added to comments on selected passages count toward the same limit. Scroll the row sideways to see every file. If you choose too many at once, the first ones that fit stay in the field. Send the remaining files in another message.

Each picture has a number on its thumbnail, and a mark such as "[Image 1]" appears in the text at the cursor. Move or repeat it to say which picture you mean; the models know it by that name.

Even with a full message, the agent can open pictures and scanned PDFs already in this chat if the model supports them. It keeps up to {{ files_per_message }} additional visual files open at once.

An Excel file: save it as CSV or PDF first. Audio and video cannot be attached.

## A file is not accepted {#file-rejected}
words: too large, not supported, upload failed, zu groß, nicht unterstützt, Hochladen geht nicht, error file, could not be read, partly readable, empty, leer, scan, zip, passwortgeschützt, limit exceeded, Datei geht nicht, nimmt meine Datei nicht, file too big, zu große Datei, won't accept my PDF, Format geht nicht, HEIC, Video hochladen, kann das PDF nicht lesen, unreadable
- Too large ({{ file_mb }} MB per file): split it, or save the needed pages.
- If the page cannot shrink a photo enough, save a smaller copy of at most {{ file_mb }} MB and attach it again.
- Type not supported: save it as PDF, .docx, CSV or a picture.
- [[This file couldn’t be uploaded. Try again.]]: connection; try again.
- Only partly readable: usually a scan or a very long PDF. Take photos of the pages or paste the text.
- In [[Compare]], all files together may have {{ compare_file_mb }} MB after the browser reduces the pictures. If they exceed that limit, they stay in the field. Remove a file or switch back to a chat.
- [[Too many uploads in a short time. Please wait a few minutes.]]: just that.
- Storage of the account full: see the limits below, or remove old files in their chats.

## How long files are kept and how many fit {#file-storage}
words: storage, retention, quota, Speicherplatz, wie lange gespeichert, gelöscht nach, expires, abgelaufen, Datei weg, file gone, 30 Tage, no longer available, wie lange bleiben meine Dateien, how long are uploads kept, bleibt mein Vertrag gespeichert, uploaded files stay, wann werden Dateien gelöscht, Datei nicht mehr da, file expired, Aufbewahrung
needs: files
Files of a chat, attached or made by the agent, are kept {{ file_days }} days; after that the chat still shows the name. Download what is needed longer. An account can hold {% if tier == "free" %}{{ free_files }} attached files or {{ free_files_mb }} MB{% else %}{{ paid_files }} attached files or {{ paid_files_mb }} MB{% endif %} at a time (Free {{ free_files }}, Plus and Pro {{ paid_files }}). Removing files or deleting their chat makes room.

In [[Compare]] only the name of an attached file is kept, not the file.

## Files the agent makes {#made-files}
words: create document, export PDF, Word erstellen, Excel erstellen, Präsentation, PowerPoint, Tabelle erzeugen, download result, website bauen, HTML, Dokument erstellen, generate file, game, Spiel, mach mir ein PDF, als Word-Datei, make a spreadsheet, Brief als Dokument, Excel-Tabelle erstellen, slides for a talk, Datei bekommen, Lebenslauf als PDF, resume, website erstellen, give me a file, presentation
Just ask: a PDF or Word document, and with the workspace also Excel files, slides, a web page or a small game. The result stands under the answer with [[Download]] and a preview. Asking for a change makes a new version. Older versions can still be opened. If you remove the newest document version, the agent can continue from the latest complete version left. The removed number stays unused.

With four or more files in the list, tap [[Files]] below the answer to see their names and open or download each one. Pictures and web pages still appear in the answer.

A web page made by the agent runs right under the answer, without access to the network. For something bigger that really runs, the agent uses the workspace.

## Look at a file beside the chat {#file-preview}
words: viewer, open file, preview, Vorschau, ansehen, öffnen, slides, Folien, präsentieren, Vollbild, zoom, no preview, present, Datei ansehen, ohne herunterzuladen, open the PDF, sieht komisch aus, größer ansehen, look at the file, Datei öffnet nicht, neben dem Chat, copy the text of a file, Inhalt kopieren, Code kopieren
Tap a file: PDF, Word, Excel, slides, text, code and pictures open beside the chat, with zoom, full screen, and [[Present]] for slides. Some layouts are shown as text only; the download has everything. [[There is no preview of this file. Download it to open it.]] means what it says.

On a computer [[Copy the content]] at the top copies the whole text of a text, code, Markdown or CSV file.

Long files show only their beginning; the download and the copy are complete.

## Remove a file {#remove-file}
words: delete file, Datei löschen, entfernen, attachment remove, aus Chat entfernen, falsche Datei angehängt, wrong file, Anhang wieder raus, Datei zurücknehmen, take the file out
In the file's menu: [[Remove from chat]]. The agent can no longer use it there. It cannot be brought back; attach it again if needed. Files that are not sent yet have an × above the message field.

## Let a picture be made or changed {#make-pictures}
words: image generation, generate image, Bild erstellen, Bild erzeugen, malen, zeichnen, KI-Bild, edit photo, Foto bearbeiten, Hintergrund ändern, logo, DALL-E, picture, illustration, bearbeiten, mal mir ein Bild, draw me, Logo entwerfen, Foto verändern, remove the background, person entfernen, picture of a, kannst du Bilder machen, Geburtstagskarte, poster, Einladung gestalten, create an image, photo editing, draw
needs: pictures
Ask for it: “draw …”, “make a picture of …”, or attach a photo and say what should change. The picture stands above the text, marked as made with AI, with [[Change]], [[Download]], share and remove. Up to {{ pictures_per_message }} pictures per message; they use the daily allowance.

[[The image provider declined this picture]]: the provider's own rules; describe it differently. Not available in chats with Google data, scheduled runs and side questions.

## Pictures from the web in an answer {#web-pictures}
words: photos, image search, Bildersuche, zeig mir ein Bild, Fotos zeigen, show picture, pictures of, Abbildungen, zeig mir wie das aussieht, show me what it looks like, echte Fotos, Bild von, real photos, wie sieht das aus, Bild lädt nicht
Ask to be shown something and the agent looks for pictures on the web and puts them into the answer, with their source. If a picture does not load, check the connection and reload; after {{ file_days }} days it is gone. Not in chats with Google data. Tap a picture to enlarge it. In a gallery, the whole picture fits on screen whether you open it directly or page through. Double-click or double-tap to zoom in or out.

## Draw on or point at a picture {#mark-picture}
words: annotate, arrow, Pfeil, markieren im Bild, beschriften, label, zeigen, circle, einzeichnen, markup, im Foto zeigen was ich meine, point at something in a photo, Pfeil ins Bild, einkreisen, draw on the photo, Stelle im Bild zeigen, Screenshot markieren
Tap a picture that is in the message field and not sent yet, then choose [[Arrow]] (drag towards the spot, or tap to point) or [[Text]] (tap where the label goes and write). [[Undo]] takes the last mark back. The marked picture goes with the next message; [[Original]] saves it without the marks. A made picture gets into the field with [[Change]], another picture of the chat with [[Add to chat]].

## Dictate instead of typing {#dictation}
words: voice, microphone, speech, Mikrofon, Spracheingabe, sprechen, diktieren, einsprechen, Aufnahme, record, transcribe, voice input, talk, Sprachnachricht, sagen statt tippen, reden statt schreiben, nicht tippen können, kann schlecht tippen, speak instead of typing, talk to it, per Sprache, ansprechen, einsprechen, Hände frei, Sprachsteuerung, voice message, sprechen, with my voice, Mikro
needs: dictation
The microphone at the message field. The first time, the app explains where the recording goes and asks for permission. Then speak, and either stop and send, or tap the pencil to edit the text first, or × to discard. On a project page, stop and send opens the project chat or starts a chat in that project. In a new project the first message creates the project. If sending is blocked after transcription, the text stays in the field. A preview beside the chat leaves the microphone on. Switching chats or opening a page such as Usage ends the recording and discards the audio.

One recording is up to {{ dictation_seconds }} seconds, {{ dictation_minutes }} minutes a day per account. At that limit the text goes into the field and is not sent; with [[Send after a pause]] on, the recording waits until one sends, edits or discards it. Several recordings can follow each other. With the app set to German it expects German; otherwise the language is recognised by itself. It is dictation, not a spoken conversation; for hearing an answer there is [[Read aloud]] (see copy, download or read aloud).

## Send after a pause while dictating {#dictation-auto-send}
words: automatically send, hands-free, automatisch senden, Pause, Freisprechen, silence, dictate on launch, beim Start diktieren, 1.6 seconds, schickt zu früh ab, sendet mitten im Reden, sends before I'm done, wenn ich kurz überlege, Sprechpause, cuts me off, schickt von selbst, bin noch nicht fertig mit Reden, sends too early
needs: dictation
[[Settings]] → [[Account]] → [[Send after a pause]]: after about 1.6 seconds of silence the recording is written down and sent. Only when the field was empty, and only on this device. A pause for thinking or another voice can also send. × cancels, the pencil stops it for editing. If the browser cannot notice pauses, consens says so: tap [[Stop & send]] at the end.

[[Dictate on launch]] (iPhone app) starts the microphone when the app is started anew with an empty chat, not when switching back to it.

## Dictation does not work {#dictation-problems}
words: microphone blocked, Mikrofon geht nicht, no speech detected, nichts erkannt, not allowed, permission denied, falscher Text, transcription failed, daily limit, Spracheingabe funktioniert nicht, Mikro geht nicht, hört mich nicht, can't hear me, versteht mich falsch, versteht mich nicht, falsch verstanden, microphone does not work, nimmt nicht auf, recording failed, nichts gehört
needs: dictation
- [[Allow microphone access in your browser or device settings to dictate.]]: allow the microphone for consens.io (browser: lock icon at the address; iPhone: Settings → consens).
- [[Transcription failed]]: [[Try again]] sends the same recording once more; it is offered for a minute. [[Too many recordings. Wait a moment and try again.]] means just that.
- [[No speech detected. Check your microphone and try again.]]: often another microphone is selected, or it is muted.
- [[Daily dictation limit reached. Try again tomorrow.]]: {{ dictation_minutes }} minutes a day.
- [[Couldn’t transcribe your recording. Your draft is unchanged.]]: try again.
- To take the permission back: [[Settings]] → [[Account]] → [[Withdraw permission]].
