//! The process that stays: the symbol, the program behind it, and a window when there is something to see or to ask.
use std::io::{BufRead, BufReader, Write};
use std::process::{Child, Command, Stdio};
use std::sync::Arc;
use std::time::Instant;

use tao::event::{Event, StartCause};
use tao::event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy};
use tray_icon::menu::{Menu, MenuEvent};
use tray_icon::{TrayIcon, TrayIconEvent};

use crate::menu;
use crate::program::{self, Next, Program};
use crate::questions::{self, Shown, Why};
use crate::state::State;
use crate::system::{self, Awake};
use crate::view::{self, ACCESS, AUTOSTART, DEVICE, FOLDER, HOLD, LEAVE, PAIR};

enum News {
    Program(program::News),
    /// The pointer is on its way to the symbol.
    Near,
    Chosen(String),
    Window(u64, String),
    WindowEnded(u64),
}

struct Open {
    shown: Shown,
    /// The folder window ends with its answer.
    answered: bool,
    id: u64,
    child: Child,
}

struct Stay {
    tell: EventLoopProxy<News>,
    program: Program,
    state: State,
    tray: Option<TrayIcon>,
    look: Look,
    open: Option<Open>,
    windows: u64,
    /// Closed by the person; the state that no longer asks is still on its way.
    closed: Option<Shown>,
    /// How far the chats may go has not been asked yet: after an update, or for a new connection.
    first: bool,
    /// The one the system may be showing right now must not go away under it.
    menus: [Option<Menu>; 2],
    begun: bool,
    reported: Option<Option<bool>>,
    awake: Awake,
    again: Option<Instant>,
    leaving: bool,
}

pub(crate) fn after_exit(program: &mut Program, code: Option<i32>, begun: bool, trial: bool) -> Next {
    let result = program.ended(code.filter(|code| *code != program::ALREADY || begun || !trial));
    #[cfg(target_os = "macos")]
    {
        let result = if !begun && trial && code != Some(program::ALREADY) { Next::Quit } else { result };
        // The terminal service goes on and begins with the computer itself.
        if result == Next::Quit && std::mem::take(&mut program.registered) {
            #[cfg(not(test))]
            system::set_autostart(false);
        }
        result
    }
    #[cfg(not(target_os = "macos"))]
    result
}

impl Stay {
    fn start(&mut self) {
        self.again = None;
        self.reported = None;
        #[cfg(target_os = "macos")]
        match system::Adoption::prepare(&mut self.program.registered) {
            Ok(adoption) => self.program.adoption = adoption,
            Err(()) => {
                self.state.connection = "handover".into();
                self.refresh_menu();
                self.show();
                return;
            }
        }
        let tell = self.tell.clone();
        if !self.program.start(move |news| {
            let _ = tell.send_event(News::Program(news));
        }) {
            self.ended(None);
        }
    }

    fn ended(&mut self, code: Option<i32>) {
        match after_exit(&mut self.program, code, self.begun, system::on_trial()) {
            Next::Quit => self.leaving = true,
            Next::Again(wait) => {
                self.again = Some(Instant::now() + wait);
                self.state = State { language: self.state.language.clone(), autostart: self.state.autostart, shown: self.state.shown, ..State::default() };
                self.changed();
            }
        }
    }

    fn told(&mut self, line: &str) {
        let Ok(state) = serde_json::from_str::<State>(line) else { return };
        let before = std::mem::replace(&mut self.state, state);
        self.state.autostart = system::autostart();
        self.first |= questions::anew(&before, &self.state);
        // Somebody started the app a second time and wants to see it.
        let show = self.begun && self.state.shown > before.shown;
        if !self.begun {
            self.begun = true;
            system::proven();
            if self.state.fresh {
                self.program.send("connect");
            }
        }
        if let Some(on) = self.state.autostart_after(&before)
            && self.state.autostart != Some(on)
        {
            system::set_autostart(on);
            self.state.autostart = system::autostart();
        }
        if self.state.running.len() != before.running.len()
            && let Some(mains) = system::mains()
        {
            self.program.send(if mains { "power mains" } else { "power battery" });
        }
        self.changed();
        if show {
            self.show();
        }
    }

    /// Everything outside follows the state.
    fn changed(&mut self) {
        self.awake.set(!self.state.running.is_empty());
        self.windows();
        self.refresh_menu();
    }

