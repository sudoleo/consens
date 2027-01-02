//! Every word the app shows, German and English side by side.

pub const COMPUTER: &str = if cfg!(target_os = "macos") { "Mac" } else { "PC" };

pub struct Words {
    pub german: bool,
}

/// `{}` in a text is "Mac" or "PC".
fn on(text: &str) -> String {
    text.replace("{}", COMPUTER)
}

macro_rules! words {
    ($($name:ident: $de:literal, $en:literal;)*) => {
        impl Words {
            $(pub fn $name(&self) -> String { on(if self.german { $de } else { $en }) })*
        }
    };
}

words! {
    connect_title: "Was dürfen deine Chats?", "What can your chats do?";
    compare: "Vergleiche die Zahl mit der auf consens.io und prüfe dein Konto.", "Compare the number with the one on consens.io and check your account.";
    match_account: "Zahl stimmt – Konto verbinden", "Numbers match – connect account";
    right_account: "Prüfe dein Konto und wähle, worauf deine Chats zugreifen dürfen.", "Check your account and choose what your chats can access.";
    confirm_all: "Vollzugriff erlauben", "Allow full access";
    also_allowed: "Dieser Browser bleibt für den gewählten Zugriff zugelassen.", "This browser stays approved for the access you choose.";
    next_step: "Danach geht es im geöffneten Tab auf consens.io weiter.", "Then continue in the open consens.io tab.";
    connect: "Mein Konto verbinden", "Connect my account";
    pair_all_text: "Mit Full Auto darf die KI Dateien ändern und löschen, Befehle ausführen und Internetadressen aufrufen, ohne zu fragen.", "With Full Auto, the AI can change and delete files, run commands and open web addresses without asking.";
    pair_full: "Vollzugriff erlauben?", "Allow full access?";
    pair_change: "Du kannst den Zugriff jederzeit im Menü von consens unter „Zugriff …“ ändern.", "You can change access at any time under “Access …” in the consens menu.";
    update_pair: "consens aktualisieren", "Update consens";
    update_pair_text: "Öffne die aktuelle App von consens auf diesem Computer.", "Open the latest version of the consens app on this computer.";
    pair_back: "Zurück zur Auswahl", "Back to choices";
    cancel: "Abbrechen", "Cancel";

    failed_title: "Das hat nicht geklappt", "That didn’t work";
    failed_network: "consens ist gerade nicht erreichbar.", "consens can’t be reached right now.";
    failed_code: "Der Link aus dem Browser gilt nicht mehr.", "The link from the browser is no longer valid.";
    failed_typed: "Dieser Code gilt nicht mehr. Hol dir auf consens.io einen neuen.", "This code is no longer valid. Get a new one on consens.io.";
    failed_many: "Mit deinem Konto sind schon fünf Computer verbunden. Trenne zuerst einen in den Einstellungen auf consens.io.", "Five computers are already connected to your account. Disconnect one in the settings on consens.io first.";
    failed_often: "Warte einen Moment und versuche es dann noch einmal.", "Wait a moment, then try again.";
    failed_space: "Auf diesem {} ist kein Platz mehr. Mach etwas frei und versuche es noch einmal.", "This {} is out of space. Free some up, then try again.";
    failed_folder: "Der Ordner „.consens“ in deinem Benutzerordner lässt sich nicht beschreiben.", "The “.consens” folder in your home folder can’t be written to.";
    again: "Erneut versuchen", "Try again";

    leave_title: "Diesen {} trennen?", "Disconnect this {}?";
    leave_text: "Deine Chats und Dateien bleiben auf diesem {}.", "Your chats and files stay on this {}.";
    leave: "Trennen", "Disconnect";

    access_title: "Was darf consens\nauf diesem {}?", "What may consens\ndo on this {}?";
    auto_name: "Full Auto", "Full Auto";
    access_all: "Die KI darf mit deinen Rechten Dateien lesen, ändern und löschen, Befehle ausführen und Daten ins Internet senden, ohne zu fragen. Das gilt als Vorgabe für Chats und geplante Aufgaben auf diesem Computer. Besondere Schutzregeln bleiben bestehen.", "The AI can use your permissions to read, change and delete files, run commands and send data over the internet without asking. This is the default for chats and scheduled tasks on this computer. Additional safeguards still apply.";
    access_folder: "Du wählst die Ordner im Chat aus. Manche Befehle brauchen auch dort deine Zustimmung.", "You choose folders in the chat. Some commands need your approval even there.";
    auto_off: "Full Auto ausschalten und die freigegebenen Ordner behalten.", "Turn off Full Auto and keep the folders you allowed.";
    setup_title: "Einrichtungsbefehl dieses Projekts ausführen?", "Run this project’s setup command?";
    setup_text: "Er läuft mit deinen Rechten. Du kannst die Erlaubnis im Projektmenü ändern.", "It runs with your permissions. You can change this in the project menu.";
    run_once: "Einmal ausführen", "Run once";
    run_project: "In diesem Projekt immer ausführen", "Always run it in this project";
    skip_command: "Ohne diesen Befehl fortfahren", "Continue without this command";
    merge_title: "Diese Änderungen ins Projekt übernehmen?", "Apply these changes to the project?";
    access_item: "Zugriff …", "Access …";
    save: "Übernehmen", "Save";
    level_all: "Ganzer Computer", "Whole computer";
    level_all_text: "Die KI darf mit deinen Rechten Dateien lesen, ändern und löschen, Befehle ausführen und Daten ins Internet senden, ohne zu fragen. Das gilt als Vorgabe für Chats und geplante Aufgaben auf diesem Computer. Besondere Schutzregeln bleiben bestehen.", "The AI can use your permissions to read, change and delete files, run commands and send data over the internet without asking. This is the default for chats and scheduled tasks on this computer. Additional safeguards still apply.";
    approved_folders: "Schon freigegeben für „Deine Ordner“:", "Already approved for “Your folders”:";
    level_folder: "Deine Ordner", "Your folders";
    level_folder_text: "Du wählst die Ordner im Chat aus. Manche Befehle brauchen auch dort deine Zustimmung.", "You choose folders in the chat. Some commands need your approval even there.";
    folder_auto: "Full Auto für deine Ordner einschalten?", "Turn on Full Auto for your folders?";
    folder_auto_text: "Die KI darf auch außerhalb deiner Ordner mit deinen Rechten Dateien lesen, ändern und löschen, Befehle ausführen und Daten ins Internet senden, ohne zu fragen. Das gilt als Vorgabe für Chats und geplante Aufgaben auf diesem Computer. Besondere Schutzregeln bleiben bestehen.", "The AI can use your permissions to read, change and delete files even outside your folders, run commands and send data over the internet without asking. This is the default for chats and scheduled tasks on this computer. Additional safeguards still apply.";
    confirm_auto: "Full Auto einschalten", "Turn on Full Auto";
    address_text: "Über die Anfrage können Daten von deinem Computer gesendet werden.", "The request can send data from your computer.";
    merge_text: "Die Änderungen werden ins gemeinsame Projekt übernommen. Dafür fragt consens jedes Mal nach.", "A merge changes the shared project and needs your approval each time.";
    level_own: "Neuer Ordner", "New folder";
    level_own_text: "Jeder Chat bekommt einen eigenen Ordner. Full Auto bleibt hier aus. Erlaubte Befehle können auch andere Dateien erreichen.", "Each chat gets its own folder. Full Auto is off here. Approved commands may reach other files.";

    folder_title: "In welchem Ordner darf consens arbeiten?", "Which folder may consens work in?";
    folder_choose: "Erlauben", "Allow";
    folder_missing: "Diesen Ordner gibt es nicht. Wähle einen anderen.", "This folder doesn’t exist. Choose another one.";
    folder_blocked: "consens lässt diesen Ordner zum Schutz deiner Dateien nicht zu. Wähle den Projektordner oder einen Worktree außerhalb geschützter Ordner wie .claude und .git.", "consens cannot use this folder. To protect your files, choose the project folder or a worktree outside protected folders such as .claude and .git.";
    folder_remote: "Ordner auf Netzlaufwerken gehen nicht. Wähle einen auf diesem {}.", "Folders on network drives don’t work. Choose one on this {}.";

    device_title: "Dieses Gerät erlauben?", "Allow this device?";
    device_text: "Es darf dann auf diesem {} arbeiten. Erlaube es nur, wenn dort derselbe Code steht.", "It may then work on this {}. Allow it only if it shows the same code.";
    allow: "Erlauben", "Allow";
    deny: "Nicht erlauben", "Don’t allow";

    commands_text: "Nur im eigenen Ordner eines Chats und abgeschirmt vom Rest des Computers.", "Only in a chat’s own folder and shielded from the rest of the computer.";
    commands_warn: "ChatGPT-Befehle können dabei die Umgebungsvariablen deiner anderen Programme lesen. Liegen dort Schlüssel, kann eine Antwort sie sehen.", "ChatGPT’s commands can still read the environment variables of your other programs. If keys are kept there, an answer can see them.";

    skill_title: "Diesen Skill\neinschalten?", "Turn on\nthis skill?";
    skill_text: "Chats am ganzen Computer folgen dann seiner Anleitung, wo sie passt.", "Chats on the whole computer then follow its instructions where they fit.";
    server_title: "Dieses Tool\neinschalten?", "Turn on\nthis tool?";
    server_text: "Chats am ganzen Computer starten es dann und nutzen es, ohne zu fragen.", "Chats on the whole computer then start it and use it without asking.";
    turn_on: "Einschalten", "Turn on";
    to_the_end_on: "Scrolle bis zum Ende, um es einzuschalten.", "Scroll to the end to turn it on.";

    command_text: "Er läuft mit deinen Rechten auf diesem {}.", "It runs with your rights on this {}.";
    once: "Einmal erlauben", "Allow once";
    always: "Nur diesen Befehl im Chat immer erlauben", "Always allow this command in this chat";
    for_chat: "Für diesen Chat erlauben", "Allow for this chat";
    to_the_end: "Scrolle bis zum Ende, um ihn zu erlauben.", "Scroll to the end to allow it.";
    see_command: "Befehl ansehen …", "View command …";
    see_address: "Adresse ansehen …", "View address …";
    see_question: "Frage ansehen …", "View question …";
    failed_any: "Das hat nicht geklappt. Versuche es noch einmal.", "That didn’t work. Try again.";
    close: "Schließen", "Close";

    folder: "Ordner öffnen", "Open folder";
    web: "consens öffnen", "Open consens";
    pause: "Pausieren", "Pause";
    resume: "Fortsetzen", "Resume";
    leave_item: "{} trennen …", "Disconnect {} …";
    connect_item: "{} verbinden …", "Connect {} …";
    browser: "Weiter im Browser", "Continue in browser";
    newer: "Neue Version laden", "Get the new version";
    autostart: "Beim Anmelden starten", "Start at login";
    handover: "consens läuft weiter wie bisher", "consens keeps running as before";
    login_needed: "Autostart erlauben und erneut versuchen", "Allow login and try again";
    move_first: "In Programme legen und dort öffnen", "Move to Applications and open there";
    login_blocked: "Autostart gesperrt. Einstellungen prüfen", "Startup blocked. Check settings";
    quit: "Beenden", "Quit";
    chat: "Chat", "Chat";

    ready: "Verbunden", "Connected";
    starting: "Startet …", "Starting …";
    connecting: "Verbindet …", "Connecting …";
    offline: "Keine Verbindung", "No connection";
    paused: "Pausiert", "Paused";
    signed_out: "Anmeldung nötig", "Sign-in needed";
    disabled: "Noch nicht freigeschaltet", "Not available yet";
    update: "Update nötig", "Update needed";
    disconnected: "Nicht verbunden", "Not connected";
    left: "Getrennt", "Disconnected";
    unfinished: "Trennen nicht abgeschlossen", "Disconnecting isn’t finished";
    listed: "Steht noch auf consens.io", "Still listed on consens.io";
    revoked: "Auf consens.io getrennt", "Disconnected on consens.io";
}

