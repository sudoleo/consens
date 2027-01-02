//! When a window opens by itself, how long it stays, and what closing it means.
//! What it shows is in view.rs.
use serde_json::json;

use crate::state::State;
use crate::view::{ACCESS, COMMANDS, DEVICE, FOLDER, HOLD, LEAVE, PAIR, TOOL};

/// Who wanted to see it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Why {
    /// A page asks, or this computer was connected before there was a choice.
    Asked,
    First,
    /// The person, in the menu or by connecting from here.
    Chosen,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Shown {
    pub kind: &'static str,
    /// Which device or which question of an AI.
    pub about: String,
    pub why: Why,
    pub request: String,
    /// How many decisions there had been when it opened: only a later one is about it.
    pub count: u64,
}

impl Shown {
    pub fn new(kind: &'static str, about: &str, why: Why, state: &State) -> Self {
        let about = if kind == ACCESS { state.person.as_ref().map_or("", |person| person.device.as_str()) } else { about };
        let request = state.person.as_ref().filter(|_| kind == ACCESS && why == Why::Asked).map(|person| person.access_request.clone()).unwrap_or_default();
        Self { kind, about: about.into(), why, request, count: state.count() }
    }

    /// Opened by nobody at this computer, so it must not take the keyboard from what they are typing.
    pub fn quiet(&self) -> bool {
        self.why != Why::Chosen
    }

    pub fn same(&self, other: &Self) -> bool {
        (self.kind, &self.about, &self.request, self.count) == (other.kind, &other.about, &other.request, other.count)
    }

    /// Why the last decision made in it did not count.
    pub fn problem<'a>(&self, state: &'a State) -> &'a str {
        match &state.decided {
            // Settled by somebody else meanwhile: nothing to try again.
            Some(last) if last.error == "over" => "",
            // This one ends with every choice and is opened again for the next.
            Some(last) if self.kind == FOLDER && last.what == "folder" => &last.error,
            Some(last) if self.kind != FOLDER && last.count > self.count => &last.error,
            _ => "",
        }
    }

    pub fn stays(&self, state: &State) -> bool {
        let Some(person) = &state.person else {
            return match self.kind {
                PAIR => state.asks() && state.pairing.as_ref().is_some_and(|pair| pair.id == self.about),
                LEAVE => !state.account.is_empty(),
                _ => false,
            };
        };
        let problem = !self.problem(state).is_empty();
        match self.kind {
            PAIR => state.asks() && state.pairing.as_ref().is_some_and(|pair| pair.id == self.about),
            LEAVE => !state.account.is_empty(),
            ACCESS if person.device != self.about => false,
            ACCESS if self.why == Why::Asked && self.request != person.access_request => false,
            ACCESS => {
                problem
                    || match self.why {
                        Why::Asked => person.question == ACCESS,
                        Why::First => person.most.is_empty(),
                        Why::Chosen => state.count() == self.count,
                    }
            }
            FOLDER => person.question == FOLDER,
            COMMANDS => problem || person.question == COMMANDS,
            TOOL => problem || state.tool() == self.about,
            DEVICE => problem || !person.waiting.is_empty(),
            HOLD => person.holds.iter().any(|asked| asked.hold.id == self.about),
            _ => false,
        }
    }

    /// What the program hears when the window is closed without an answer.
    pub fn closed(&self, state: &State) -> Option<String> {
        match (self.kind, self.why) {
            (PAIR, _) => self.stays(state).then(|| format!("decline {}", self.about)),
            (ACCESS, _) if !self.stays(state) => None,
            (ACCESS, Why::Asked) if !self.request.is_empty() => Some(person(json!({ "do": "decline", "access_request": self.request }))),
            (FOLDER | COMMANDS, _) | (ACCESS, Why::Asked) => Some(person(json!({ "do": "decline" }))),
            // As it was before anybody asked, and nobody asks again.
            (ACCESS, Why::First) => Some(person(json!({ "do": "grant", "level": "own", "device": self.about, "first": true }))),
            // Another one may be asked about by now.
            (TOOL, _) => (state.tool() == self.about).then(|| person(json!({ "do": "decline" }))),
            (DEVICE, _) => Some(person(json!({ "do": "decline", "id": self.about }))),
            // The page still asks the same.
            _ => None,
        }
    }
}