    /// One at a time. What the person has open stays; only a new connection does not wait.
    fn windows(&mut self) {
        if self.open.as_ref().is_some_and(|open| !open.shown.stays(&self.state)) {
            self.close();
        }
        let due = questions::due(&self.state, self.first);
        if self.closed.as_ref().is_some_and(|closed| due.as_ref().is_none_or(|due| !due.same(closed))) {
            self.closed = None;
        }
        match (&mut self.open, due) {
            (Some(open), Some(due)) if due.kind == PAIR && open.shown.kind != PAIR => self.show_window(due),
            (None, Some(due)) if self.closed.is_none() => self.show_window(due),
            (Some(open), due) => {
                // The next device takes the place of the one that has its answer.
                if let Some(due) = due.filter(|due| (due.kind, open.shown.kind) == (DEVICE, DEVICE) && open.shown.problem(&self.state).is_empty()) {
                    open.shown = due;
                }
                self.renew();
            }
            _ => {}
        }
    }

    fn line(&self) -> String {
        let Some(open) = &self.open else { return String::new() };
        let state = State { about: open.shown.about.clone(), problem: open.shown.problem(&self.state).into(), ..self.state.clone() };
        serde_json::to_string(&state).unwrap_or_default()
    }

    fn renew(&mut self) {
        let line = self.line();
        if let Some(input) = self.open.as_mut().and_then(|open| open.child.stdin.as_mut()) {
            let _ = writeln!(input, "{line}");
        }
    }

    fn show_window(&mut self, shown: Shown) {
        self.close();
        self.first &= shown.why != Why::First;
        let mut unavailable = || {
            if shown.kind == PAIR {
                self.program.send(&format!("decline {} window", shown.about));
            }
        };
        let Ok(exe) = std::env::current_exe() else { return unavailable() };
        let mut command = Command::new(exe);
        command.args(["--window", shown.kind]).args(shown.quiet().then_some("quiet")).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
        let Ok(mut child) = command.spawn() else { return unavailable() };
        self.windows += 1;
        let (id, tell, output) = (self.windows, self.tell.clone(), child.stdout.take());
        std::thread::spawn(move || {
            for line in output.into_iter().flat_map(|output| BufReader::new(output).lines()).map_while(Result::ok) {
                let _ = tell.send_event(News::Window(id, line));
            }
            let _ = tell.send_event(News::WindowEnded(id));
        });
        self.open = Some(Open { shown, answered: false, id, child });
        self.renew();
    }

    /// The window closes when its input ends.
    fn close(&mut self) {
        if let Some(mut open) = self.open.take() {
            drop(open.child.stdin.take());
            self.after(open);
        }
    }

    fn after(&mut self, mut open: Open) {
        std::thread::spawn(move || open.child.wait());
    }

    /// The symbol and the menu behind it.
    fn refresh_menu(&mut self) {
        let look = (!matches!(self.state.connection.as_str(), "ready" | "limited"), system::pale_symbol());
        if look != self.look
            && let Some(tray) = &self.tray
        {
            let (rgba, width, height) = mark(look);
            system::repaint(tray, rgba, width, height);
            self.look = look;
        }
        self.state.autostart = system::autostart();
        if self.reported != Some(self.state.autostart) {
            self.reported = Some(self.state.autostart);
            self.program.send(match self.state.autostart {
                Some(true) => "autostart on",
                Some(false) => "autostart off",
                None => "autostart unknown",
            });
        }
        if self.state.adopt && self.state.autostart == Some(true) {
            #[cfg(target_os = "macos")]
            if let Some(adoption) = self.program.adoption.take() {
                adoption.finish();
                self.program.registered = false;
            }
            self.program.send("adopted");
        }
        let menu = menu::build(&view::menu(&self.state, system::now()));
        if let Some(tray) = &self.tray {
            tray.set_menu(Some(Box::new(menu.clone())));
        }
        self.menus = [Some(menu), self.menus[0].take()];
    }

    fn near(&mut self) {
        // Waiting for a quiet moment after the start of the computer ends when somebody looks.
        if !self.begun && self.again.is_some() {
            self.start();
        }
        self.program.send("seen");
        self.refresh_menu();
    }

    /// The app was started a second time.
    fn show(&mut self) {
        match self.open {
            Some(_) => self.renew(),
            None if self.state.connection == "disconnected" => self.program.send("connect"),
            None => {
                self.refresh_menu();
                if let Some(tray) = &self.tray {
                    tray.show_menu();
                }
            }
        }
    }

