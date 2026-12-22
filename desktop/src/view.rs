//! From the state to what the menu and the windows show. A window's page only
//! draws this, and may ask for nothing but the commands in it.
use serde::Serialize;

use crate::state::State;
use crate::system;
use crate::words::Words;

/// Handled by the app itself; everything else goes to the program.
pub const LEAVE: &str = "leave";
pub const AUTOSTART: &str = "autostart";
pub const CLOSE: &str = "close";

const DAY: f64 = 24.0 * 3600.0 * 1000.0;
/// More would push the entries off a small screen.
const SHOWN: usize = 4;

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Action {
    pub text: String,
    pub command: String,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Fact {
    pub icon: &'static str,
    pub text: String,
}

/// A window with one question.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Question {
    pub title: String,
    pub text: String,
    pub account_label: String,
    pub account: String,
    pub facts: Vec<Fact>,
    pub button: Action,
    pub busy: bool,
    pub cancel: Action,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Work {
    pub provider: String,
    pub title: String,
    pub text: String,
    pub stop: Action,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Item {
    pub icon: &'static str,
    pub text: String,
    /// "good", "attention" or "quiet"; empty for no dot.
    pub dot: &'static str,
    pub detail: String,
    /// Empty for a line that only says something.
    pub command: String,
    /// Only for what can be on or off.
    pub checked: Option<bool>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Menu {
    pub works: Vec<Work>,
    pub groups: Vec<Vec<Item>>,
}

fn name(provider: &str) -> &'static str {
    if provider == "claude" { "Claude" } else { "ChatGPT" }
}

fn item(icon: &'static str, text: String, command: &str) -> Item {
    Item { icon, text, command: command.into(), ..Item::default() }
}

/// What the connection is, in one line. It always leads somewhere: a line that
/// can do nothing is drawn so faintly by the system that nobody could read it.
fn standing(state: &State, words: &Words, now: f64) -> Item {
    let account = state.account.clone();
    let line = |text: String, dot, command: &str| Item { icon: "computer", text, dot, detail: account.clone(), command: command.into(), checked: None };
    match state.connection.as_str() {
        "ready" => line(words.ready(), "good", "web"),
        "connecting" => line(words.connecting(), "quiet", "web"),
        "offline" => line(words.offline(), "attention", "web"),
        "paused" => line(words.paused(), "quiet", "resume"),
        "signed_out" => line(words.signed_out(), "attention", "signin"),
        "disabled" => line(words.disabled(), "quiet", "web"),
        "update" => line(words.update(), "attention", "download"),
        "limited" => {
            let limited = state.limited.clone().unwrap_or_default();
            let detail = limited.until.map_or(String::new(), |until| words.until(system::local(until), until - now < DAY));
            Item { detail, ..line(words.limit(name(&limited.provider)), "attention", "web") }
        }
        "disconnected" if state.unfinished => Item { detail: words.again(), ..line(words.unfinished(), "attention", "disconnect") },
        // Only the person can take it off there, in the settings on consens.
        "disconnected" if state.listed => Item { detail: words.listed(), ..line(words.left(), "quiet", "web") },
        "disconnected" => line(if state.revoked { words.revoked() } else { words.disconnected() }, "quiet", "connect"),
        _ => line(words.starting(), "quiet", ""),
    }
}

pub fn menu(state: &State, now: f64) -> Menu {
    let words = Words::new(&state.language);
    let connected = !matches!(state.connection.as_str(), "" | "disconnected");
    let works = state
        .running
        .iter()
        .take(SHOWN)
        .map(|run| Work {
            provider: run.provider.clone(),
            title: if run.title.is_empty() { words.chat() } else { run.title.clone() },
            text: words.works(name(&run.provider), ((now - run.since).max(0.0) / 60_000.0) as u64),
            stop: Action { text: words.stop(&run.title), command: format!("stop_run {} {}", run.chat, run.request).trim_end().into() },
        })
        .collect();

    let mut first = vec![];
    if connected {
        first.push(item("folder", words.folder(), "folder"));
    }
    first.push(item("chat", words.web(), "web"));
    if connected {
        first.push(if state.connection == "paused" { item("play", words.resume(), "resume") } else { item("pause", words.pause(), "pause") });
    }
    let mut second = vec![standing(state, &words, now)];
    if connected {
        second.push(item("link", words.leave_item(), LEAVE));
    } else if state.step() == "browser" {
        second.push(item("link", words.browser(), "connect"));
    } else if state.connection == "disconnected" {
        second.push(item("link", words.connect_item(), "connect"));
    }
    let mut third = vec![];
    if !state.newest.is_empty() && state.connection != "update" {
        third.push(item("down", words.newer(), "download"));
    }
    if state.autostart.is_some() {
        third.push(Item { checked: state.autostart, ..item("power", words.autostart(), AUTOSTART) });
    }
    third.push(item("close", words.quit(), "quit"));
    Menu { works, groups: vec![first, second, third] }
}

pub fn pair(state: &State) -> Question {
    let words = Words::new(&state.language);
    let pairing = state.pairing.clone().unwrap_or_default();
    let cancel = Action { text: words.cancel(), command: "decline".into() };
    if pairing.step == "failed" {
        let text = match pairing.error.as_str() {
            "invalid_code" => words.failed_code(),
            "too_many_computers" => words.failed_many(),
            "rate_limited" => words.failed_often(),
            "disk_full" => words.failed_space(),
            "not_writable" => words.failed_folder(),
            _ => words.failed_network(),
        };
        return Question { title: words.failed_title(), text, button: Action { text: words.again(), command: "connect".into() }, cancel, ..Question::default() };
    }
    Question {
        title: words.connect_title(),
        account_label: words.account(),
        account: pairing.account,
        facts: vec![Fact { icon: "folder", text: words.fact_folder() }, Fact { icon: "lock", text: words.fact_keys() }],
        button: Action { text: words.connect(), command: "confirm".into() },
        busy: pairing.step == "connecting",
        cancel,
        ..Question::default()
    }
}

pub fn leave(state: &State) -> Question {
    let words = Words::new(&state.language);
    Question {
        title: words.leave_title(),
        text: words.leave_text(),
        button: Action { text: words.leave(), command: "disconnect".into() },
        cancel: Action { text: words.cancel(), command: CLOSE.into() },
        ..Question::default()
    }
}

pub fn question(kind: &str, state: &State) -> Question {
    if kind == LEAVE { leave(state) } else { pair(state) }
}

impl Question {
    pub fn allows(&self, command: &str) -> bool {
        !self.busy && [&self.button, &self.cancel].iter().any(|action| action.command == command)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn state(json: &str) -> State {
        serde_json::from_str(json).unwrap()
    }

    fn texts(menu: &Menu) -> Vec<Vec<String>> {
        menu.groups.iter().map(|group| group.iter().map(|item| item.text.clone()).collect()).collect()
    }

    #[test]
    fn the_menu_of_a_connected_computer() {
        let state = state(
            r#"{"language":"de","connection":"ready","account":"max@beispiel.de","autostart":true,
            "running":[{"chat":"c1","provider":"claude","since":0,"title":"Reiseplan Lissabon"},{"chat":"c2","provider":"chatgpt","since":7200000,"title":""}]}"#,
        );
        let menu = menu(&state, 125_000.0);
        assert_eq!((menu.works[0].title.as_str(), menu.works[0].text.as_str()), ("Reiseplan Lissabon", "Claude arbeitet seit 2 Min."));
        assert_eq!((menu.works[1].title.as_str(), menu.works[1].text.as_str()), ("Chat", "ChatGPT arbeitet"));
        let leave = format!("{} trennen …", crate::words::COMPUTER);
        assert_eq!(texts(&menu), [vec!["Ordner öffnen", "consens öffnen", "Pausieren"], vec!["Verbunden", &leave], vec!["Beim Anmelden starten", "Beenden"]]);
        assert_eq!((menu.groups[1][0].dot, menu.groups[1][0].detail.as_str()), ("good", "max@beispiel.de"));
        assert_eq!(menu.groups[2][0].checked, Some(true));
    }

    #[test]
    fn every_connection_has_a_line_and_a_way_on() {
        for (connection, dot, command) in [
            ("ready", "good", "web"),
            ("connecting", "quiet", "web"),
            ("offline", "attention", "web"),
            ("paused", "quiet", "resume"),
            ("signed_out", "attention", "signin"),
            ("disabled", "quiet", "web"),
            ("update", "attention", "download"),
            ("limited", "attention", "web"),
            ("disconnected", "quiet", "connect"),
            ("", "quiet", ""),
        ] {
            for language in ["de", "en"] {
                let menu = menu(&State { connection: connection.into(), language: language.into(), ..State::default() }, 0.0);
                let line = &menu.groups[1][0];
                assert_eq!((line.dot, line.command.as_str()), (dot, command), "{connection}");
                assert!(!line.text.is_empty());
                assert_eq!(menu.groups.iter().flatten().any(|item| item.command.is_empty()), connection.is_empty());
                let paused = menu.groups[0].iter().any(|item| item.command == "resume");
                assert_eq!(paused, connection == "paused");
            }
        }
        let limited = state(r#"{"language":"de","connection":"limited","limited":{"provider":"claude","until":3600000}}"#);
        let line = &menu(&limited, 0.0).groups[1][0];
        assert_eq!(line.text, "Claude-Limit erreicht");
        assert!(line.detail.starts_with("bis ") && line.detail.contains(':'));
        assert!(!menu(&limited, -2.0 * DAY).groups[1][0].detail.contains(':'));
    }

    #[test]
    fn a_window_can_only_ask_for_what_it_shows() {
        let asked = state(r#"{"language":"de","pairing":{"step":"confirm","account":"max@beispiel.de"}}"#);
        let view = question("pair", &asked);
        assert!(view.allows("confirm") && view.allows("decline"));
        assert!(!view.allows("disconnect") && !view.allows("quit") && !view.allows(""));
        let busy = state(r#"{"pairing":{"step":"connecting","account":"a@b.de"}}"#);
        assert!(!question("pair", &busy).allows("confirm"));
        assert!(question(LEAVE, &asked).allows("disconnect"));
    }

    #[test]
    fn a_computer_still_listed_at_consens_says_so_and_can_connect_again() {
        let left = state(r#"{"language":"de","connection":"disconnected","listed":true}"#);
        let menu = menu(&left, 0.0);
        let line = &menu.groups[1][0];
        assert_eq!((line.text.as_str(), line.detail.as_str(), line.command.as_str()), ("Getrennt", "Steht noch auf consens.io", "web"));
        assert_eq!(menu.groups[1][1].command, "connect");
    }

    #[test]
    fn a_disconnection_that_will_not_last_says_so_and_tries_again() {
        let left = state(r#"{"language":"de","connection":"disconnected","listed":true,"unfinished":true}"#);
        let line = &menu(&left, 0.0).groups[1][0];
        assert_eq!((line.text.as_str(), line.detail.as_str()), ("Trennen nicht abgeschlossen", "Erneut versuchen"));
        assert_eq!((line.dot, line.command.as_str()), ("attention", "disconnect"));
    }

    #[test]
    fn two_runs_of_one_chat_are_stopped_one_by_one() {
        let both = state(r#"{"connection":"ready","running":[{"chat":"c1","request":"r-1","provider":"claude"},{"chat":"c1","request":"review:1","provider":"chatgpt"}]}"#);
        let commands: Vec<_> = menu(&both, 0.0).works.into_iter().map(|work| work.stop.command).collect();
        assert_eq!(commands, ["stop_run c1 r-1", "stop_run c1 review:1"]);
        // A program from before names no request.
        assert_eq!(menu(&state(r#"{"running":[{"chat":"c1"}]}"#), 0.0).works[0].stop.command, "stop_run c1");
    }

    #[test]
    fn a_failed_attempt_says_what_to_do() {
        let mut texts = std::collections::HashSet::new();
        for error in ["network", "invalid_code", "too_many_computers", "rate_limited", "disk_full", "not_writable"] {
            let failed = State { pairing: Some(crate::state::Pairing { step: "failed".into(), error: error.into(), ..Default::default() }), ..State::default() };
            let question = pair(&failed);
            assert!(!question.text.is_empty() && question.account.is_empty());
            assert_eq!(question.button.command, "connect");
            assert!(texts.insert(question.text), "{error} says the same as another one");
        }
    }
}