pub fn person(decision: serde_json::Value) -> String {
    format!("person {decision}")
}

/// Whether nobody has said yet how far the chats of this connection may go. Another connection, also one made in a terminal, begins without an answer.
pub fn anew(before: &State, now: &State) -> bool {
    let open = |state: &State| state.person.as_ref().is_some_and(|person| person.most.is_empty());
    open(now) && !open(before)
}

/// What has to be asked now, the most urgent first.
pub fn due(state: &State, first: bool) -> Option<Shown> {
    if state.asks() {
        let why = if state.begun_here() { Why::Chosen } else { Why::Asked };
        return Some(Shown::new(PAIR, &state.pairing.as_ref()?.id, why, state));
    }
    let person = state.person.as_ref()?;
    match person.question.as_str() {
        FOLDER => return Some(Shown::new(FOLDER, "", Why::Asked, state)),
        ACCESS => return Some(Shown::new(ACCESS, "", Why::Asked, state)),
        COMMANDS if !person.commands.is_empty() => return Some(Shown::new(COMMANDS, "", Why::Asked, state)),
        TOOL if !state.tool().is_empty() => return Some(Shown::new(TOOL, state.tool(), Why::Asked, state)),
        _ => {}
    }
    if let Some(device) = person.waiting.first() {
        return Some(Shown::new(DEVICE, &device.id, Why::Asked, state));
    }
    (first && person.most.is_empty()).then(|| Shown::new(ACCESS, "", Why::First, state))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn state(json: &str) -> State {
        serde_json::from_str(&format!(r#"{{"connection":"ready","account":"a@b.de",{}"#, &json[1..])).unwrap()
    }

    #[test]
    fn a_window_opens_for_a_question_a_device_and_once_after_the_update() {
        let kind = |json: &str, first| due(&state(json), first).map(|shown| (shown.kind, shown.why));
        assert_eq!(kind(r#"{"person":{"most":"","question":""}}"#, true), Some((ACCESS, Why::First)));
        assert_eq!(kind(r#"{"person":{"most":"","question":""}}"#, false), None);
        assert_eq!(kind(r#"{"person":{"most":"own","question":"access"}}"#, false), Some((ACCESS, Why::Asked)));
        assert_eq!(kind(r#"{"person":{"most":"folder","question":"folder","waiting":[{"id":"d1"}]}}"#, false), Some((FOLDER, Why::Asked)));
        assert_eq!(kind(r#"{"person":{"most":"all","waiting":[{"id":"d1"}]}}"#, false), Some((DEVICE, Why::Asked)));
        // An AI's question stands on the page and in the menu, but opens nothing.
        assert_eq!(kind(r#"{"person":{"most":"all","holds":[{"hold":{"id":"h1"}}]}}"#, true), None);
        assert_eq!(kind(r#"{"person":null}"#, true), None);
        assert_eq!(kind(r#"{"pairing":{"step":"confirm"},"person":null}"#, true), Some((PAIR, Why::Asked)));
    }

    #[test]
    fn a_connection_from_a_terminal_does_not_take_the_keyboard() {
        let pairing = |account: &str, browser: &str| {
            let json = format!(r#"{{"account":"{account}","person":{{"most":"all"}},"pairing":{{"step":"confirm","account":"new@b.de","browser":"{browser}"}}}}"#);
            due(&serde_json::from_str(&json).unwrap(), true).map(|shown| (shown.kind, shown.quiet()))
        };
        assert_eq!(pairing("", "Mac, Safari"), Some((PAIR, false)));
        assert_eq!(pairing("", ""), Some((PAIR, true)));
        assert_eq!(pairing("a@b.de", ""), Some((PAIR, true)));
    }

    #[test]
    fn commands_are_asked_about_until_the_question_is_gone() {
        let asked = state(r#"{"person":{"most":"own","question":"commands","commands":["chatgpt"]}}"#);
        let shown = due(&asked, false).unwrap();
        assert_eq!((shown.kind, shown.quiet(), shown.closed(&asked).unwrap().as_str()), (COMMANDS, true, r#"person {"do":"decline"}"#));
        assert!(shown.stays(&asked) && !shown.stays(&state(r#"{"person":{"most":"own"}}"#)));
        let failed = state(r#"{"person":{"most":"own"},"decided":{"do":"commands","error":"disk_full","count":1}}"#);
        assert!(shown.stays(&failed));
        assert_eq!(due(&state(r#"{"person":{"most":"own","question":"commands"}}"#), false), None);
    }

    #[test]
    fn a_tool_is_asked_about_until_its_own_question_is_gone() {
        let about = |id: &str| state(&format!(r#"{{"person":{{"most":"all","question":"tool","tool":{{"id":"{id}"}}}}}}"#));
        let asked = about("t1");
        let shown = due(&asked, false).unwrap();
        assert_eq!((shown.kind, shown.about.as_str(), shown.quiet()), (TOOL, "t1", true));
        assert_eq!(shown.closed(&asked).unwrap(), r#"person {"do":"decline"}"#);
        // The next question is not this window's, and closing it says no to nothing.
        assert!(shown.stays(&asked) && !shown.stays(&about("t2")) && shown.closed(&about("t2")).is_none());
        let settled = state(r#"{"person":{"most":"all"},"decided":{"do":"enable","error":"over","count":1}}"#);
        assert!(!shown.stays(&settled) && shown.closed(&settled).is_none());
        assert!(shown.stays(&state(r#"{"person":{"most":"all"},"decided":{"do":"enable","error":"disk_full","count":1}}"#)));
        assert_eq!(due(&state(r#"{"person":{"most":"all","question":"tool"}}"#), false), None);
    }

    #[test]
    fn a_new_connection_is_asked_about_again() {
        let (none, all, open) = (state(r#"{"person":null}"#), state(r#"{"person":{"most":"all"}}"#), state(r#"{"person":{"most":""}}"#));
        assert!(anew(&none, &open) && anew(&all, &open));
        // A choice that could not be saved must not bring the window back again and again.
        assert!(!anew(&open, &open) && !anew(&open, &all) && !anew(&open, &none));
    }

    #[test]
    fn a_late_close_never_declines_the_next_pairing() {
        let first = state(r#"{"pairing":{"id":"a","step":"confirm"}}"#);
        let next = state(r#"{"pairing":{"id":"b","step":"confirm"}}"#);
        let shown = due(&first, true).unwrap();
        assert_eq!(shown.closed(&first).as_deref(), Some("decline a"));
        assert!(!shown.stays(&next) && shown.closed(&next).is_none());
    }

    #[test]
    fn only_a_current_access_request_can_be_answered_or_declined() {
        let first = state(r#"{"person":{"device":"d1","most":"own","question":"access","access_request":"one"}}"#);
        let next = state(r#"{"person":{"device":"d1","most":"own","question":"access","access_request":"two"}}"#);
        let over = state(r#"{"person":{"device":"d1","most":"own"}}"#);
        let shown = due(&first, false).unwrap();
        assert_eq!(shown.closed(&first).as_deref(), Some(r#"person {"access_request":"one","do":"decline"}"#));
        assert!(!shown.stays(&over) && shown.closed(&over).is_none());
        assert!(!shown.stays(&next) && shown.closed(&next).is_none());
        assert!(!shown.same(&due(&next, false).unwrap()));
        assert!(Shown::new(ACCESS, "", Why::Chosen, &first).stays(&over));
    }

    #[test]
    fn closing_an_old_access_question_leaves_the_new_choice_alone() {
        let first = state(r#"{"person":{"device":"d1","most":""}}"#);
        let shown = due(&first, true).unwrap();
        let other = state(r#"{"person":{"device":"d2","most":""}}"#);
        let chosen = state(r#"{"person":{"device":"d1","most":"all"}}"#);
        assert!(shown.closed(&other).is_none());
        assert!(shown.closed(&chosen).is_none());
    }

    #[test]
    fn closing_is_a_no_and_never_more_than_before() {
        let asked = state(r#"{"person":{"most":"","question":"access","waiting":[{"id":"d1"}]}}"#);
        let closed = |kind, about: &str, why| Shown::new(kind, about, why, &asked).closed(&asked);
        assert_eq!(closed(ACCESS, "", Why::Asked).unwrap(), r#"person {"do":"decline"}"#);
        assert_eq!(closed(ACCESS, "", Why::First).unwrap(), r#"person {"device":"","do":"grant","first":true,"level":"own"}"#);
        assert_eq!(closed(DEVICE, "d1", Why::Asked).unwrap(), r#"person {"do":"decline","id":"d1"}"#);
        assert_eq!(closed(FOLDER, "", Why::Asked).unwrap(), r#"person {"do":"decline"}"#);
        assert_eq!((closed(ACCESS, "", Why::Chosen), closed(HOLD, "h1", Why::Chosen), closed(LEAVE, "", Why::Chosen)), (None, None, None));
    }

    #[test]
    fn a_window_goes_when_its_question_is_settled_and_stays_when_the_answer_did_not_count() {
        let before = state(r#"{"person":{"most":"all","holds":[{"hold":{"id":"h1"}}]},"decided":{"do":"grant","error":"","count":1}}"#);
        let (access, hold) = (Shown::new(ACCESS, "", Why::Chosen, &before), Shown::new(HOLD, "h1", Why::Chosen, &before));
        assert!(access.stays(&before) && hold.stays(&before) && access.problem(&before).is_empty());
        let settled = state(r#"{"person":{"most":"folder","holds":[{"hold":{"id":"h2"}}]},"decided":{"do":"grant","error":"","count":2}}"#);
        assert!(!access.stays(&settled) && !hold.stays(&settled));
        let full = state(r#"{"person":{"most":"all"},"decided":{"do":"grant","error":"disk_full","count":2}}"#);
        assert!(access.stays(&full) && access.problem(&full) == "disk_full");

        // The program forgets the device before it finds the disk full; the person still hears it.
        let asked = state(r#"{"person":{"most":"all","waiting":[{"id":"d1"}]}}"#);
        let device = Shown::new(DEVICE, "d1", Why::Asked, &asked);
        assert!(device.stays(&asked) && device.stays(&full));
        assert!(!device.stays(&state(r#"{"person":{"most":"all"},"decided":{"do":"approve","error":"over","count":1}}"#)));
        assert!(!device.stays(&state(r#"{"person":null}"#)));

        let blocked = state(r#"{"person":{"most":"all","question":"folder"},"decided":{"do":"folder","error":"blocked","count":3}}"#);
        assert_eq!(due(&blocked, false).unwrap().problem(&blocked), "blocked");
    }

    #[test]
    fn only_what_the_person_opened_may_take_the_keyboard() {
        let state = state(r#"{"person":null}"#);
        let quiet = |kind, why| Shown::new(kind, "", why, &state).quiet();
        assert!(quiet(DEVICE, Why::Asked) && quiet(FOLDER, Why::Asked) && quiet(ACCESS, Why::First) && quiet(ACCESS, Why::Asked));
        assert!(!quiet(ACCESS, Why::Chosen) && !quiet(HOLD, Why::Chosen) && !quiet(LEAVE, Why::Chosen) && !quiet(PAIR, Why::Chosen));
    }
}