    fn chosen(&mut self, command: &str) {
        match command {
            LEAVE => self.show_window(Shown::new(LEAVE, "", Why::Chosen, &self.state)),
            ACCESS => self.show_window(Shown::new(ACCESS, "", Why::Chosen, &self.state)),
            _ if command.starts_with(HOLD) => self.show_window(Shown::new(HOLD, command[HOLD.len()..].trim(), Why::Chosen, &self.state)),
            AUTOSTART if self.state.connection == "handover" => self.start(),
            AUTOSTART => {
                system::set_autostart(!system::autostart().unwrap_or(false));
                self.refresh_menu();
            }
            "quit" => self.leaving = true,
            // A line that only says something.
            "" => {}
            command => self.program.send(command),
        }
    }

    /// Only from the window that is open: one that is closing has nothing to say any more.
    fn heard(&mut self, id: u64, line: &str) {
        if let Some(open) = self.open.as_mut().filter(|open| open.id == id) {
            open.answered = true;
            self.program.send(line);
        }
    }

    fn window_ended(&mut self, id: u64) {
        let Some(open) = self.open.take_if(|open| open.id == id) else { return };
        let shown = open.shown.clone();
        if !(shown.kind == FOLDER && open.answered)
            && let Some(command) = shown.closed(&self.state)
        {
            self.program.send(&command);
        }
        self.after(open);
        self.closed = Some(shown);
        // Something else may have waited behind it.
        self.windows();
    }
}

/// How the symbol looks: fainter while nothing is connected, white on a dark taskbar.
type Look = (bool, bool);

fn mark((dimmed, pale): Look) -> (Vec<u8>, u32, u32) {
    let (mut rgba, width, height) = system::pixels(system::MARK);
    for pixel in rgba.chunks_mut(4) {
        if pale {
            pixel[..3].fill(255);
        }
        if dimmed {
            pixel[3] = (u16::from(pixel[3]) * 2 / 5) as u8;
        }
    }
    (rgba, width, height)
}

pub fn run() {
    if system::settle() {
        return;
    }
    let mut events = EventLoopBuilder::<News>::with_user_event().build();
    system::prepare_stay(&mut events);
    let tell = events.create_proxy();
    let clicks = tell.clone();
    let mut stay = Stay {
        tell,
        program: Program::new(),
        state: State { language: system::language(), autostart: system::autostart(), ..State::default() },
        tray: None,
        look: (true, system::pale_symbol()),
        open: None,
        windows: 0,
        closed: None,
        first: true,
        menus: [None, None],
        begun: false,
        reported: None,
        awake: Awake::default(),
        again: None,
        leaving: false,
    };
    events.run(move |event, _, flow| {
        match event {
            Event::NewEvents(StartCause::Init) => {
                let (rgba, width, height) = mark(stay.look);
                stay.tray = system::tray(rgba, width, height, "consens");
                let clicks = clicks.clone();
                TrayIconEvent::set_event_handler(Some(move |event| {
                    if let TrayIconEvent::Enter { .. } = event {
                        let _ = clicks.send_event(News::Near);
                    }
                }));
                let choices = stay.tell.clone();
                MenuEvent::set_event_handler(Some(Arc::new(move |event: MenuEvent| {
                    let _ = choices.send_event(News::Chosen(event.id.0));
                })));
                stay.refresh_menu();
                match system::quiet_start() {
                    Some(wait) => stay.again = Some(Instant::now() + wait),
                    None => stay.start(),
                }
            }
            Event::NewEvents(StartCause::ResumeTimeReached { .. }) if stay.again.is_some_and(|again| again <= Instant::now()) => stay.start(),
            Event::UserEvent(News::Program(program::News::Line(line))) => stay.told(&line),
            Event::UserEvent(News::Program(program::News::Ended(code))) => stay.ended(code),
            Event::UserEvent(News::Near) => stay.near(),
            Event::UserEvent(News::Chosen(command)) => stay.chosen(&command),
            Event::UserEvent(News::Window(id, line)) => stay.heard(id, &line),
            Event::UserEvent(News::WindowEnded(id)) => stay.window_ended(id),
            Event::Reopen { .. } => stay.show(),
            _ => {}
        }
        *flow = stay.again.map_or(ControlFlow::Wait, ControlFlow::WaitUntil);
        if stay.leaving {
            stay.close();
            stay.program.let_go();
            *flow = ControlFlow::Exit;
        }
    });
}
