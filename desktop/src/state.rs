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
    /// Added by the app before it hands the state to a window: what only the system knows.
    pub autostart: Option<bool>,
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
    pub step: String,
    pub account: String,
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