impl Words {
    pub fn new(language: &str) -> Self {
        Self { german: language.starts_with("de") }
    }

    pub fn works(&self, provider: &str, minutes: u64) -> String {
        match (self.german, minutes) {
            (true, 0) => format!("{provider} arbeitet"),
            (true, 1..60) => format!("{provider} arbeitet seit {minutes} Min."),
            (true, _) => format!("{provider} arbeitet seit {} Std.", minutes / 60),
            (false, 0) => format!("{provider} is working"),
            (false, 1..60) => format!("{provider} has been working for {minutes} min"),
            (false, _) => format!("{provider} has been working for {} h", minutes / 60),
        }
    }

    pub fn merge_into(&self, target: &str) -> String {
        if self.german { format!("Nach {target} übernehmen") } else { format!("Merge into {target}") }
    }

    pub fn access_text(&self, current: &str) -> String {
        match (self.german, current.is_empty()) {
            (true, false) => format!("Zurzeit gilt „{current}“. Du kannst den Zugriff hier jederzeit ändern."),
            (true, true) => "Du kannst den Zugriff hier jederzeit ändern.".into(),
            (false, false) => format!("“{current}” is in effect. You can change access here at any time."),
            (false, true) => "You can change access here at any time.".into(),
        }
    }

    pub fn waits(&self, provider: &str) -> String {
        if self.german { format!("{provider} wartet auf dich") } else { format!("{provider} is waiting for you") }
    }

