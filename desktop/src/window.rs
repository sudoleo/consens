//! One window with the system's own browser engine, for one question.
//!
//!   app to window   the state, one line per change; the end of input closes it
//!   window to app   one command per line
//!
//! The page is ours, comes from this binary and can reach nothing: no address
//! but its own, no request, no new window. What it sends is held against what
//! it shows (view.rs).
use std::borrow::Cow;
use std::io::{BufRead, BufReader, Write};
use std::time::{Duration, Instant};

use tao::dpi::LogicalSize;
use tao::event::{Event, StartCause, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder};
use tao::window::WindowBuilder;
use wry::http::{Request, Response, header};
use wry::{NewWindowResponse, WebContext, WebViewBuilder};

use crate::questions::person;
use crate::state::State;
use crate::system;
use crate::view;

const WIDTH: f64 = 420.0;
/// A click that was meant for what stood here before must not answer what stands here now.
const PAUSE: Duration = Duration::from_millis(600);
const POLICY: &str = "default-src 'none'; script-src 'self'; style-src 'self'; base-uri 'none'; form-action 'none'";
enum News {
    State(Box<State>),
    Height(f64),
    Do(String),
    Close,
    Draw,
}

/// WebView2 turns the scheme of an own protocol into a host name.
fn address() -> &'static str {
    if cfg!(windows) { "http://consens.localhost/" } else { "consens://localhost/" }
}

fn file(path: &str) -> Option<(&'static str, &'static [u8])> {
    Some(match path {
        "/" => ("text/html; charset=utf-8", include_bytes!("../ui/page.html")),
        "/page.css" => ("text/css; charset=utf-8", include_bytes!("../ui/page.css")),
        "/page.js" => ("text/javascript; charset=utf-8", include_bytes!("../ui/page.js")),
        _ => return None,
    })
}

fn serve(path: &str) -> Response<Cow<'static, [u8]>> {
    let (status, kind, body) = file(path).map_or((404, "text/plain", &b""[..]), |(kind, body)| (200, kind, body));
    Response::builder().status(status).header(header::CONTENT_TYPE, kind).header(header::CONTENT_SECURITY_POLICY, POLICY).header(header::X_CONTENT_TYPE_OPTIONS, "nosniff").body(Cow::Borrowed(body)).unwrap_or_default()
}

fn heard(text: &str) -> Option<News> {
    match text.split_once(' ') {
        Some(("height", value)) => value.parse().ok().filter(|height| (40.0..2000.0).contains(height)).map(News::Height),
        Some(("do", command)) => Some(News::Do(command.into())),
        None if text == "close" => Some(News::Close),
        _ => None,
    }
}

/// The system's own window for a folder. It says one thing and ends.
fn choose_folder(state: &State, lines: impl Iterator<Item = std::io::Result<String>> + Send + 'static) {
    std::thread::spawn(move || {
        lines.map_while(Result::ok).for_each(drop);
        std::process::exit(0);
    });
    let (title, button) = view::folder(state);
    system::choose_folder(&title, &button, |path| {
        if let Some(path) = path.as_deref().and_then(std::path::Path::to_str) {
            say(&person(serde_json::json!({ "do": "folder", "path": path })));
        }
        std::process::exit(0);
    });
}

