//! What the program tells: one JSON object per line, always the whole state (connect/desktop.mjs).
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(default)]
pub struct State {
    pub language: String,
    pub connection: String,
    pub account: String,
    pub revoked: bool,
    /// Disconnected here, but still in the list at consens.
    pub listed: bool,
    /// Disconnected only until the next start.
    pub unfinished: bool,
    /// An installation from the terminal began with the computer, and the app has taken its place.
    pub adopt: bool,
    pub fresh: bool,
    pub running: Vec<Running>,
    pub limited: Option<Limited>,
    pub pairing: Option<Pairing>,
    pub newest: String,
    pub shown: u64,
    /// What the person can decide here. None while nothing runs.
    pub person: Option<Person>,
    pub decided: Option<Decided>,
    /// Added by the app before it hands the state to a window: what only the system knows.
    pub autostart: Option<bool>,
    /// Added as well: the one device or question the window is about, and why the last answer did not count.
    pub about: String,
    pub problem: String,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(default)]
pub struct Person {
    pub device: String,
    /// How far the chats may go: "all", "folder", "own", or empty when nobody has been asked yet.
    pub most: String,
    pub full_auto: Option<bool>,
    pub question: String,
    pub access_request: String,
    /// Whose commands `question` is about when it is "commands".
    pub commands: Vec<String>,
    /// The skill or server it is about when it is "tool".
    pub tool: Option<Tool>,
    pub folders: Vec<Folder>,
    pub waiting: Vec<Device>,
    pub holds: Vec<Asked>,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(default)]
pub struct Folder {
    pub path: String,
}

/// One of the person's own skills or servers. Whoever wrote it, or a project, chose every word in it.
#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(default)]
pub struct Tool {
    pub id: String,
    /// Stands for all of it as it was read: the yes holds for this and nothing later.
    pub print: String,
    /// "skill" or "server".
    pub kind: String,
    pub name: String,
    /// Whose it is, "claude" or "codex", and the project's folder when it comes from one.
    pub source: String,
    pub place: String,
    /// What a skill says about itself, or the command or address of a server.
    pub text: String,
    /// Names of the variables and headers a server gets, never their values.
    pub given: Vec<String>,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(default)]
pub struct Device {
    pub id: String,
    pub name: String,
    pub code: String,
}

/// An AI waits for an answer. It, a page it read or a stranger may have written every word in `hold`.
#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(default)]
pub struct Asked {
    pub chat: String,
    pub request: String,
    pub provider: String,
    pub title: String,
    pub hold: Hold,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(default)]
pub struct Hold {
    pub id: String,
    pub access: Option<Wanted>,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(default)]
pub struct Wanted {
    pub target: String,
    pub kind: String,
    pub command: String,
    pub once: bool,
    pub setup: bool,
    pub stays: bool,
    pub why: String,
    /// Project name for setup. Otherwise relative to the chat's folder, or the whole path outside it.
    pub folder: String,
    pub host: String,
    /// The AI wants to read there. Otherwise a command wants to reach it.
    pub page: bool,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(default)]
pub struct Decided {
    #[serde(rename = "do")]
    pub what: String,
    pub error: String,
    pub count: u64,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(default)]
pub struct Running {
    pub chat: String,
    /// Which of the chat's runs. Empty from a program that knows only one.
    pub request: String,
    pub provider: String,
    /// Milliseconds since 1970, as everywhere.
    pub since: f64,
    pub title: String,
    /// For an answer of the person.
    pub waiting: bool,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(default)]
pub struct Limited {
    pub provider: String,
    pub until: Option<f64>,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(default)]
pub struct Pairing {
    pub id: String,
    pub step: String,
    pub account: String,
    /// The browser that is approved together with this connection.
    pub browser: String,
    pub number: String,
    pub folders: Vec<String>,
    pub error: String,
}

impl State {
    pub fn step(&self) -> &str {
        self.pairing.as_ref().map_or("", |pairing| &pairing.step)
    }

    /// Whether there is something only the person can answer.
    pub fn asks(&self) -> bool {
        matches!(self.step(), "confirm" | "connecting" | "failed")
    }

    /// The person began in this app, which opened the browser. Otherwise somebody runs a line in a terminal, also while an account is connected.
    pub fn begun_here(&self) -> bool {
        self.account.is_empty() && self.pairing.as_ref().is_some_and(|pairing| !pairing.browser.is_empty())
    }

    /// Which skill or server the open question is about, empty for any other question.
    pub fn tool(&self) -> &str {
        self.person.as_ref().filter(|person| person.question == "tool").and_then(|person| person.tool.as_ref()).map_or("", |tool| &tool.id)
    }

    pub fn count(&self) -> u64 {
        self.decided.as_ref().map_or(0, |last| last.count)
    }

    /// Whether the app begins with the computer from now on. None leaves it as the person has it.
    pub fn autostart_after(&self, before: &State) -> Option<bool> {
        let (was, is) = (!before.account.is_empty(), !self.account.is_empty());
        if (is && before.connection == "disconnected") || (self.adopt && !before.adopt) { Some(true) } else { (was && self.connection == "disconnected").then_some(false) }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn beginning_with_the_computer_follows_the_connection_and_a_taken_over_installation() {
        let state = |json: &str| serde_json::from_str::<State>(json).unwrap();
        let (nothing, apart) = (State::default(), state(r#"{"connection":"disconnected"}"#));
        let (ready, taken) = (state(r#"{"connection":"ready","account":"a@b.de"}"#), state(r#"{"connection":"ready","account":"a@b.de","adopt":true}"#));
        assert_eq!(ready.autostart_after(&apart), Some(true));
        assert_eq!(apart.autostart_after(&ready), Some(false));
        // The first word of a program is no change, except after a take-over.
        assert_eq!((ready.autostart_after(&nothing), apart.autostart_after(&nothing)), (None, None));
        assert_eq!(taken.autostart_after(&nothing), Some(true));
        assert_eq!((taken.autostart_after(&taken), ready.autostart_after(&taken)), (None, None));
    }
}