    pub fn may_run(&self, provider: &str) -> String {
        if self.german { format!("Darf {provider} diesen\nBefehl ausführen?") } else { format!("May {provider} run\nthis command?") }
    }

    pub fn may_open(&self, provider: &str) -> String {
        if self.german { format!("Darf {provider} diese\nAdresse öffnen?") } else { format!("May {provider} open\nthis address?") }
    }

    pub fn may_read(&self, provider: &str) -> String {
        if self.german { format!("Darf {provider} Seiten von\ndieser Adresse lesen?") } else { format!("May {provider} read pages\nfrom this address?") }
    }

    pub fn may_always_run(&self, who: &[&str]) -> String {
        let names = who.join(if self.german { " und " } else { " and " });
        match (self.german, who.len() > 1) {
            (true, false) => format!("Darf {names} ungefragt\nBefehle ausführen?"),
            (true, true) => format!("Dürfen {names}\nungefragt Befehle ausführen?"),
            (false, _) => format!("May {names} run\ncommands without asking?"),
        }
    }

    /// Where a skill or server was set up: for the user, or in a project.
    pub fn set_up(&self, program: &str, place: &str) -> String {
        if place.is_empty() {
            return if self.german { format!("Eingerichtet in {program}") } else { format!("Set up in {program}") };
        }
        if self.german { format!("Aus dem Projekt {place}") } else { format!("From the project {place}") }
    }

