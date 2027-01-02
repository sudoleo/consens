import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import path from "node:path";

/** What the user reads in the terminal, German or English by the system's language. */
export function language(env = process.env) {
  const set = env.LC_ALL || env.LC_MESSAGES || env.LANG || "";
  return /^de/i.test(/^(C|POSIX)?(\.|$)/.test(set) ? systemLanguage() : set) ? "de" : "en";
}

let known;
/** Node takes a Mac's language from the environment only, where a service and many terminals have none. */
function systemLanguage() {
  if (known === undefined) {
    const { stdout } = process.platform === "darwin" ? spawnSync("/usr/bin/defaults", ["read", "-g", "AppleLanguages"], { encoding: "utf8", timeout: 3000 }) : {};
    known = /"?([a-z]{2,3}[-\w]*)"?/i.exec(stdout || "")?.[1] || Intl.DateTimeFormat().resolvedOptions().locale;
  }
  return known;
}

/**
 * How a file is called wherever a name of it is shown, written down or
 * compared: relative to the chat's folder, with "/" on every system. One
 * outside is never mistaken for a file in it, and where it lies stays here.
 */
export function shownPath(folder, file, paths = path, working) {
  if (typeof file !== "string") return "";
  // A program opened before work_in_folder still resolves relative paths from its original directory.
  const relative = slashed(paths.relative(working?.() || folder, paths.resolve(folder, file)), paths);
  return relative === ".." || relative.startsWith("../") || paths.isAbsolute(relative) ? `…/${paths.basename(file)}` : relative;
}

/** On a Mac a name can hold a backslash of its own. */
export const slashed = (name, paths = path) => (paths.sep === "\\" ? name.replaceAll("\\", "/") : name);

/** `max…k@g…l.com`: enough to tell one's own accounts apart, too little for a log or a stranger. */
export function maskAccount(address) {
  const [, name, host, ending] = /^([^@\s]+)@([^@\s]+)\.([^@.\s]+)$/.exec(address || "") || [];
  if (!name) return "";
  // Of a short name one letter, or little would be left to guess.
  const short = (word, start) => `${word.slice(0, start)}…${word.length < 3 ? "" : word.at(-1)}`;
  return `${short(name, name.length > 7 ? 3 : 1)}@${short(host, 1)}.${ending}`;
}

/** Tells two accounts apart whose masked addresses look the same. Stays on this computer. */
export const accountKey = (address) => (address ? createHash("sha256").update(String(address).trim().toLowerCase()).digest("hex").slice(0, 16) : "");

/** Under an answer whose results are too large, or too many, to be offered there. */
export function keptFiles(names, folder, lang = language()) {
  const code = (value) => `\`${value.replace(/[`\r\n]/g, " ")}\``;
  const shown = names.slice(0, 5).map(code).join(", ");
  const more = names.length - 5;
  if (lang === "de") {
    const files = more > 0 ? `${shown} und ${more} weitere Dateien` : shown;
    return `${files} ${names.length === 1 ? "liegt" : "liegen"} auf deinem Computer im Chat-Ordner ${code(folder)}. Hier herunterladen kannst du Dateien bis 5 MB, höchstens 20 je Antwort.`;
  }
  const files = more > 0 ? `${shown} and ${more} more files` : shown;
  return `${files} ${names.length === 1 ? "is" : "are"} on your computer in the chat folder ${code(folder)}. You can download files up to 5 MB here, at most 20 per answer.`;
}