/// `quiet`: the window comes to the front and the keyboard stays where it is.
pub fn run(kind: &str, quiet: bool, picture: Option<system::Picture>) {
    let kind = [view::LEAVE, view::ACCESS, view::DEVICE, view::HOLD, view::FOLDER, view::COMMANDS, view::TOOL].into_iter().find(|known| *known == kind).unwrap_or(view::PAIR);
    let mut lines = BufReader::new(std::io::stdin()).lines();
    let Some(state) = lines.next().and_then(Result::ok).and_then(|line| serde_json::from_str::<State>(&line).ok()) else { return };
    if kind == view::FOLDER {
        return choose_folder(&state, lines);
    }

    let mut events = EventLoopBuilder::<News>::with_user_event().build();
    match &picture {
        Some(picture) => picture.prepare(&mut events),
        None if quiet => system::prepare_quiet_window(&mut events),
        None => system::prepare_window(&mut events),
    }
    let unseen = picture.is_some();
    let teller = events.create_proxy();
    std::thread::spawn(move || {
        for line in lines.map_while(Result::ok) {
            if let Ok(state) = serde_json::from_str(&line) {
                let _ = teller.send_event(News::State(Box::new(state)));
            }
        }
        if !unseen {
            let _ = teller.send_event(News::Close);
        }
    });

    let builder = WindowBuilder::new().with_title("consens").with_inner_size(LogicalSize::new(WIDTH, 500.0)).with_resizable(false).with_visible(false).with_focused(!quiet);
    let mut current = view::question(kind, &state);
    let mut wanted = state.shown;
    let Ok(window) = system::window(builder).build(&events) else {
        if picture.is_none() && kind == view::PAIR && current.button.command.is_empty() {
            say(&format!("{} window", current.cancel.command));
        }
        return;
    };
    system::finish_window(&window);

    let first = serde_json::to_string(&current).unwrap_or_default();
    let teller = events.create_proxy();
    let mut context = WebContext::new(system::browser_folder());
    let built = WebViewBuilder::new_with_web_context(&mut context)
        .with_custom_protocol("consens".into(), |_, request| serve(request.uri().path()))
        .with_initialization_script(format!("window.first = {first};"))
        .with_url(address())
        .with_navigation_handler(|target| target == address())
        .with_new_window_req_handler(|_, _| NewWindowResponse::Deny)
        .with_download_started_handler(|_, _| false)
        .with_ipc_handler(move |request: Request<String>| {
            if request.uri().to_string().starts_with(address())
                && let Some(news) = heard(request.body())
            {
                let _ = teller.send_event(news);
            }
        })
        .with_incognito(true)
        .with_focused(!quiet)
        .with_devtools(false)
        .with_hotkeys_zoom(false)
        // A window that did not take the keyboard is still answered with one click.
        .with_accept_first_mouse(quiet)
        .with_general_autofill_enabled(false)
        .with_background_color(system::background())
        .build(&window);
    let Ok(page) = built else {
        // A two-button fallback cannot capture an access choice.
        if picture.is_none() && kind == view::PAIR && current.button.command.is_empty() {
            say(&format!("{} window", current.cancel.command));
        } else if picture.is_none()
            && let Some(yes) = system::ask_plainly(&current)
        {
            say(if yes { &current.button.command } else { &current.cancel.command });
        }
        return;
    };

    let teller = events.create_proxy();
    let mut visible = false;
    let mut since = Instant::now();
    events.run(move |event, target, flow| {
        match event {
            Event::NewEvents(StartCause::Init) => *flow = ControlFlow::Wait,
            Event::UserEvent(News::State(state)) => {
                // Somebody started the app again, or an installer sends them here to finish this first.
                if state.shown > wanted && visible {
                    window.set_focus();
                    system::to_front();
                }
                wanted = state.shown;
                let next = view::question(kind, &state);
                if next != current {
                    if let Ok(text) = serde_json::to_string(&next) {
                        let _ = page.evaluate_script(&format!("window.show({text})"));
                    }
                    current = next;
                    since = Instant::now();
                }
            }
            Event::UserEvent(News::Height(height)) => {
                let size = LogicalSize::new(WIDTH, height);
                window.set_inner_size(size);
                if picture.is_some() {
                    // Never shown: only the page's own picture of itself.
                    eprintln!("laid out");
                    let teller = teller.clone();
                    std::thread::spawn(move || {
                        std::thread::sleep(Duration::from_millis(400));
                        let _ = teller.send_event(News::Draw);
                    });
                    return;
                }
                if !visible {
                    visible = true;
                    since = Instant::now();
                    if quiet {
                        return system::show_quietly(&window, target, size);
                    }
                    if kind == view::PAIR && !current.code.is_empty() {
                        system::beside(&window, target, size);
                    } else {
                        system::place(&window, target, size);
                    }
                    window.set_visible(true);
                    window.set_focus();
                    system::to_front();
                }
            }
            Event::UserEvent(News::Draw) => {
                if let Some(picture) = &picture {
                    picture.draw(&window, &page);
                }
            }
            Event::UserEvent(News::Do(command)) => {
                if picture.is_none() && current.allows(&command) && (command == current.cancel.command || since.elapsed() > PAUSE) {
                    if command != view::CLOSE {
                        say(&command);
                    }
                    if kind == view::LEAVE || command == view::CLOSE {
                        *flow = ControlFlow::Exit;
                    }
                }
            }
            Event::UserEvent(News::Close) | Event::WindowEvent { event: WindowEvent::CloseRequested, .. } => *flow = ControlFlow::Exit,
            _ => {}
        }
    });
}

fn say(line: &str) {
    let mut out = std::io::stdout().lock();
    let _ = writeln!(out, "{line}");
    let _ = out.flush();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_page_gets_its_own_files_and_nothing_else() {
        let page = serve("/");
        assert_eq!(page.status(), 200);
        assert!(page.headers()[header::CONTENT_SECURITY_POLICY].to_str().unwrap().contains("default-src 'none'"));
        assert_eq!(serve("/../Cargo.toml").status(), 404);
        assert!(!include_str!("../ui/page.js").contains("innerHTML"));
    }

    #[test]
    fn only_known_messages_get_through() {
        assert!(matches!(heard("height 507"), Some(News::Height(_))));
        assert!(matches!(heard("do confirm"), Some(News::Do(_))));
        assert!(matches!(heard("close"), Some(News::Close)));
        for wrong in ["", "height", "height x", "height 1e9", "eval 1"] {
            assert!(heard(wrong).is_none());
        }
    }
}
