//! From the state to what the menu and the windows show. A window's page only
//! draws this, and may ask for nothing but the commands in it.
use serde::Serialize;
use serde_json::json;

use crate::questions::person;
use crate::state::{Asked, State, Wanted};
use crate::system;
use crate::words::Words;

/// Handled by the app itself; everything else goes to the program.
pub const LEAVE: &str = "leave";
/// Opens the window for one question of an AI, "hold <id>".
pub const HOLD: &str = "hold";
pub const ACCESS: &str = "access";
pub const AUTOSTART: &str = "autostart";
pub const CLOSE: &str = "close";
/// Windows that only the state opens.
pub const PAIR: &str = "pair";
pub const DEVICE: &str = "device";
pub const FOLDER: &str = "folder";
pub const COMMANDS: &str = "commands";
pub const TOOL: &str = "tool";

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

/// One of several ways to say yes. The button means the chosen one.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Choice {
    pub confirm: Option<String>,
    pub title: String,
    pub text: String,
    pub command: String,
}

/// A window with one question.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Question {
    pub access: bool,
    pub title: String,
    pub text: String,
    /// Whose account or device this is, in full.
    pub name: String,
    /// To be compared with the other device.
    pub code: String,
    /// A command or an address, exactly as it would be used.
    pub quote: String,
    /// Shown while the end of `quote` has not been seen.
    pub to_the_end: String,
    pub folder_label: String,
    pub folders: Vec<String>,
    pub choices: Vec<Choice>,
    pub full_access: Option<(String, String)>,
    pub back: String,
    pub change_access: String,
    pub next_step: String,
    pub facts: Vec<Fact>,
    pub button: Action,
    /// A second, wider yes.
    pub more: Option<Action>,
    pub busy: bool,
    pub cancel: Action,
    /// The return key does not answer it: whoever is typing must not agree by accident.
    pub careful: bool,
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
    match provider {
        "claude" => "Claude",
        "gemini" => "Gemini",
        _ => "ChatGPT",
    }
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
    if state.connection == "handover" {
        let retry = if state.autostart.is_none() { words.move_first() } else { words.login_needed() };
        return Menu { works: vec![], groups: vec![vec![item("power", words.handover(), ""), item("power", retry, AUTOSTART)], vec![item("close", words.quit(), "quit")]] };
    }
    let connected = !matches!(state.connection.as_str(), "" | "disconnected");
    let works = state
        .running
        .iter()
        .take(SHOWN)
        .map(|run| Work {
            provider: run.provider.clone(),
            title: if run.title.is_empty() { words.chat() } else { run.title.clone() },
            text: if run.waiting { words.waits(name(&run.provider)) } else { words.works(name(&run.provider), ((now - run.since).max(0.0) / 60_000.0) as u64) },
            stop: Action { text: words.stop(&run.title), command: format!("stop_run {} {}", run.chat, run.request).trim_end().into() },
        })
        .collect();

    let holds = state.person.iter().flat_map(|person| &person.holds).take(SHOWN);
    let waiting = holds
        .map(|asked| {
            let (text, command) = match &asked.hold.access {
                Some(access) => (if access.kind == "network" { words.see_address() } else { words.see_command() }, format!("{HOLD} {}", asked.hold.id)),
                // Answered where the rest of the conversation is.
                None => (words.see_question(), "web".into()),
            };
            Item { icon: "hand", text, dot: "attention", detail: asked.title.clone(), command, checked: None }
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
    if state.person.is_some() {
        second.push(item("lock", words.access_item(), ACCESS));
    }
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
        let title = if state.adopt && state.autostart == Some(false) { words.login_blocked() } else { words.autostart() };
        third.push(Item { checked: state.autostart, ..item("power", title, AUTOSTART) });
    }
    third.push(item("close", words.quit(), "quit"));
    let groups = [waiting, first, second, third].into_iter().filter(|group: &Vec<Item>| !group.is_empty()).collect();
    Menu { works, groups }
}