const MESSAGES = {
  "copy.branch": [
    "Dieser Chat arbeitet in einer eigenen Kopie. Was er dort ändert, ist noch nicht in deinem Projekt. Öffne „Details zum Chat“, prüfe die Änderungen und wähle „Ins Projekt übernehmen“. Dabei werden nur die Dateien übertragen. Bewahre die Kopie auf, wenn du auch die Git-Commits brauchst.",
    "This chat works in its own copy. What it changes there is not in your project yet. Open “Chat details”, review the changes and choose “Bring into the project”. Only the files are transferred. Keep the copy if you also need the Git commits.",
  ],
  "copy.answers": [
    "Mindestens eine Antwort arbeitet in einer Ordnerkopie. Wähle eine Antwort aus. Öffne „Details zum Chat“, prüfe die Änderungen und wähle „Ins Projekt übernehmen“. Dabei werden nur die Dateien übertragen.",
    "At least one answer uses a folder copy. Choose an answer. Open “Chat details”, review the changes and choose “Bring into the project”. Only the files are transferred.",
  ],
  "block.worktree": [
    "consens schützt .claude und damit auch .claude/worktrees vor Dateiänderungen. Wähle für diese Arbeit eine eigene Projektkopie oder einen freigegebenen Worktree außerhalb von .claude.",
    "consens protects .claude, including .claude/worktrees, from file edits. Use a separate project copy or an approved worktree outside .claude for this task.",
  ],
  "block.guarded": [
    "consens schützt Dateien, die Git oder die KI steuern. Lass dir die vorgeschlagene Änderung im Chat zeigen und prüfe sie selbst.",
    "consens protects files that control Git or the AI. Review the proposed change in the chat and apply it yourself if appropriate.",
  ],
  "block.file": [
    "consens konnte das Bearbeiten dieser Datei im freigegebenen Ordner nicht sicher erlauben. Wähle dort eine reguläre Datei ohne Verknüpfung.",
    "consens couldn’t verify that this file can be edited safely in the approved folder. Choose a regular file there without any links.",
  ],
  "block.read": [
    "consens erlaubt hier nur Lesezugriff. Die KI kann Dateien prüfen und Änderungen im Chat vorschlagen.",
    "consens allows only read access here. The AI can inspect files and suggest changes in the chat.",
  ],
  "block.off": [
    "In consens sind Befehle für diese Antwort ausgeschaltet. Die KI kann die verfügbaren Dateien direkt prüfen.",
    "Commands are turned off in consens for this answer. The AI can inspect available files directly.",
  ],
  "block.sandbox": [
    "consens lässt diesen Befehl nur innerhalb der geschützten Umgebung zu. Lass die KI einen Schritt wählen, der mit den Dateien im Arbeitsordner auskommt.",
    "consens only allows this command within the sandbox. Choose a step that uses the files in the working folder.",
  ],
  "block.long": [
    "consens hat den Befehl gestoppt, weil er zu lang für die vollständige Freigabeansicht ist. Die KI kann kürzere, einzeln prüfbare Schritte vorschlagen.",
    "consens blocked the command because it was too long to show in full for approval. Propose shorter steps that can each be reviewed.",
  ],
  "block.command": [
    "consens kann diese Befehlsanfrage nicht sicher zur Freigabe vorlegen. Ein einzelner, vollständig sichtbarer Befehl im Arbeitsordner ohne zusätzliche Rechte lässt sich prüfen.",
    "consens can’t safely present this command for approval. Use a single, fully visible command in the working folder without extra permissions.",
  ],
  "block.task": [
    "Ohne Full Auto sind in dieser Aufgabe Befehle gesperrt, die deine Rechte brauchen. Schalte es unter + ein und schick danach eine Nachricht. Es gilt ab der nächsten Antwort.",
    "Without Full Auto, commands that need your permissions are blocked in this task. Turn it on under + and send a message afterwards. It applies from the next reply.",
  ],
  "block.rest": [
    "Full Auto ruht gerade, weil consens vorübergehend auf einem früheren Stand läuft. Befehle, die deine Rechte brauchen, sind in dieser Aufgabe solange gesperrt. Danach gilt wieder, was du bestätigt hast.",
    "Full Auto is paused because consens is temporarily running an earlier version. Until then, commands that need your permissions are blocked in this task. Afterwards, what you confirmed applies again.",
  ],
  "block.order": [
    "Diese Antwort hast du nicht selbst gestartet, deshalb läuft sie ohne Full Auto. Befehle, die deine Rechte brauchen, sind gesperrt. Schick selbst eine Nachricht, damit es weitergeht.",
    "You didn’t start this reply yourself, so it runs without Full Auto. Commands that need your permissions are blocked. Send a message yourself to continue.",
  ],
  "block.project": [
    "Der Projektchat führt Befehle nur in einer geschützten Umgebung aus, auch mit Full Auto. Lass ihn für diesen Schritt eine Aufgabe starten.",
    "The project chat only runs commands in a sandbox, even with Full Auto. Have it start a task for this step.",
  ],
  "picture.outside": [
    "Dieser Bildpfad liegt außerhalb der für diesen Chat freigegebenen Ordner. Du kannst ein unbedenkliches Bild direkt im Chat anhängen.",
    "This image path is outside the folders approved for this chat. You can attach a safe image directly in the chat.",
  ],
  "picture.protected": [
    "consens zeigt dieses Bild nicht, weil der Pfad geschützt ist. Ordner wie .claude und .git können Zugangsdaten oder Einstellungen enthalten. Du kannst ein unbedenkliches Bild direkt im Chat anhängen.",
    "consens can’t show this image from a protected path. Folders such as .claude and .git can contain credentials or settings. You can attach a safe image directly in the chat.",
  ],
  "question.recommended": ["empfohlen", "recommended"],
  "balance.go_on": ["Das Abo davor ist aufgebraucht, du machst hier weiter. Mach dort weiter, wo die Arbeit steht.", "The plan before is used up and you take over here. Continue where the work stands."],
  "later.go_on": ["Das Limit ist wieder frei. Mach weiter.", "The limit is free again. Continue."],
  "pair.code": ["Code von consens.io: ", "Code from consens.io: "],
  "pair.code_form": ["Der Code hat zehn Zeichen, zum Beispiel K7QXM-3PRTA.", "The code has ten characters, for example K7QXM-3PRTA."],
  "pair.next": ["Weiter geht’s im Fenster „consens“.", "Continue in the “consens” window."],
  "pair.here": ["Das Fenster konnte nicht geöffnet werden. Mach hier weiter.", "The window couldn’t open. Continue here."],
  "pair.check": ["Stimmen Konto und Zahl?", "Do the account and number match?"],
  "pair.mine": ["Ist das dein Konto?", "Is this your account?"],
  "pair.change": ["Zu diesem Konto wechseln?", "Switch to this account?"],
  "pair.from": ["Bisher: {previous}", "Current: {previous}"],
  "pair.warning": ["Der Wechsel unterbricht laufende Antworten und Aufgaben. Das neue Konto kann deine Abos auf diesem Computer nutzen.", "Switching interrupts answers and tasks in progress. The new account can use your plans on this computer."],
  "pair.plans": ["Dieses Konto kann deine Abos auf diesem Computer nutzen.", "This account can use your plans on this computer."],
  "pair.for_browser": ["Browser: {name}", "Browser: {name}"],
  "pair.compare": ["Dieser Browser bleibt für den gewählten Zugriff zugelassen.", "This browser stays approved for the access you choose."],
  "pair.connect": ["Mein Konto verbinden", "Connect my account"],
  "pair.match": ["Zahl stimmt – Konto verbinden", "Numbers match – connect account"],
  "pair.replace": ["Zu diesem Konto wechseln", "Switch to this account"],
  "pair.replace_match": ["Zahl stimmt – Konto wechseln", "Numbers match – switch accounts"],
  "pair.cancel": ["Abbrechen", "Cancel"],
  "pair.limit": ["Was dürfen deine Chats?", "What can your chats do?"],
  "pair.settings": ["Du kannst den Zugriff unter Einstellungen → Verbindungen ändern.", "You can change access in Settings → Connections."],
  "pair.later": ["Danach geht es im geöffneten Tab auf consens.io weiter.", "Then continue in the open consens.io tab."],
  "pair.own": ["Neuen Ordner verwenden", "Use a new folder"],
  "pair.own_detail": ["Jeder Chat bekommt einen eigenen Ordner. Full Auto bleibt hier aus. Erlaubte Befehle können auch andere Dateien erreichen.", "Each chat gets its own folder. Full Auto is off here. Approved commands may reach other files."],
  "pair.folder": ["Deine Ordner erlauben", "Allow your folders"],
  "pair.folder_detail": ["Du wählst die Ordner auf diesem Computer aus. Manche Befehle brauchen auch dort deine Zustimmung.", "You choose folders on this computer. Some commands need your approval even there."],
  "pair.all": ["Ganzen Computer freigeben …", "Allow the whole computer…"],
  "pair.all_detail": ["Mit Full Auto darf die KI Dateien ändern und löschen, Befehle ausführen und Internetadressen aufrufen, ohne zu fragen.", "With Full Auto, the AI can change and delete files, run commands and open web addresses without asking."],
  "pair.new_account": ["Neu: {account}", "New: {account}"],
  "pair.folders": ["Schon freigegeben für „Deine Ordner“:", "Already approved for “Your folders”:"],
  "pair.kept": ["Verbunden. Falls der Browser eine neue Zeile verlangt, lade die Seite neu.", "Connected. If the browser asks for a new line, reload the page."],
  "pair.ends": ["Dabei endet auch: {what}.", "This also ends: {what}."],
  "pair.wait.answers": ["consens wartet auf eine laufende Antwort. Warte, bis sie fertig ist, oder stoppe sie im Chat deines bisherigen Kontos. Danach geht es hier von selbst weiter.", "consens is waiting for an answer in progress. Wait until it’s finished, or stop it in the chat of your current account. Setup will then continue here."],
  "pair.wait.busy": ["consens arbeitet noch. Warte, bis laufende Antworten fertig sind, oder stoppe sie. Beende laufende Projekte und schließe Browser- und Simulatoransichten neben Chats. Danach geht es hier von selbst weiter.", "consens is still working. Wait for answers in progress or stop them. Stop running projects and close browser and simulator views beside chats. Setup will then continue here."],
  "pair.wait.updating": ["consens wird aktualisiert. Danach geht es hier von selbst weiter.", "consens is updating. Setup will then continue here."],
  "pair.timeout.answers": ["Die Zeit ist abgelaufen, weil noch eine laufende Antwort zu Ende gehen musste. Warte, bis sie fertig ist, oder stoppe sie im Chat deines bisherigen Kontos. Hol dir dann auf consens.io eine neue Zeile.", "Time ran out while an answer was still in progress. Wait until it’s finished, or stop it in the chat of your current account. Then get a new line on consens.io."],
  "pair.timeout.busy": ["Die Zeit ist abgelaufen, weil consens noch gearbeitet hat. Warte, bis laufende Antworten fertig sind, oder stoppe sie. Beende laufende Projekte und schließe Browser- und Simulatoransichten neben Chats. Hol dir dann auf consens.io eine neue Zeile.", "Time ran out while consens was still working. Wait for answers in progress or stop them. Stop running projects and close browser and simulator views beside chats. Then get a new line on consens.io."],
  "pair.timeout.updating": ["Die Zeit ist abgelaufen, während consens aktualisiert wurde. Warte einen Moment und hol dir dann auf consens.io eine neue Zeile.", "Time ran out while consens was updating. Wait a moment, then get a new line on consens.io."],
  "pair.stopped": ["consens läuft auf diesem Computer gerade nicht, und die letzte Aktualisierung wurde zurückgenommen. Starte es mit: {command} repair\nDanach kannst du im bisherigen Konto weiterarbeiten. Versuche den Kontowechsel später noch einmal.", "consens isn’t running on this computer, and its last update was undone. Start it with: {command} repair\nYou can then keep working in your current account. Try switching accounts again later."],
  "pair.deferred": ["Du kannst im bisherigen Konto weiterarbeiten. Versuche den Kontowechsel später erneut.", "You can keep working in your current account. Try switching accounts again later."],
  "pair.update": ["Das bisherige Konto bleibt verbunden. Folge der Anleitung zur Aktualisierung auf consens.io.", "Your current account stays connected. Follow the update instructions on consens.io."],
  "pair.offline": ["Prüfe deine Internetverbindung und versuche es auf consens.io noch einmal.", "Check your internet connection and try again on consens.io."],
  "pair.repair_failed": ["Prüfe, ob consens automatisch starten darf. Öffne dazu die Hilfe auf consens.io.", "Check whether consens is allowed to start automatically. Open Help on consens.io."],
  "pair.unavailable": ["Der Computer ist nicht erreichbar. Hol dir auf consens.io eine neue Zeile.", "This computer is unavailable. Get a new line on consens.io."],
  "pair.restrict_title": ["Zugriff auf „{level}“ einschränken?", "Restrict access to “{level}”?"],
  "pair.restrict_text": ["Wenn du den Zugriff einschränkst, werden laufende Antworten mit mehr Zugriff beendet.", "Restricting access will stop running replies that need more access."],
  "pair.restrict": ["Zugriff einschränken", "Restrict access"],
  "pair.interrupt": ["Laufende Antworten mit mehr Zugriff werden beendet.", "Running replies that need more access will stop."],
  "pair.current": ["Derzeit: {level}", "Currently: {level}"],
  "pair.auto": ["Full Auto für deine Ordner einschalten …", "Turn on Full Auto for your folders…"],
  "pair.auto_detail": ["Befehle können auch außerhalb deiner Ordner ohne Rückfrage auf Dateien zugreifen.", "Commands can access files outside your folders without asking."],
  "pair.auto_name": ["Full Auto", "Full Auto"],
  "pair.turn_on": ["Full Auto einschalten", "Turn on Full Auto"],
  "pair.turn_off": ["Full Auto ausschalten", "Turn off Full Auto"],
  "pair.turn_off_detail": ["Deine freigegebenen Ordner bleiben erhalten.", "Keep the folders you’ve allowed."],
  "pair.auto_title": ["Full Auto für deine Ordner einschalten?", "Turn on Full Auto for your folders?"],
  "pair.auto_text": ["Die KI darf auch außerhalb deiner Ordner mit deinen Rechten Dateien lesen, ändern und löschen, Befehle ausführen und Daten ins Internet senden, ohne zu fragen. Das gilt als Vorgabe für Chats und geplante Aufgaben auf diesem Computer. Besondere Schutzregeln bleiben bestehen.", "The AI can use your permissions to read, change and delete files even outside your folders, run commands and send data over the internet without asking. This is the default for chats and scheduled tasks on this computer. Additional safeguards still apply."],
  "pair.full": ["Vollzugriff erlauben?", "Allow full access?"],
  "pair.full_text": ["Die KI darf mit deinen Rechten Dateien lesen, ändern und löschen, Befehle ausführen und Daten ins Internet senden, ohne zu fragen. Das gilt als Vorgabe für Chats und geplante Aufgaben auf diesem Computer. Besondere Schutzregeln bleiben bestehen.", "The AI can use your permissions to read, change and delete files, run commands and send data over the internet without asking. This is the default for chats and scheduled tasks on this computer. Additional safeguards still apply."],
  "pair.switch": [
    "Bisher: {previous}\nNeu: {account}\nDer Wechsel unterbricht laufende Antworten und Aufgaben. Deine Chats bleiben gespeichert. Konto wechseln? (j/n, Enter = nein) ",
    "Current: {previous}\nNew: {account}\nSwitching interrupts running answers and tasks. Your chats stay saved. Switch accounts? (y/n, Enter = no) ",
  ],
  "pair.other": [
    "Dieser Computer ist im Moment mit {account} verbunden. Diese Verbindung wird ersetzt, die Chats bleiben gespeichert.",
    "This computer is currently connected to {account}. That connection will be replaced, its chats stay stored.",
  ],
  "pair.confirm": [
    "{account} kann deine Abos hier nutzen. Dein Konto verbinden? (j/n) ",
    "{account} can use your plans here. Is this your account? Connect? (y/n) ",
  ],
  "pair.browser": [
    "{name} · {number}\nGleiche Zahl auf consens.io? Browser erlauben? (j/n, Enter = nein) ",
    "{name} · {number}\nSame number on consens.io? Allow this browser? (y/n, Enter = no) ",
  ],
  "pair.browser_no": [
    "Der Browser wurde nicht freigegeben. Hol dir auf consens.io eine neue Zeile und vergleiche die Zahlen noch einmal.",
    "The browser wasn’t approved. Get a new line on consens.io and compare the numbers again.",
  ],
  "pair.window": ["Bestätige die Verbindung jetzt in der consens-App auf diesem Computer.", "Now confirm the connection in the consens app on this computer."],
  "pair.busy": ["In der consens-App ist schon eine Verbindung offen. Schließ sie dort erst ab.", "A connection is already being set up in the consens app. Finish it there first."],
  "pair.cancelled": ["Verbindungsversuch abgebrochen. Hol dir auf consens.io unter Einstellungen → Verbindungen eine neue Zeile.", "Connection cancelled. Get a new line on consens.io under Settings → Connections."],
  "pair.declined": ["Nicht verbunden. Melde dich auf consens.io mit dem richtigen Konto an und hol dir eine neue Zeile unter Einstellungen → Verbindungen.", "Not connected. Sign in to the right account on consens.io and get a new line under Settings → Connections."],
  "pair.no_terminal": [
    "Hol dir auf consens.io eine neue Zeile und füge sie in ein Terminal ein, in dem du antworten kannst.",
    "Get a new line on consens.io and paste it into a terminal where you can answer.",
  ],
  "pair.still": ["Dieser Computer bleibt mit {account} verbunden.", "This computer stays connected to {account}."],
  "pair.foreground": [
    "Der Hintergrundstart wurde nicht bestätigt. Connect startet jetzt in diesem Fenster. Lass es vorerst offen.",
    "Background startup wasn’t confirmed. Connect will run in this window. Keep it open for now.",
  ],
  "pair.running": [
    "Verbunden. Lass dieses Fenster offen und mach auf consens.io weiter.",
    "Connected. Leave this window open and continue on consens.io.",
  ],
  "pair.failed": [
    "Connect läuft in diesem Fenster nicht mehr. Repariere den Hintergrundstart im Terminal mit {command} repair",
    "Connect is no longer running in this window. To repair background startup, run {command} repair",
  ],
  "pair.done": ["Fertig. Du kannst dieses Fenster schließen und im Browser weitermachen.", "Done. You can close this window and continue in your browser."],
  "pair.waiting": [
    "Der Computer ist angemeldet, erreicht consens.io aber noch nicht. Er versucht es von selbst weiter.",
    "The computer is registered but cannot reach consens.io yet. It keeps trying by itself.",
  ],
  "pair.no_service": [
    "Der automatische Start ließ sich hier nicht einrichten. Solange dieses Fenster offen bleiben kann, geht es so: {command} run",
    "Starting automatically could not be set up here. While this window can stay open, this works: {command} run",
  ],
  "repair.done": ["Der Hintergrundstart ist eingerichtet. Mach auf consens.io weiter.", "Background startup is set up. Continue on consens.io."],
  "repair.missing": ["Installiere Connect über Einstellungen → Verbindungen auf consens.io erneut.", "Reinstall Connect from Settings → Connections on consens.io."],
  "repair.not_running": ["Connect läuft nicht. Melde dich am Computer ab und wieder an.", "Connect isn’t running. Sign out of your computer and back in."],
  "repair.failed": ["Der Hintergrundstart konnte nicht repariert werden. Prüfe deine Installation mit consens-connect doctor.", "Background startup couldn’t be repaired. Check the installation with consens-connect doctor."],
  "error.expired_code": [
    "Der Code ist abgelaufen. Hol dir auf consens.io eine neue Zeile.",
    "This code has expired. Get a new line on consens.io.",
  ],
  "error.used_code": [
    "Diese Zeile wurde schon verwendet. Prüfe unter Einstellungen → Verbindungen, ob der Computer verbunden ist.",
    "This line has already been used. Check Settings → Connections for this computer.",
  ],
  "error.replaced_code": [
    "Eine neuere Verbindung hat diesen Code ersetzt. Nutze die neueste Zeile auf consens.io.",
    "A newer connection replaced this code. Use the latest line on consens.io.",
  ],
  "error.invalid_code": [
    "Dieser Code gilt nicht mehr. Hol dir auf consens.io einen neuen.",
    "This code is no longer valid. Get a new one on consens.io.",
  ],
  "error.too_many_computers": [
    "Mit deinem Konto sind schon fünf Computer verbunden. Trenne in den Einstellungen auf consens.io einen davon.",
    "Five computers are already connected to your account. Disconnect one of them in the settings on consens.io.",
  ],
  "error.rate_limited": ["Das waren zu viele Versuche. Warte eine Minute und versuche es noch einmal.", "Too many attempts. Wait a minute and try again."],
  "error.network": ["consens.io ist gerade nicht zu erreichen. Prüfe die Internetverbindung und versuche es noch einmal.", "consens.io cannot be reached right now. Check the internet connection and try again."],
  "error.disk_full": [
    "Auf diesem Computer ist kein Platz mehr. Mach etwas Platz frei und versuche es noch einmal.",
    "There is no space left on this computer. Free up some space and try again.",
  ],
  "error.not_writable": [
    "consens kann die Verbindung nicht speichern. Prüfe die Schreibrechte für den Ordner .consens in deinem Benutzerordner.",
    "consens can’t save the connection. Check write permissions for the .consens folder in your home folder.",
  ],
  "unpaired": ["Dieser Computer ist mit keinem consens-Konto verbunden.", "This computer is not connected to a consens account."],
  "stopped": ["Das Programm läuft gerade nicht. Starten: {command} run", "The program is not running. Start it: {command} run"],
  "already": ["Das Programm läuft schon.", "The program is already running."],
  "status.pending": ["Installation des Updates noch offen. Connect versucht es erneut.", "Update installation is pending. Connect will retry."],
  "status.failed": ["Updateprüfung fehlgeschlagen ({at}).", "Update check failed ({at})."],
  "status.confirmed": ["Letzte erfolgreiche Prüfung am {at} ergab Version {version}.", "Last successful check at {at} found version {version}."],
  "status.waits": ["Update auf {version} wartet auf: {what}.", "The update to {version} waits for: {what}."],
  "status.waits.answers": ["laufende Antworten ({count})", "running answers ({count})"],
  "status.waits.projects": ["laufende Projekte ({names})", "running projects ({names})"],
  "status.waits.viewing": ["ein offenes Browser- oder Simulatorfenster neben einem Chat", "an open browser or simulator beside a chat"],
  "status.waits.other": ["einen kurzen Vorgang im Hintergrund", "a short task in the background"],
  "status.online": ["Verbunden mit {account}.", "Connected to {account}."],
  "status.offline": ["Eingerichtet für {account}, im Moment ohne Verbindung zu consens.io.", "Set up for {account}, currently without a connection to consens.io."],
  "status.stopping": ["Die Bestätigung für einen Stopp bei consens.io steht noch aus.", "A stop request is still awaiting confirmation from consens.io."],
  "status.revoked": [
    "Dieser Computer wurde auf consens.io getrennt und muss neu verbunden werden. Den Code dafür bekommst du dort in den Einstellungen.",
    "This computer was disconnected on consens.io and has to be connected again. You get the code for that in the settings there.",
  ],
  "status.disabled": ["consens.io hat eigene Abos für dieses Konto gerade abgeschaltet. Der Computer versucht es alle zehn Minuten wieder.", "consens.io has currently turned off own plans for this account. The computer tries again every ten minutes."],
  "model.unknown": ["{name} (Version unbekannt)", "{name} (version unknown)"],
  "state.absent.claude": [
    "Claude: Claude Code ist nicht installiert. Anleitung: https://code.claude.com/docs/en/setup",
    "Claude: Claude Code is not installed. Instructions: https://code.claude.com/docs/en/setup",
  ],
  "state.absent.chatgpt": ["ChatGPT: nicht angemeldet. Anmelden: {command} login", "ChatGPT: not signed in. Sign in: {command} login"],
  "state.signed_out.claude": [
    "Claude: kein Claude-Abo angemeldet. Anmelden: {login}",
    "Claude: no Claude plan signed in. Sign in: {login}",
  ],
  "state.signed_out.chatgpt": ["ChatGPT: nicht angemeldet. Anmelden: {command} login", "ChatGPT: not signed in. Sign in: {command} login"],
  "state.absent.gemini": [
    "Gemini: Googles Programm agy ist nicht installiert. Anleitung: https://antigravity.google/docs/cli/getting-started",
    "Gemini: Google's program agy is not installed. Instructions: https://antigravity.google/docs/cli/getting-started",
  ],
  "state.account_unnamed.gemini": [
    "Gemini: Googles Programm agy sagt nicht, welches Konto angemeldet ist. Einmal ab- und wieder anmelden: agy logout, dann agy login",
    "Gemini: Google's program agy does not say which account is signed in. Sign out and in again: agy logout, then agy login",
  ],
  "state.signed_out.gemini": ["Gemini: kein Google-Konto angemeldet. Anmelden: agy login", "Gemini: no Google account signed in. Sign in: agy login"],
  "state.ready": ["{name}: bereit{account}.", "{name}: ready{account}."],
  "state.limited": ["{name}: Das Limit deines Abos ist gerade aufgebraucht.", "{name}: your plan's limit is currently used up."],
  "state.installing": ["{name}: wird installiert.", "{name}: being installed."],
  "state.signing_in": ["{name}: Die Anmeldung im Browser läuft.", "{name}: the sign-in in the browser is open."],
  "state.error": ["{name}: antwortet gerade nicht richtig ({detail}).", "{name}: does not respond properly right now ({detail})."],
  "state.update_required": [
    "Claude Code ist zu alt. Aktualisiere es auf diesem Computer über den Weg, auf dem du es installiert hast.",
    "Claude Code is out of date. Update it on this computer using the same method you used to install it.",
  ],
  "state.update_required.gemini": ["Gemini: Googles Programm agy ist zu alt. Aktualisieren: agy update", "Gemini: Google's program agy is too old. Update it: agy update"],
  "state.not_eligible": ["{name}: Dieses Abo lässt sich hier nicht nutzen.", "{name}: this plan cannot be used here."],
  "login.first": ["Das ChatGPT-Programm von OpenAI wird geladen, etwa 150 MB.", "Downloading OpenAI's ChatGPT program, about 150 MB."],
  "login.browser": ["Im Browser öffnet sich die Anmeldung von OpenAI.", "OpenAI's sign-in opens in the browser."],
  "login.failed": ["Die Anmeldung hat nicht geklappt. Versuche es noch einmal.", "The sign-in did not work. Please try again."],
  "login.cancelled": ["Die Anmeldung wurde abgebrochen.", "The sign-in was cancelled."],
  "login.not_offered": ["ChatGPT ist für dieses Konto auf consens.io noch nicht freigeschaltet.", "ChatGPT is not available for this account on consens.io yet."],
  "logout.done": ["ChatGPT ist abgemeldet, der Zugang wurde bei OpenAI beendet.", "Signed out of ChatGPT, the access was ended at OpenAI."],
  "logout.local": [
    "ChatGPT ist auf diesem Computer abgemeldet. OpenAI war nicht zu erreichen: Beende den Zugang von consens zusätzlich in den Einstellungen von ChatGPT.",
    "Signed out of ChatGPT on this computer. OpenAI could not be reached: also end the access of consens in ChatGPT's settings.",
  ],
  "logout.claude": ["Deine Anmeldung in Claude Code bleibt, wie sie ist.", "Your sign-in in Claude Code stays as it is."],
  "logout.gemini": ["Deine Google-Anmeldung in agy bleibt auch. Abmelden: agy logout", "Your Google sign-in in agy stays as well. Sign out: agy logout"],
  "commands.on": ["{name} führt Befehle im Ordner des Chats ohne Rückfrage aus, abgeschirmt vom Rest.", "{name} runs commands in the chat's folder without asking, isolated from the rest."],
  "commands.asks": ["{name} fragt im Ordner des Chats vor jedem Befehl, der mehr als liest.", "{name} asks in the chat's folder before each command that does more than read."],
  "commands.off": ["{name} führt keine Befehle aus.", "{name} does not run commands."],
  "commands.warn": [
    "ChatGPT-Befehle können auf dem Mac die Umgebungsvariablen deiner anderen Programme lesen. Liegen dort Schlüssel, kann eine Antwort sie sehen. Trotzdem ohne Rückfrage ausführen? (j/n) ",
    "On a Mac, ChatGPT's commands can read the environment variables of your other programs. If keys are kept there, an answer can see them. Run them without asking anyway? (y/n) ",
  ],
  "commands.window": ["Ob Befehle laufen dürfen, bestätigst du in der consens-App auf diesem Computer.", "Confirm in the consens app on this computer whether commands may run."],
  "commands.next": ["Das gilt ab der nächsten Frage.", "This applies from the next question on."],
  "commands.usage": ["So geht es: {command} commands on|off [{plans}]", "Usage: {command} commands on|off [{plans}]"],
  "level.all": ["Ganzer Computer", "Whole computer"],
  "level.folder": ["Deine Ordner", "Your folders"],
  "level.own": ["Neuer Ordner", "New folder"],
  "level.none": ["Neuer Ordner (noch nichts ausgewählt)", "New folder (nothing chosen yet)"],
  "access.first": [
    `Was dürfen deine Chats?
  1  Ganzer Computer – Full Auto als Vorgabe für Befehle und Internetadressen
  2  Deine Ordner – manche Befehle brauchen deine Zustimmung
  3  Neuer Ordner – Jeder Chat bekommt einen eigenen Ordner. Full Auto bleibt hier aus. Erlaubte Befehle können auch andere Dateien erreichen.
1, 2 oder 3 (Enter = 3): `,
    `What can your chats do?
  1  Whole computer – Full Auto by default for commands and web addresses
  2  Your folders – some commands need your approval
  3  New folder – Each chat gets its own folder. Full Auto is off here. Approved commands may reach other files.
1, 2 or 3 (Enter = 3): `,
  ],
  "access.confirm_all": [
    "Die KI darf mit deinen Rechten Dateien lesen, ändern und löschen, Befehle ausführen und Daten ins Internet senden, ohne zu fragen. Das gilt als Vorgabe für Chats und geplante Aufgaben auf diesem Computer. Besondere Schutzregeln bleiben bestehen. Vollzugriff erlauben? (j/n, Enter = nein) ",
    "The AI can use your permissions to read, change and delete files, run commands and send data over the internet without asking. This is the default for chats and scheduled tasks on this computer. Additional safeguards still apply. Allow full access? (y/n, Enter = no) ",
  ],
  "access.question": [
    `
  1  Ganzer Computer: Full Auto als Vorgabe für Befehle und Internetadressen.
  2  Deine Ordner: du wählst die Ordner, manche Befehle brauchen deine Zustimmung.
  3  Neuer Ordner: Jeder Chat bekommt einen eigenen Ordner. Full Auto bleibt hier aus. Erlaubte Befehle können auch andere Dateien erreichen.

1, 2 oder 3 (Enter = nichts ändern): `,
    `
  1  Whole computer: Full Auto by default for commands and web addresses.
  2  Your folders: work in folders you choose and some commands need your approval.
  3  New folder: Each chat gets its own folder. Full Auto is off here. Approved commands may reach other files.

1, 2 or 3 (Enter = change nothing): `,
  ],
  "access.now": ["So weit dürfen deine Chats auf diesem Computer: {level}.", "How far your chats may go on this computer: {level}."],
  "access.usage": ["So geht es: {command} access all|folder|own", "Usage: {command} access all|folder|own"],
  "access.unconfirmed": ["consens konnte nicht bestätigen, dass Full Auto eingeschaltet ist. Prüfe den Zugriff unter Einstellungen → Verbindungen.", "consens couldn’t confirm that Full Auto is on. Check access in Settings → Connections."],
  "access.old": ["Das laufende Programm ist älter und kennt das noch nicht. Starte es neu und versuche es noch einmal.", "The running program is older and does not know this yet. Restart it and try again."],
  "access.silent": ["Das laufende Programm antwortet gerade nicht. Versuche es gleich noch einmal.", "The running program is not answering right now. Try again in a moment."],
  "folder.none": ["Noch kein Ordner freigegeben.", "No folder shared yet."],
  "folder.remove": ["Wegnehmen: {command} folder remove <Nummer>", "Take one away: {command} folder remove <number>"],
  "folder.question": ["Ordner, in dem deine Chats arbeiten dürfen (Enter = keiner): ", "Folder your chats may work in (Enter = none): "],
  "folder.added": ["Freigegeben: {folder}", "Shared: {folder}"],
  "folder.hint": ["Einen Ordner freigeben: {command} folder <Pfad>", "Share a folder: {command} folder <path>"],
  "folder.level": ["Damit Chats dort arbeiten können, fehlt noch die Erlaubnis dafür: {command} access", "For chats to work there, the permission is still missing: {command} access"],
  "tools.none": ["Für Claude Code und Codex sind auf diesem Computer keine Skills oder Tools eingerichtet.", "No skills or tools are set up for Claude Code and Codex on this computer."],
  "tools.usage": ["Ein- und ausschalten: {command} tools on|off <Nummer>", "Turn on and off: {command} tools on|off <number>"],
  "tools.level": ["Skills und Tools gelten nur für Chats, die am ganzen Computer arbeiten dürfen: {command} access", "Skills and tools are only for chats that may work on the whole computer: {command} access"],
  "tools.on": ["an ", "on "],
  "tools.off": ["aus", "off"],
  "tools.changed": ["aus (seit dem Einschalten geändert)", "off (changed since it was turned on)"],
  "tools.skill": ["Skill", "Skill"],
  "tools.server": ["Tools (MCP)", "Tools (MCP)"],
  "tools.only": ["nur mit {name}", "only with {name}"],
  "tools.ask_skill": [
    "\n{name}  ({origin})\n\n{text}\n\nIst der Skill an, folgen deine Chats am ganzen Computer seiner Anleitung, wo sie passt.",
    "\n{name}  ({origin})\n\n{text}\n\nOnce it is on, your chats on the whole computer follow its instructions where they fit.",
  ],
  "tools.ask_server": [
    "\n{name}  ({origin})\n\n{text}\n\nSind die Tools an, starten deine Chats am ganzen Computer das und nutzen sie ohne Rückfrage.",
    "\n{name}  ({origin})\n\n{text}\n\nOnce the tools are on, your chats on the whole computer start this and use them without asking.",
  ],
  "tools.given": ["Mitgegeben wird: {names}", "It is given: {names}"],
  "tools.yes": ["Einschalten? (j/n) ", "Turn on? (y/n) "],
  "tools.is_on": ["{name} ist an. Das gilt ab der nächsten Frage.", "{name} is on. This applies from the next question on."],
  "tools.is_off": ["{name} ist aus.", "{name} is off."],
  "tools.window": ["Ob {name} eingeschaltet wird, bestätigst du in der consens-App auf diesem Computer.", "Confirm in the consens app on this computer whether to turn on {name}."],
  "devices.none": ["Noch kein Gerät freigegeben.", "No device approved yet."],
  "devices.remove": ["Wegnehmen: {command} devices remove <Nummer>", "Take one away: {command} devices remove <number>"],
  "devices.waiting": ["Ein Gerät wartet auf dein Ja: {command} asks", "A device is waiting for your yes: {command} asks"],
  "person.missing": ["Diesen Ordner gibt es nicht.", "This folder does not exist."],
  "person.blocked": ["consens lässt diesen Ordner zum Schutz deiner Dateien nicht zu. Wähle den Projektordner oder einen Worktree außerhalb geschützter Ordner wie .claude und .git.", "consens cannot use this folder. To protect your files, choose the project folder or a worktree outside protected folders such as .claude and .git."],
  "person.remote": ["Ordner auf Netzlaufwerken gehen nicht. Wähl einen auf diesem Computer.", "Folders on network drives do not work. Choose one on this computer."],
  "person.over": ["Das hat sich inzwischen erledigt.", "This has been settled in the meantime."],
  "person.invalid": ["Diese Antwort passt nicht zur Frage.", "This answer does not fit the question."],
  "person.window": ["Öffne dafür die consens-App auf diesem Computer und entscheide dort.", "Open the consens app on this computer and decide there."],
  "person.disk_full": ["Auf diesem Computer ist kein Platz mehr. Mach etwas Platz frei und versuche es noch einmal.", "There is no space left on this computer. Free up some space and try again."],
  "person.failed": ["Das hat nicht geklappt. Versuche es noch einmal.", "That did not work. Please try again."],
  "person.removed": ["Weggenommen: {name}", "Taken away: {name}"],
  "computer.ask": ["Diesen Computer bedienen: Fenster sehen, klicken und tippen", "Use this computer: see the windows, click and type"],
  "computer.why": [
    "Gilt für diese Antwort. Die KI kann dann alles bedienen, was du auf diesem Computer öffnen kannst. Sobald du die Maus bewegst, hält sie an.",
    "For this answer. The AI can then use anything you can open on this computer. It holds still as soon as you move the mouse.",
  ],
  "window.access": ["Was darf consens auf diesem Mac?", "What may consens do on this Mac?"],
  "window.access_text": [
    "Ordner auswählen: Es arbeitet nur dort und fragt dich vor allem anderen.\n\nGanzer Computer: Es darf überall lesen, ändern und Befehle ausführen, ohne zu fragen.",
    "Choose a folder: it works only there and asks you before anything else.\n\nWhole computer: it may read and change anything and run commands, without asking.",
  ],
  "window.folders": ["Ordner auswählen …", "Choose a folder…"],
  "window.all": ["Ganzer Computer", "Whole computer"],
  "window.confirm_all": ["Vollzugriff erlauben", "Allow full access"],
  "window.whole": [
    "Alle Chats dürfen mit deinen Rechten überall Dateien lesen und ändern, Befehle ausführen und Internetadressen aufrufen, ohne zu fragen. Wie du den Zugriff später änderst, steht in der Hilfe.",
    "All chats can use your permissions to read and change files anywhere, run commands and open web addresses without asking. See Help to change access later.",
  ],
  "window.keep": ["Nichts ändern", "Change nothing"],
  "window.folder": ["In welchem Ordner darf consens arbeiten?", "Which folder may consens work in?"],
  "window.device": ["Dieses Gerät erlauben?", "Allow this device?"],
  "window.device_text": [
    "{name}\n\nCode: {code}\n\nEs darf dann deine Chats auf diesem Mac steuern. Erlaube es nur, wenn dort derselbe Code steht.",
    "{name}\n\nCode: {code}\n\nIt may then control your chats on this Mac. Allow it only if it shows the same code.",
  ],
  "window.allow": ["Erlauben", "Allow"],
  "window.deny": ["Nicht erlauben", "Don’t allow"],
  "asks.none": ["Gerade wartet nichts auf dich.", "Nothing is waiting for you right now."],
  "asks.window": ["Ja sagst du in der consens-App. Hier geht ein Nein.", "Say yes in the consens app. Here you can say no."],
  "asks.done": ["Mehr wartet nicht.", "Nothing else is waiting."],
  "asks.passed": ["Weitergegeben.", "Passed on."],
  "asks.device": [
    "Dieses Gerät möchte deine Chats auf diesem Computer steuern: {name}\nEs zeigt diesen Code: {code}\n\nIst es deines und stimmt der Code? Erlauben? (j/n) ",
    "This device wants to control your chats on this computer: {name}\nIt shows this code: {code}\n\nIs it yours, and is the code the same? Allow? (y/n) ",
  ],
  "asks.merge": [
    "\nconsens · Diese Änderungen ins Projekt übernehmen?{chat}\nDas ändert das gemeinsame Projekt. Dafür fragt consens jedes Mal nach.\n\n{text}\n\n  1  Nach {target} übernehmen\n  2  Abbrechen\n> ",
    "\nconsens · Apply these changes to the project?{chat}\nThis changes the shared project and needs your approval each time.\n\n{text}\n\n  1  Merge into {target}\n  2  Cancel\n> ",
  ],
  "asks.setup": [
    "\nconsens · Einrichtungsbefehl dieses Projekts ausführen?{chat}\nProjekt · {folder}\nEr läuft mit deinen Rechten. Du kannst die Erlaubnis im Projektmenü ändern.\n\n{text}\n\n  1  Einmal ausführen\n  2  In diesem Projekt immer ausführen\n  3  Ohne diesen Befehl fortfahren\n> ",
    "\nconsens · Run this project’s setup command?{chat}\nProject · {folder}\nIt runs with your permissions. You can change this in the project menu.\n\n{text}\n\n  1  Run once\n  2  Always run it in this project\n  3  Continue without this command\n> ",
  ],
  "asks.command": ["\n{name} möchte{chat} diesen Befehl ausführen, mit deinen Rechten:\n\n{text}\n", "\n{name} wants to run this command{chat}, with your rights:\n\n{text}\n"],
  "asks.folder": ["Ordner: {folder}", "Folder: {folder}"],
  "asks.why": ["Begründung der KI: {why}", "The AI's reason: {why}"],
  "asks.allow": [
    "Ausführen? (j = einmal ausführen, i = nur diesen Befehl im Chat immer erlauben, n = nicht erlauben, oder schreib, was stattdessen) ",
    "Run it? (y = run once, a = always allow this command in this chat, n = don’t allow, or write what to do instead) ",
  ],
  "asks.network": ["\n{name} möchte{chat} diese Adresse erreichen: {host}\nErlauben? (j/n) ", "\n{name} wants to reach this address{chat}: {host}\nAllow? (y/n) "],
  "asks.loads": ["\nEin Projekt, das {name}{chat} gestartet hat, möchte etwas aus dem Web laden, jetzt von: {host}\nDarf es in diesem Chat aus dem Web laden? (j/n) ", "\nA project {name} started{chat} wants to load from the web, now from: {host}\nMay it load from the web in this chat? (y/n) "],
  "asks.page": ["\n{name} möchte{chat} eine Seite dieser Adresse öffnen: {host}\nIn diesem Chat erlauben? (j/n) ", "\n{name} wants to open a page of this address{chat}: {host}\nAllow it in this chat? (y/n) "],
  "asks.question": ["\n{name} fragt{chat}:\n\n{request}\n", "\n{name} asks{chat}:\n\n{request}\n"],
  "asks.number": ["Nummer oder eigene Antwort: ", "Number or your own answer: "],
  "asks.numbers": ["Nummern mit Komma oder eigene Antwort: ", "Numbers with commas, or your own answer: "],
  "doctor.version": ["consens connect {version}, Node {node}, {system}", "consens connect {version}, Node {node}, {system}"],
  "doctor.paired": ["Dieser Computer ist gekoppelt.", "This computer is paired."],
  "doctor.approved": ["Ein Browser ist freigegeben.", "A browser is approved."],
  "doctor.unapproved": ["Noch kein Browser freigegeben. In consens unter Einstellungen → Verbindungen anfragen und hier bestätigen.", "No approved browser yet. Ask in consens under Settings → Connections and confirm here."],
  "doctor.waiting": ["Die Browserfreigabe wartet auf deine Bestätigung.", "Browser approval is waiting for your confirmation."],
  "doctor.access_read": ["Die Browserfreigabe konnte nicht geprüft werden.", "Could not check browser approval."],
  "doctor.program": ["Programmversion {version}.", "Program version {version}."],
  "doctor.outdated": ["Version {version} läuft. Version {available} ist verfügbar.", "Running version {version}. Version {available} is available."],
  "doctor.rollback": ["Das Update konnte nicht starten. Version {version} läuft weiter.", "The update could not start. Version {version} is still running."],
  "doctor.update_failed": ["Das Update hat nicht geklappt. Versuche es noch einmal.", "The update failed. Try again."],
  "doctor.auto": ["Die App startet beim Anmelden.", "The app starts when you log in."],
  "doctor.no_auto": ["Aktiviere im Menü von consens „Beim Anmelden starten“.", "Turn on “Start at login” in the consens menu."],
  "doctor.check_auto": ["Prüfe „Beim Anmelden starten“ im Menü von consens.", "Check “Start at login” in the consens menu."],
  "doctor.other": ["Der Hintergrundstart gehört zu einer anderen Installation. Öffne diese Installation, um ihn dort zu ändern.", "Background startup belongs to another installation. Open that installation to change it."],
  "doctor.busy": ["Connect ist noch beschäftigt oder reagiert gerade nicht. Warte, bis alle Antworten fertig sind, und versuche es noch einmal.", "Connect is busy or temporarily unresponsive. Wait for all replies to finish, then try again."],
  "doctor.provider_busy": ["{name} ist beschäftigt. Warte, bis die laufende Arbeit beendet ist, und versuche es noch einmal.", "{name} is busy. Wait for the current work to finish and try again."],
  "doctor.cancelled": ["Anmeldung bei {name} abgebrochen.", "Sign-in to {name} was canceled."],
  "doctor.models_stale": ["Die letzte Modellliste von {name} ist eventuell veraltet. Versuche es später erneut.", "The last model list from {name} may be out of date. Try again later."],
  "doctor.claude_broken": ["Die Verknüpfung zu Claude Code ist defekt. Repariere sie am Installationsort und prüfe erneut.", "The Claude Code link is broken. Repair it where you installed Claude Code and check again."],
  "doctor.disabled": ["Erlaube den Hintergrundstart in den Anmeldeoptionen deines Computers.", "Allow background startup in your computer’s settings."],
  "doctor.permission": ["Dein Benutzerkonto darf den Hintergrundstart nicht ändern. Bitte die Systemverwaltung um Freigabe.", "Your user account can’t change background startup. Ask your administrator for permission."],
  "doctor.no_space": ["Mach Platz auf diesem Computer frei und versuche es erneut.", "Free up space on this computer and try again."],
  "doctor.scheduler": ["Prüfe in der Windows-Aufgabenplanung, ob die Aufgabe für consens aktiviert ist.", "Check that the consens task is enabled in Windows Task Scheduler."],
  "doctor.launchagent": ["Prüfe in den Systemeinstellungen unter Allgemein → Anmeldeobjekte, ob consens im Hintergrund laufen darf.", "Check System Settings → General → Login Items and allow consens to run in the background."],
  "doctor.systemd": ["Prüfe, ob systemd in deiner Benutzersitzung läuft.", "Check that systemd is running in your user session."],
  "doctor.not_running": ["Der Dienst läuft nicht. Starte ihn mit {command} repair.", "The service is not running. Start it with {command} repair."],
  "doctor.sleep_unknown": ["Die Zeit bis zum Ruhezustand ist unbekannt.", "The sleep timer is unknown."],
  "doctor.unknown": ["Unbekannt.", "Unknown."],
  "doctor.installed": ["{name} ist installiert.", "{name} is installed."],
  "doctor.missing": ["Das Programm für {name} fehlt.", "The program for {name} is missing."],
  "doctor.download": ["Der Download für {name} ist fehlgeschlagen. Prüfe das Netz und versuche es erneut.", "The download for {name} failed. Check the network and try again."],
  "doctor.compatible": ["{name} unterstützt diese Version.", "This version works with {name}."],
  "doctor.update_required": ["Das Programm für {name} ist veraltet.", "The program for {name} is out of date."],
  "doctor.update_manual": ["Aktualisiere {name} auf dem Weg, auf dem du es installiert hast.", "Update {name} the same way you installed it."],
  "doctor.installing": ["Das Programm für {name} wird geladen.", "Downloading the program for {name}."],
  "doctor.signing_in": ["Die Anmeldung bei {name} läuft.", "Signing in to {name}."],
  "doctor.signed_in": ["Bei {name} angemeldet.", "Signed in to {name}."],
  "doctor.signed_out": ["Bei {name} abgemeldet.", "Signed out of {name}."],
  "doctor.not_eligible": ["Dieses Konto oder dieser Arbeitsbereich ist für {name} nicht freigeschaltet.", "This account or workspace cannot use {name} here."],
  "doctor.plan_permission": ["Die Freigabe zur Nutzung des ChatGPT-Abos fehlt.", "Permission to use the ChatGPT plan is missing."],
  "doctor.claude_missing": ["Claude Code fehlt. Installiere es auf diesem Computer.", "Claude Code is missing. Install it on this computer."],
  "doctor.claude_api": ["Ein API-Schlüssel ist kein Claude-Abo.", "An API key is not a Claude plan."],
  "doctor.claude_models_unconfirmed": ["Du bist bei Claude Code angemeldet. Lade die Modelle noch einmal.", "You’re signed in to Claude Code. Reload the models."],
  "doctor.claude_plan_unknown": ["Claude Code ist angemeldet. Prüfe, ob dein Abo Claude Code enthält.", "Claude Code is signed in. Check that your plan includes Claude Code."],
  "doctor.claude_free": ["Claude Code braucht ein bezahltes Abo.", "Claude Code needs a paid plan."],
  "doctor.account_unnamed": ["{name} meldet kein eindeutiges Konto. Melde dich dort neu an.", "{name} did not identify the account. Sign in there again."],
  "doctor.verify": ["Google benötigt eine Bestätigung.", "Google needs verification."],
  "doctor.login_expired": ["Die Anmeldung bei {name} ist abgelaufen.", "Your sign-in to {name} has expired."],
  "doctor.browser_failed": ["Der Browser konnte die Anmeldung für {name} nicht öffnen.", "The browser could not open sign-in for {name}."],
  "doctor.network_unreachable": ["{name} ist nicht erreichbar. Prüfe die Internetverbindung.", "Cannot reach {name}. Check the internet connection."],
  "doctor.provider_error": ["Der Stand von {name} ist unbekannt. Prüfe ihn erneut.", "The status of {name} is unknown. Check again."],
  "doctor.models": ["{name} meldet diese Anzahl an Modellen: {count}.", "Number of models reported by {name}: {count}."],
  "doctor.models_empty": ["{name} meldet keine Modelle.", "{name} reports no models."],
  "doctor.models_unavailable": ["Die Modellliste von {name} ließ sich nicht laden.", "Could not load the model list for {name}."],
  "doctor.limit": ["Das Limit für {name} ist erreicht. {until}", "The limit for {name} has been reached. {until}"],
  "doctor.available": ["Für {name} ist kein volles Zeitfenster gemeldet.", "No full usage window reported for {name}."],
  "doctor.working": ["Die Reparatur läuft.", "Repair in progress."],
  "doctor.repair_failed": ["Die Reparatur hat nicht geklappt.", "The repair failed."],
  "doctor.service_state": ["Letzte Meldung des Dienstes zu den Anbietern", "Last provider status reported by the service"],
  "doctor.home": ["Connect-Daten", "Connect data"],
  "doctor.chats": ["Chatverläufe", "Chat history"],
  "doctor.files": ["Arbeitsdateien", "Working files"],
  "doctor.disk": ["{place}: {free} frei.", "{place}: {free} available."],
  "doctor.disk_low": ["{place}: Nur noch {free} frei. Schaffe Platz auf diesem Laufwerk.", "{place}: Only {free} left. Free up space on this drive."],
  "doctor.disk_full": ["{place}: Kein Speicherplatz mehr frei. Schaffe Platz auf diesem Laufwerk.", "{place}: No space left. Free up space on this drive."],
  "doctor.disk_unknown": ["{place}: Freier Platz unbekannt. Prüfe, ob das Laufwerk angeschlossen und der Ordner zugänglich ist.", "{place}: Could not check free space. Check that the drive is connected and the folder is accessible."],
  "doctor.settings_read": ["Connect kann settings.json nicht lesen. Prüfe die Datei und die Leserechte.", "Connect cannot read settings.json. Check the file and its read permissions."],
  "doctor.settings_damaged": ["settings.json enthält ungültige Einstellungen. Prüfe das JSON-Format.", "Invalid settings in settings.json. Check the JSON format."],
  "doctor.pair_read": ["Connect kann die Verbindungsdaten nicht lesen. Prüfe die Leserechte für device.json und left.json.", "Connect cannot read the pairing details. Check read permissions for device.json and left.json."],
  "doctor.pair_damaged": ["Die Verbindungsdaten sind beschädigt. Prüfe device.json und left.json.", "Pairing details are damaged. Check device.json and left.json."],
  "doctor.chatgpt_login": ["ChatGPT: Anmeldung gespeichert. Gültigkeit nicht online geprüft.", "ChatGPT: Sign-in saved. Validity was not checked online."],
  "doctor.claude_found": ["Claude Code gefunden. Version und Anmeldung prüft der laufende Dienst.", "Claude Code found. The running service checks the version and sign-in."],
  "doctor.claude_settings": ["Claude: Ohne lesbare Einstellungen konnte Connect Claude Code nicht prüfen.", "Claude: Connect could not check Claude Code without readable settings."],
  "doctor.copy_pending": ["Projektkopie „{folder}“ wurde vorsichtshalber behalten. Prüfe den Ordner und schließe fehlende Laufwerke wieder an. Beim nächsten Start prüft Connect die Kopie erneut.", "Project copy “{folder}” was kept as a precaution. Check the folder and reconnect any missing drives. Connect will check the copy again at startup."],
  "folder.kept": ["gesicherte Dateien", "saved files"],
  "backups.guide": ["Lies mich.txt", "Read me.txt"],
  "backups.about": [
    "Hier legt consens Dateien ab, die es ersetzt oder mit einer Arbeitskopie weggeräumt hat.\n\nJeder Ordner gehört zu einem Projekt. Sein Name nennt das Projekt, den Zeitpunkt und den Chat. Deine Dateien liegen darin im Unterordner „files“. Willst du etwas zurückhaben, kopiere es von dort in dein Projekt.\n\nconsens löscht hier nichts. Ordner, die du nicht mehr brauchst, kannst du selbst löschen. Schließe vorher Programme, die Dateien daraus geöffnet haben, und leere danach den Papierkorb. Erst dann ist der Platz frei.\n",
    "consens puts files here that it replaced or cleared away with a working copy.\n\nEach folder belongs to one project. Its name says the project, the time and the chat. Your files are in the subfolder “files”. To get something back, copy it from there into your project.\n\nconsens deletes nothing here. You can delete folders you no longer need yourself. First close programs that have files from them open, and empty the trash afterwards. Only then is the space free.\n",
  ],
  "doctor.recovery": [
    "In „{folder}“ liegen Sicherungen von consens, Dateigröße insgesamt etwa {size} MiB. consens löscht sie nicht. Was du nicht mehr brauchst, kannst du dort selbst löschen.",
    "consens keeps backups in “{folder}”, file size about {size} MiB in total. consens does not delete them. You can delete what you no longer need there yourself.",
  ],
  "doctor.copy_kept": [
    "Connect konnte eine Projektkopie nicht sicher entfernen. Die Dateien bleiben auf deinem Computer. Prüfe die Kopie, bevor du sie löschst.",
    "Connect could not safely remove a project copy. The files remain on your computer. Check the copy before deleting it.",
  ],
  "doctor.running": ["Das Programm läuft und startet mit dem Computer.", "The program is running and starts with the computer."],
  "doctor.manual": ["Das Programm läuft, startet aber nicht von selbst mit dem Computer.", "The program is running but does not start with the computer."],
  "doctor.reach": ["consens.io ist erreichbar.", "consens.io can be reached."],
  "doctor.no_reach": ["consens.io ist von diesem Computer aus nicht erreichbar.", "consens.io cannot be reached from this computer."],
  "doctor.sandbox": ["Befehle laufen abgeschirmt im Ordner des Chats.", "Commands run isolated in the chat's folder."],
  "doctor.no_sandbox": [
    "Die Abschirmung für Befehle fehlt, deshalb fragt jeder einzelne vorher.",
    "The isolation for commands is missing, so each one asks first.",
  ],
  "doctor.sandbox_linux": ["Dafür fehlen die Pakete bubblewrap und socat, oder das System verbietet bubblewrap.", "The packages bubblewrap and socat are missing, or the system forbids bubblewrap."],
  "doctor.sleep": [
    "Der Computer schläft nach {minutes} Minuten ohne Eingabe ein. Danach ist er für consens.io nicht erreichbar. Eine laufende Antwort hält ihn wach.",
    "The computer falls asleep after {minutes} minutes without input. After that consens.io cannot reach it. An answer in progress keeps it awake.",
  ],
  "doctor.no_sleep": ["Der Computer schläft am Netzteil nicht von selbst ein.", "The computer does not fall asleep by itself when plugged in."],
  "doctor.lid": ["Ein zugeklappter Laptop schläft trotzdem.", "A laptop with its lid closed sleeps anyway."],
  "uninstall.confirm": ["consens connect von diesem Computer entfernen? (j/n) ", "Remove consens connect from this computer? (y/n) "],
  "uninstall.chats": [
    "Auf diesem Computer liegen {count} Chats aus deinen Abos. Es gibt sie nur hier. Auch löschen? (j/n) ",
    "This computer holds {count} chats from your plans. They exist only here. Delete them too? (y/n) ",
  ],
  "uninstall.kept": ["Die Chats bleiben in {folder}.", "The chats stay in {folder}."],
  "uninstall.service": [
    "Der Hintergrundstart ließ sich nicht entfernen. Die Installation bleibt erhalten. Versuche es mit {command} uninstall erneut.",
    "Could not remove background startup. The installation is still in place. Try {command} uninstall again.",
  ],
  "uninstall.done": ["consens connect ist entfernt.", "consens connect has been removed."],
  "uninstall.backups": [
    "Deine Sicherungen sind noch da. Brauchst du sie nicht mehr, kannst du sie selbst löschen:\n{folders}",
    "Your backups are still there. Once you no longer need them, you can delete them yourself:\n{folders}",
  ],
  "uninstall.files": ["Deine Dateien in {folder} sind noch da.", "Your files in {folder} are still there."],
  "uninstall.listed": [
    "consens.io war nicht zu erreichen, deshalb steht dieser Computer dort noch in den Einstellungen. Entferne ihn dort.",
    "consens.io could not be reached, so this computer is still listed there in the settings. Remove it there.",
  ],
  "cancelled": ["Nichts geändert.", "Nothing changed."],
  "help": [
    `consens connect verbindet deine Abos bei Claude und ChatGPT mit consens.io.

  pair [Code]      diesen Computer mit deinem Konto verbinden
  status           Verbindung und Abos ansehen
  login            bei ChatGPT anmelden
  logout           bei ChatGPT abmelden
  access           festlegen, was deine Chats hier dürfen
  folder [Pfad]    einen Ordner für deine Chats freigeben
  tools            eigene Skills und Tools ein- und ausschalten
  asks             offene Rückfragen und Geräte beantworten
  devices          freigegebene Geräte ansehen und wegnehmen
  commands on|off  Befehle auf diesem Computer erlauben oder abschalten
  doctor           prüfen, ob alles in Ordnung ist
  repair           Hintergrundstart reparieren
  uninstall        alles wieder entfernen`,
    `consens connect connects your Claude and ChatGPT plans to consens.io.

  pair [code]      connect this computer to your account
  status           show the connection and the plans
  login            sign in to ChatGPT
  logout           sign out of ChatGPT
  access           set what your chats may do here
  folder [path]    share a folder with your chats
  tools            turn your own skills and tools on and off
  asks             answer open questions and devices
  devices          see approved devices and take them away
  commands on|off  allow or turn off commands on this computer
  doctor           check whether everything is in order
  repair           repair background startup
  uninstall        remove everything again`,
  ],
};

export function say(key, lang = language(), values = {}) {
  const text = MESSAGES[key][lang === "de" ? 0 : 1];
  return text.replace(/\{(\w+)\}/g, (_, name) => String(values[name] ?? ""));
}
