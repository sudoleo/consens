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
    connect_title: "Diesen {} mit\nconsens verbinden?", "Connect this {}\nto consens?";
    account: "Dein consens-Konto", "Your consens account";
    fact_folder: "Arbeitet nur im eigenen Ordner „consens“", "Works only in its own “consens” folder";
    fact_keys: "Deine Zugänge bleiben auf diesem {}", "Your sign-ins stay on this {}";
    connect: "Verbinden", "Connect";
    cancel: "Abbrechen", "Cancel";

    failed_title: "Das hat nicht geklappt", "That didn’t work";
    failed_network: "consens ist gerade nicht erreichbar.", "consens can’t be reached right now.";
    failed_code: "Der Link aus dem Browser gilt nicht mehr.", "The link from the browser is no longer valid.";
    failed_many: "Mit deinem Konto sind schon fünf Computer verbunden. Trenne zuerst einen in den Einstellungen auf consens.io.", "Five computers are already connected to your account. Disconnect one in the settings on consens.io first.";
    failed_often: "Warte einen Moment und versuche es dann noch einmal.", "Wait a moment, then try again.";
    failed_space: "Auf diesem {} ist kein Platz mehr. Mach etwas frei und versuche es noch einmal.", "This {} is out of space. Free some up, then try again.";
    failed_folder: "Der Ordner „.consens“ in deinem Benutzerordner lässt sich nicht beschreiben.", "The “.consens” folder in your home folder can’t be written to.";
    again: "Erneut versuchen", "Try again";

    leave_title: "Diesen {} trennen?", "Disconnect this {}?";
    leave_text: "Deine Chats und Dateien bleiben auf diesem {}.", "Your chats and files stay on this {}.";
    leave: "Trennen", "Disconnect";

    folder: "Ordner öffnen", "Open folder";
    web: "consens öffnen", "Open consens";
    pause: "Pausieren", "Pause";
    resume: "Fortsetzen", "Resume";
    leave_item: "{} trennen …", "Disconnect {} …";
    connect_item: "{} verbinden …", "Connect {} …";
    browser: "Weiter im Browser", "Continue in browser";
    newer: "Neue Version laden", "Get the new version";
    autostart: "Beim Anmelden starten", "Start at login";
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
