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
}