/// Three ways, starting with a new folder. `command` makes what each one says to the program.
fn levels(words: &Words, command: impl Fn(&str) -> String) -> Vec<Choice> {
    [("own", words.level_own(), words.level_own_text()), ("folder", words.level_folder(), words.level_folder_text()), ("all", words.level_all(), words.level_all_text())]
        .map(|(level, title, text)| Choice { title, text, command: command(level), confirm: (level == "all").then(|| words.confirm_all()) })
        .into()
}

/// What went wrong with the answer, in one sentence.
fn failure(words: &Words, problem: &str) -> String {
    match problem {
        "disk_full" => words.failed_space(),
        "missing" => words.folder_missing(),
        "blocked" => words.folder_blocked(),
        "remote" => words.folder_remote(),
        _ => words.failed_any(),
    }
}

pub fn pair(state: &State) -> Question {
    let words = Words::new(&state.language);
    let pairing = state.pairing.clone().unwrap_or_default();
    let cancel = Action { text: words.cancel(), command: format!("decline {}", pairing.id) };
    let here = !state.account.is_empty();
    if pairing.step == "failed" {
        let text = match pairing.error.as_str() {
            "invalid_code" | "used_code" | "expired_code" | "replaced_code" if here => words.failed_typed(),
            "invalid_code" | "used_code" | "expired_code" | "replaced_code" => words.failed_code(),
            "too_many_computers" => words.failed_many(),
            "rate_limited" => words.failed_often(),
            "disk_full" => words.failed_space(),
            "not_writable" => words.failed_folder(),
            _ => words.failed_network(),
        };
        // The next step is in the terminal or back in the browser.
        if here || matches!(pairing.error.as_str(), "too_many_computers" | "rate_limited") {
            return Question { title: words.failed_title(), text, button: Action { text: words.close(), command: cancel.command }, ..Question::default() };
        }
        return Question { title: words.failed_title(), text, button: Action { text: words.again(), command: "connect".into() }, cancel, ..Question::default() };
    }
    if !pairing.browser.is_empty() && pairing.number.is_empty() {
        return Question { title: words.update_pair(), text: words.update_pair_text(), button: Action { text: words.close(), command: cancel.command }, ..Question::default() };
    }
    let digits = pairing.number.replace(' ', "");
    let text = if !digits.is_empty() {
        words.compare()
    } else if here {
        format!("{} {}", words.replaces(&state.account), words.right_account())
    } else {
        words.right_account()
    };
    let mut choices = levels(&words, |level| {
        let proof = match (level, digits.is_empty()) {
            ("all", true) => "confirmed-2".into(),
            ("all", false) => format!("confirmed-2:{digits}"),
            _ => digits.clone(),
        };
        format!("confirm {level} {} {proof}", pairing.id).trim_end().into()
    });
    choices[2].text = words.pair_all_text();
    Question {
        title: words.connect_title(),
        name: pairing.account,
        folder_label: words.approved_folders(),
        folders: pairing.folders,
        code: pairing.number,
        text,
        careful: true,
        choices,
        full_access: Some((words.pair_full(), words.access_all())),
        back: words.pair_back(),
        change_access: words.pair_change(),
        next_step: if digits.is_empty() { String::new() } else { words.next_step() },
        facts: if pairing.browser.is_empty() { vec![] } else { vec![Fact { icon: "browser", text: format!("{}\n{}", pairing.browser, words.also_allowed()) }] },
        button: Action { text: if digits.is_empty() { words.connect() } else { words.match_account() }, command: String::new() },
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

/// The current grant is shown as text. No choice is made on behalf of the person.
fn access(state: &State) -> Question {
    let words = Words::new(&state.language);
    let most = state.person.as_ref().map_or("", |person| &person.most);
    let device = state.person.as_ref().map_or("", |person| &person.device);
    // Pairing keeps its three levels. Only an existing folder grant offers a default for all chats.
    let folder_auto = state.person.as_ref().filter(|_| most == "folder").and_then(|person| person.full_auto);
    let command = |level: &str| {
        let mut grant = if folder_auto.is_some() && matches!(level, "folder" | "auto") {
            json!({ "do": "grant", "device": device, "level": "folder", "folder_auto": level == "auto", "confirmed": level == "auto", "consent": if level == "auto" { 2 } else { 0 } })
        } else {
            json!({ "do": "grant", "device": device, "level": level, "confirmed": level == "all", "consent": if level == "all" { 2 } else { 0 } })
        };
        if let Some(person) = state.person.as_ref().filter(|person| !person.access_request.is_empty()) {
            grant["access_request"] = json!(person.access_request);
        }
        person(grant)
    };
    let mut choices = levels(&words, command);
    choices[2].text = words.access_all();
    choices[1].text = if folder_auto == Some(true) { words.auto_off() } else { words.access_folder() };
    if folder_auto == Some(false) {
        choices.insert(2, Choice { title: words.folder_auto(), text: words.folder_auto_text(), command: command("auto"), confirm: Some(words.confirm_auto()) });
    }
    let current = match most {
        "folder" if folder_auto == Some(true) => format!("{} · {}", words.level_folder(), words.auto_name()),
        "folder" => words.level_folder(),
        "all" => words.level_all(),
        "own" => words.level_own(),
        _ => String::new(),
    };
    Question {
        access: true,
        careful: true,
        title: words.access_title(),
        folder_label: words.approved_folders(),
        folders: state.person.iter().flat_map(|person| &person.folders).map(|folder| folder.path.clone()).collect(),
        name: state.account.clone(),
        text: if state.problem.is_empty() { words.access_text(&current) } else { failure(&words, &state.problem) },
        choices,
        button: Action { text: words.save(), command: String::new() },
        cancel: Action { text: words.cancel(), command: CLOSE.into() },
        ..Question::default()
    }
}

/// Whether the chats with a folder of their own may run commands there without asking.
fn commands(state: &State) -> Question {
    let words = Words::new(&state.language);
    let ids: Vec<&String> = state.person.iter().flat_map(|person| &person.commands).collect();
    let decline = person(json!({ "do": "decline" }));
    // Only the error is left of a question that is over.
    if ids.is_empty() {
        return Question { title: words.failed_title(), text: failure(&words, &state.problem), button: Action { text: words.close(), command: decline }, ..Question::default() };
    }
    let who: Vec<&str> = ids.iter().map(|id| name(id)).collect();
    // Measured on the Mac: what shields ChatGPT's commands there does not hide this.
    let reads = cfg!(target_os = "macos") && who.contains(&"ChatGPT");
    let text = if reads { format!("{}\n\n{}", words.commands_text(), words.commands_warn()) } else { words.commands_text() };
    Question {
        title: words.may_always_run(&who),
        text: if state.problem.is_empty() { text } else { failure(&words, &state.problem) },
        // The yes counts for those named above, also when the question has changed meanwhile.
        button: Action { text: words.allow(), command: person(json!({ "do": "commands", "ids": ids })) },
        cancel: Action { text: words.deny(), command: decline },
        careful: true,
        ..Question::default()
    }
}

/// Whether the chats on the whole computer may use one of the person's own skills or servers.
fn tool(state: &State) -> Question {
    let words = Words::new(&state.language);
    let Some(tool) = state.person.as_ref().and_then(|person| person.tool.as_ref()).filter(|tool| tool.id == state.about) else {
        return Question { title: words.failed_title(), text: failure(&words, &state.problem), button: Action { text: words.close(), command: CLOSE.into() }, ..Question::default() };
    };
    let skill = tool.kind == "skill";
    let (title, text) = if skill { (words.skill_title(), words.skill_text()) } else { (words.server_title(), words.server_text()) };
    let program = if tool.source == "claude" { "Claude Code" } else { "Codex" };
    let says = if skill { tool.text.clone() } else { String::new() };
    // With the command, and not among the facts, which are cut when they are long: nobody agrees to a name they have not seen.
    let given = if tool.given.is_empty() { String::new() } else { format!("\n\n{}", words.given(&tool.given.join(", "))) };
    Question {
        title,
        name: tool.name.clone(),
        text: if state.problem.is_empty() { text } else { failure(&words, &state.problem) },
        quote: if skill { String::new() } else { format!("{}{given}", tool.text) },
        to_the_end: words.to_the_end_on(),
        facts: facts([("chat", says), ("folder", words.set_up(program, &tool.place))]),
        button: Action { text: words.turn_on(), command: person(json!({ "do": "enable", "id": tool.id, "print": tool.print })) },
        cancel: Action { text: words.cancel(), command: person(json!({ "do": "decline" })) },
        careful: true,
        ..Question::default()
    }
}

fn device(state: &State) -> Question {
    let words = Words::new(&state.language);
    let waiting = state.person.iter().flat_map(|person| &person.waiting);
    let Some(device) = waiting.into_iter().find(|device| device.id == state.about) else {
        return Question { title: words.failed_title(), text: failure(&words, &state.problem), button: Action { text: words.close(), command: CLOSE.into() }, ..Question::default() };
    };
    Question {
        title: words.device_title(),
        name: device.name.clone(),
        code: device.code.clone(),
        text: words.device_text(),
        button: Action { text: words.allow(), command: person(json!({ "do": "approve", "id": device.id })) },
        cancel: Action { text: words.deny(), command: person(json!({ "do": "decline", "id": device.id })) },
        careful: true,
        ..Question::default()
    }
}

fn hold(state: &State) -> Question {
    let words = Words::new(&state.language);
    let holds = state.person.iter().flat_map(|person| &person.holds);
    let Some((asked, wanted)) = holds.into_iter().filter(|asked| asked.hold.id == state.about).find_map(|asked| Some((asked, asked.hold.access.as_ref()?))) else { return Question::default() };
    let answer = |action: &str| person(json!({ "do": "decide", "chat": asked.chat, "request": asked.request, "id": asked.hold.id, "action": action }));
    let provider = name(&asked.provider);
    let cancel = Action { text: if wanted.once { words.cancel() } else { words.deny() }, command: answer("deny") };
    let question = Question { access: true, careful: true, cancel, facts: around(&words, provider, asked, wanted), ..Question::default() };
    let problem = if state.problem.is_empty() { None } else { Some(failure(&words, &state.problem)) };
    if wanted.setup {
        return Question {
            title: words.setup_title(),
            text: problem.unwrap_or_else(|| words.setup_text()),
            quote: wanted.command.clone(),
            to_the_end: words.to_the_end(),
            button: Action { text: words.run_once(), command: answer("continue") },
            more: Some(Action { text: words.run_project(), command: answer("always") }),
            cancel: Action { text: words.skip_command(), command: answer("deny") },
            ..question
        };
    }
    if wanted.kind == "network" {
        let title = if wanted.page { words.may_read(provider) } else { words.may_open(provider) };
        return Question { title, text: problem.unwrap_or_else(|| words.address_text()), quote: wanted.host.clone(), button: Action { text: words.for_chat(), command: answer("continue") }, ..question };
    }
    Question {
        title: if wanted.once { words.merge_title() } else { words.may_run(provider) },
        text: problem.unwrap_or_else(|| if wanted.once { words.merge_text() } else { words.command_text() }),
        quote: wanted.command.clone(),
        to_the_end: words.to_the_end(),
        button: Action { text: if wanted.once && !wanted.target.is_empty() { words.merge_into(&wanted.target) } else { words.once() }, command: answer("continue") },
        more: (!wanted.once && !wanted.stays).then(|| Action { text: words.always(), command: answer("always") }),
        ..question
    }
}

/// Why, for which chat and where: beside the command, never instead of it.
fn around(words: &Words, provider: &str, asked: &Asked, wanted: &Wanted) -> Vec<Fact> {
    let why = if wanted.why.is_empty() { String::new() } else { words.says(provider, &wanted.why) };
    let outside = wanted.folder.starts_with('/') || std::path::Path::new(&wanted.folder).is_absolute();
    let folder = if outside { words.outside(&wanted.folder) } else { wanted.folder.clone() };
    facts([("chat", asked.title.clone()), ("folder", folder), ("why", why)])
}

/// Those there is something to say about.
fn facts<const N: usize>(all: [(&'static str, String); N]) -> Vec<Fact> {
    all.into_iter().filter(|(_, text)| !text.is_empty()).map(|(icon, text)| Fact { icon, text }).collect()
}

/// Above the folders in the system's own window: what is asked, or why the last one did not do.
pub fn folder(state: &State) -> (String, String) {
    let words = Words::new(&state.language);
    (if state.problem.is_empty() { words.folder_title() } else { failure(&words, &state.problem) }, words.folder_choose())
}

pub fn question(kind: &str, state: &State) -> Question {
    match kind {
        LEAVE => leave(state),
        ACCESS => access(state),
        COMMANDS => commands(state),
        TOOL => tool(state),
        DEVICE => device(state),
        HOLD => hold(state),
        _ => pair(state),
    }
}

impl Question {
    pub fn allows(&self, command: &str) -> bool {
        let offered = [&self.button, &self.cancel].into_iter().chain(&self.more).map(|action| &action.command).chain(self.choices.iter().map(|choice| &choice.command));
        !self.busy && !command.is_empty() && offered.into_iter().any(|one| one == command)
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
    fn a_failed_handover_offers_a_retry_without_claiming_to_be_connected() {
        for setting in [None, Some(false)] {
            let state = State { language: "de".into(), connection: "handover".into(), autostart: setting, ..State::default() };
            let shown = menu(&state, 0.0);
            assert_eq!(shown.groups[0][1].command, AUTOSTART);
            assert!(shown.groups[0][1].text.contains(if setting.is_some() { "Autostart" } else { "Programme" }));
            assert!(shown.groups.iter().flatten().all(|item| matches!(item.command.as_str(), "" | AUTOSTART | "quit")));
        }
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
        let asked = state(r#"{"language":"de","pairing":{"id":"attempt","step":"confirm","account":"max@beispiel.de","browser":"Mac, Safari","number":"1234 5678"}}"#);
        let view = question("pair", &asked);
        assert!(["confirm all attempt confirmed-2:12345678", "confirm folder attempt 12345678", "confirm own attempt 12345678", "decline attempt"].iter().all(|command| view.allows(command)));
        assert!(view.button.command.is_empty() && view.facts[0].text.starts_with("Mac, Safari"));
        assert_eq!(view.code, "1234 5678");
        assert!(view.next_step.contains("consens.io"));
        assert_eq!(view.button.text, "Zahl stimmt – Konto verbinden");
        assert_eq!(view.choices.iter().map(|one| one.title.as_str()).collect::<Vec<_>>(), ["Neuer Ordner", "Deine Ordner", "Ganzer Computer"]);
        assert!(!view.allows("confirm own attempt") && !view.allows("confirm folder attempt 11111111"));
        assert_eq!(view.choices[2].confirm.as_deref(), Some("Vollzugriff erlauben"));
        assert!(!view.allows("confirm all attempt") && !view.allows("confirm own old"));
        assert!(!view.allows("disconnect") && !view.allows("quit") && !view.allows(""));
        let busy = state(r#"{"pairing":{"step":"connecting","account":"a@b.de"}}"#);
        assert!(!question("pair", &busy).allows("confirm all"));
        assert!(question(LEAVE, &asked).allows("disconnect"));
        let previous = pair(&state(r#"{"pairing":{"id":"old","step":"confirm","browser":"Mac, Safari"}}"#));
        assert!(previous.choices.is_empty() && previous.button.command == "decline old");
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
    fn every_plan_goes_by_its_own_name() {
        assert_eq!(["claude", "chatgpt", "gemini"].map(name), ["Claude", "ChatGPT", "Gemini"]);
    }

    #[test]
    fn two_runs_of_one_chat_are_stopped_one_by_one() {
        let both = state(r#"{"connection":"ready","running":[{"chat":"c1","request":"r-1","provider":"claude"},{"chat":"c1","request":"review:1","provider":"chatgpt"}]}"#);
        let commands: Vec<_> = menu(&both, 0.0).works.into_iter().map(|work| work.stop.command).collect();
        assert_eq!(commands, ["stop_run c1 r-1", "stop_run c1 review:1"]);
        // A program from before names no request.
        assert_eq!(menu(&state(r#"{"running":[{"chat":"c1"}]}"#), 0.0).works[0].stop.command, "stop_run c1");
    }

    const ASKED: &str = r#"{"language":"de","connection":"ready","account":"a@b.de","about":"h1","running":[{"chat":"c1","request":"r1","provider":"claude","waiting":true}],
        "person":{"most":"folder","waiting":[{"id":"d1","name":"iPhone, Safari","code":"2871 8768"},{"id":"d2","name":"Zweites","code":"1111 2222"}],"holds":[
        {"chat":"c1","request":"r1","provider":"claude","title":"Kontaktseite","hold":{"id":"h1","access":{"kind":"command","command":"rm -rf <b>x</b>\n\"y\"","why":"Damit läuft es.","folder":"/Users/max/seite"}}},
        {"chat":"c2","request":"r2","provider":"chatgpt","title":"","hold":{"id":"h2","access":{"kind":"network","host":"registry.npmjs.org","page":true}}},
        {"chat":"c3","request":"r3","provider":"claude","title":"Frage","hold":{"id":"h3","kind":"ask","choices":["a"]}}]}}"#;

    #[test]
    fn merge_approval_names_the_actual_target() {
        let data = ASKED.replace(r#""kind":"command""#, r#""kind":"command","once":true,"target":"develop""#);
        let view = question(HOLD, &state(&data));
        assert_eq!(view.button.text, "Nach develop übernehmen");
        assert_eq!(view.cancel.text, "Abbrechen");
        assert!(view.more.is_none());
    }

    #[test]
    fn setup_approval_applies_to_one_project() {
        let data = ASKED.replace(r#""kind":"command""#, r#""kind":"command","setup":true"#).replace("/Users/max/seite", "Laden 42");
        let view = question(HOLD, &state(&data));
        assert_eq!(view.button.text, "Einmal ausführen");
        assert!(view.facts.iter().any(|fact| fact.icon == "folder" && fact.text == "Laden 42"));
        assert_eq!(view.more.unwrap().text, "In diesem Projekt immer ausführen");
        assert_eq!(view.cancel.text, "Ohne diesen Befehl fortfahren");
        assert!(view.text.contains("mit deinen Rechten"));
    }

    #[test]
    fn a_command_is_shown_whole_and_every_answer_names_exactly_this_question() {
        let view = question(HOLD, &state(ASKED));
        assert_eq!(view.quote, "rm -rf <b>x</b>\n\"y\"");
        assert_eq!(view.facts.iter().map(|fact| fact.text.as_str()).collect::<Vec<_>>(), ["Kontaktseite", "Außerhalb des Ordners: /Users/max/seite", "Claude: „Damit läuft es.“"]);
        for (action, command) in [("continue", &view.button.command), ("always", &view.more.as_ref().unwrap().command), ("deny", &view.cancel.command)] {
            let decision: serde_json::Value = serde_json::from_str(command.strip_prefix("person ").unwrap()).unwrap();
            assert_eq!(decision, json!({ "do": "decide", "chat": "c1", "request": "r1", "id": "h1", "action": action }));
            assert!(!command.contains('\n') && view.allows(command));
        }
        assert!(view.careful && !view.allows(&view.button.command.replace("h1", "h2")));

        let address = question(HOLD, &State { about: "h2".into(), ..state(ASKED) });
        assert_eq!((address.quote.as_str(), address.more.is_none(), address.facts.len()), ("registry.npmjs.org", true, 0));
        let command = question(HOLD, &State { about: "h2".into(), ..state(&ASKED.replace(r#","page":true"#, "")) });
        assert_ne!(address.title, command.title);
        // Settled meanwhile: nothing is left to agree to.
        assert!(!question(HOLD, &State { about: "h9".into(), ..state(ASKED) }).allows(""));
    }

    #[test]
    fn a_device_is_allowed_by_its_own_id_and_never_the_next_one() {
        let view = question(DEVICE, &State { about: "d1".into(), ..state(ASKED) });
        assert_eq!((view.name.as_str(), view.code.as_str(), view.careful), ("iPhone, Safari", "2871 8768", true));
        assert!(view.allows(r#"person {"do":"approve","id":"d1"}"#) && !view.allows(r#"person {"do":"approve","id":"d2"}"#));
        let failed = question(DEVICE, &State { about: "gone".into(), problem: "disk_full".into(), ..state(ASKED) });
        assert!(failed.code.is_empty() && failed.text.contains("Platz") && failed.button.command == CLOSE);
    }

    #[test]
    fn only_a_second_confirmation_enables_the_folder_default() {
        let view = question(ACCESS, &state(r#"{"person":{"most":"folder","full_auto":false}}"#));
        let extra = view.choices.iter().find(|choice| choice.title.to_lowercase().contains("full auto")).unwrap();
        assert!(extra.confirm.is_some() && view.button.command.is_empty());
        let on = question(ACCESS, &state(r#"{"person":{"most":"folder","full_auto":true}}"#));
        assert!(on.button.command.is_empty() && on.text.contains("Full"));
        assert!(on.choices.iter().any(|choice| choice.confirm.is_none() && choice.command.contains("folder") && choice.text.contains("off")));
        assert!(view.choices.last().unwrap().text.contains("delete"));
        assert!(extra.command.contains("\"consent\":2"));
    }

    #[test]
    fn each_grant_belongs_to_the_request_on_screen() {
        let asked = state(r#"{"person":{"most":"folder","full_auto":false,"question":"access","access_request":"one"}}"#);
        let view = question(ACCESS, &asked);
        assert_eq!(view.choices.len(), 4);
        assert!(view.choices.iter().all(|choice| choice.command.contains(r#""access_request":"one""#)));
    }

    #[test]
    fn both_local_choices_list_the_folders_for_that_account() {
        let pair = state(r#"{"language":"de","pairing":{"step":"confirm","folders":["/Musik"]}}"#);
        let change = state(r#"{"language":"en","person":{"most":"own","folders":[{"path":"/Music"}]}}"#);
        assert_eq!(question(PAIR, &pair).folders, ["/Musik"]);
        assert!(question(PAIR, &pair).folder_label.contains("Deine Ordner"));
        assert_eq!(question(ACCESS, &change).folders, ["/Music"]);
        assert!(question(ACCESS, &change).folder_label.contains("Your folders"));
    }

    #[test]
    fn the_access_window_waits_for_a_choice_even_when_a_level_was_granted() {
        for most in ["", "other", "own", "folder", "all"] {
            let view = question(ACCESS, &state(&format!(r#"{{"person":{{"most":"{most}"}}}}"#)));
            assert!(view.button.command.is_empty() && !view.allows(""));
            assert!(view.choices.iter().all(|choice| view.allows(&choice.command)));
        }
    }

    #[test]
    fn the_window_for_commands_names_whose_and_what_they_can_read() {
        let asked = |who: &str| question(COMMANDS, &state(&format!(r#"{{"language":"de","person":{{"question":"commands","commands":{who}}}}}"#)));
        let both = asked(r#"["claude","chatgpt"]"#);
        assert!(both.careful && both.title.starts_with("Dürfen Claude und ChatGPT"));
        assert!(both.allows(r#"person {"do":"commands","ids":["claude","chatgpt"]}"#) && both.allows(r#"person {"do":"decline"}"#));
        assert_eq!(both.text.contains("Umgebungsvariablen"), cfg!(target_os = "macos"));
        let claude = asked(r#"["claude"]"#);
        assert!(claude.title.starts_with("Darf Claude ") && !claude.text.contains("Umgebungsvariablen"));
        assert!(claude.allows(r#"person {"do":"commands","ids":["claude"]}"#) && !claude.allows(&both.button.command));
        let over = question(COMMANDS, &State { problem: "disk_full".into(), ..state(r#"{"language":"de","person":{"most":"own"}}"#) });
        assert!(over.button.command == r#"person {"do":"decline"}"# && over.title == "Das hat nicht geklappt");
    }

    #[test]
    fn a_tool_is_shown_as_it_would_start_and_the_yes_is_for_exactly_that() {
        let asked = |tool: &str| question(TOOL, &state(&format!(r#"{{"language":"de","about":"t1","person":{{"question":"tool","tool":{tool}}}}}"#)));
        let server = asked(r#"{"id":"t1","print":"abc","kind":"server","name":"docs","source":"codex","place":"/Users/max/seite","text":"npx docs --fast","given":["DOCS_KEY","HOME_URL"]}"#);
        assert_eq!((server.name.as_str(), server.quote.as_str(), server.careful), ("docs", "npx docs --fast\n\nBekommt: DOCS_KEY, HOME_URL", true));
        assert_eq!(server.facts.iter().map(|fact| fact.text.as_str()).collect::<Vec<_>>(), ["Aus dem Projekt /Users/max/seite"]);
        assert_eq!(asked(r#"{"id":"t1","kind":"server","text":"npx docs"}"#).quote, "npx docs");
        // Hundreds of names are all in the box that has to be read to its end.
        let names: Vec<String> = (0..300).map(|i| format!("KEY_{i}")).collect();
        let many = asked(&format!(r#"{{"id":"t1","kind":"server","text":"npx docs","given":{names:?}}}"#));
        assert!(names.iter().all(|name| many.quote.contains(name.as_str())) && !many.to_the_end.is_empty());
        assert!(server.allows(r#"person {"do":"enable","id":"t1","print":"abc"}"#) && server.allows(r#"person {"do":"decline"}"#));
        assert!(!server.allows(r#"person {"do":"enable","id":"t1","print":"abd"}"#));
        let skill = asked(r#"{"id":"t1","print":"abc","kind":"skill","name":"briefe","source":"claude","text":"Schreibt Briefe."}"#);
        assert!(skill.quote.is_empty() && skill.title != server.title && skill.text != server.text);
        assert_eq!(skill.facts.iter().map(|fact| fact.text.as_str()).collect::<Vec<_>>(), ["Schreibt Briefe.", "Eingerichtet in Claude Code"]);
        // Another one is asked about by now: this window agrees to nothing.
        let other = asked(r#"{"id":"t2","print":"abc","kind":"skill"}"#);
        assert!(other.button.command == CLOSE && !other.allows(r#"person {"do":"enable","id":"t2","print":"abc"}"#));
    }

    #[test]
    fn a_second_connection_says_that_the_first_one_ends() {
        let asked = |step: &str| pair(&state(&format!(r#"{{"language":"de","account":"alt@b.de","pairing":{{"id":"current","step":"{step}","account":"neu@b.de","error":"invalid_code"}}}}"#)));
        let view = asked("confirm");
        assert!(view.careful && view.name == "neu@b.de" && view.text.contains("alt@b.de"));
        // Trying again would begin in the browser, which is not where this came from.
        let failed = asked("failed");
        assert!(failed.button.command == "decline current" && !failed.allows("connect") && failed.cancel.text.is_empty());
    }

    #[test]
    fn what_waits_for_the_person_stands_on_top_of_the_menu() {
        let menu = menu(&state(ASKED), 0.0);
        assert_eq!(menu.works[0].text, "Claude wartet auf dich");
        assert_eq!(menu.groups[0].iter().map(|item| item.command.as_str()).collect::<Vec<_>>(), ["hold h1", "hold h2", "web"]);
        assert!(menu.groups[2].iter().any(|item| item.command == ACCESS));
    }

    #[test]
    fn a_failed_attempt_says_what_to_do() {
        let mut texts = std::collections::HashSet::new();
        for error in ["network", "invalid_code", "too_many_computers", "rate_limited", "disk_full", "not_writable"] {
            let failed = State { pairing: Some(crate::state::Pairing { step: "failed".into(), error: error.into(), ..Default::default() }), ..State::default() };
            let question = pair(&failed);
            assert!(!question.text.is_empty() && question.name.is_empty());
            if matches!(error, "too_many_computers" | "rate_limited") {
                assert!(question.button.command.starts_with("decline ") && question.cancel.text.is_empty());
            } else {
                assert_eq!(question.button.command, "connect");
            }
            assert!(texts.insert(question.text), "{error} says the same as another one");
        }
    }
}