    /// Names only; what is behind them stays with the program.
    pub fn given(&self, names: &str) -> String {
        if self.german { format!("Bekommt: {names}") } else { format!("Is given: {names}") }
    }

    pub fn replaces(&self, account: &str) -> String {
        if self.german { format!("Die Verbindung mit {account} endet dann.") } else { format!("The connection with {account} then ends.") }
    }

    pub fn outside(&self, path: &str) -> String {
        if self.german { format!("Außerhalb des Ordners: {path}") } else { format!("Outside the folder: {path}") }
    }

    /// The AI's own reason, marked as its words.
    pub fn says(&self, provider: &str, why: &str) -> String {
        if self.german { format!("{provider}: „{why}“") } else { format!("{provider}: “{why}”") }
    }

    pub fn stop(&self, chat: &str) -> String {
        let chat = if chat.is_empty() { self.chat() } else { chat.into() };
        if self.german { format!("„{chat}“ stoppen") } else { format!("Stop “{chat}”") }
    }

    pub fn limit(&self, provider: &str) -> String {
        if self.german { format!("{provider}-Limit erreicht") } else { format!("{provider} limit reached") }
    }

    /// The time alone while it is unmistakable, otherwise the day.
    pub fn until(&self, at: crate::system::Local, soon: bool) -> String {
        const MONTHS: [&str; 12] = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
        match (self.german, soon) {
            (true, true) => format!("bis {}:{:02}", at.hour, at.minute),
            (true, false) => format!("bis {}.{}.", at.day, at.month),
            (false, true) => format!("until {}:{:02}", at.hour, at.minute),
            (false, false) => format!("until {} {}", at.day, MONTHS[(at.month as usize).clamp(1, 12) - 1]),
        }
    }
}
