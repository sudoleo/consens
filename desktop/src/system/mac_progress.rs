//! What a person sees while the app installs, checks or restores itself.
//!
//! The window is a process of its own, as every window of the app is: the work
//! occupies the installer's only thread for up to a minute on a slow Mac, and
//! nothing may stand still meanwhile. The installer writes one line per step;
//! the end of input closes the window, also when the installer itself is gone.
use std::cell::RefCell;
use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::{AnyClass, AnyObject};
use objc2::{MainThreadMarker, MainThreadOnly, msg_send, sel};
use objc2_app_kit::{
    NSAccessibility, NSAccessibilityAnnouncementKey, NSAccessibilityAnnouncementRequestedNotification, NSAccessibilityPostNotificationWithUserInfo, NSApplication, NSApplicationActivationPolicy, NSBackingStoreType,
    NSFont, NSImageView, NSProgressIndicator, NSRunningApplication, NSTextAlignment, NSTextField, NSWindow, NSWindowStyleMask, NSWindowTitleVisibility, NSWorkspace,
};
use objc2_foundation::{NSDictionary, NSPoint, NSRect, NSSize, NSString};

pub const PROGRESS: &str = "--progress";
const SIZE: NSSize = NSSize::new(340.0, 186.0);
/// What comes next is drawn over the window before it goes, also on a slow Mac.
const OVERLAP: Duration = Duration::from_millis(700);

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Step {
    Prepare,
    Install,
    Update,
    Check,
    Open,
    Restore,
}

const STEPS: [(Step, &str); 6] = [(Step::Prepare, "prepare"), (Step::Install, "install"), (Step::Update, "update"), (Step::Check, "check"), (Step::Open, "open"), (Step::Restore, "restore")];

impl Step {
    fn name(self) -> &'static str {
        STEPS.iter().find(|(step, _)| *step == self).map_or("", |(_, name)| name)
    }

    pub fn named(text: &str) -> Option<Self> {
        STEPS.iter().find(|(_, name)| *name == text.trim()).map(|(step, _)| *step)
    }

    fn sentence(self, de: bool) -> &'static str {
        match (self, de) {
            (Self::Prepare, true) => "Installation wird vorbereitet …",
            (Self::Prepare, false) => "Preparing to install…",
            (Self::Install, true) => "consens wird installiert …",
            (Self::Install, false) => "Installing consens…",
            (Self::Update, true) => "consens wird aktualisiert …",
            (Self::Update, false) => "Updating consens…",
            (Self::Check, true) => "consens wird geprüft …",
            (Self::Check, false) => "Checking consens…",
            (Self::Open, true) => "consens wird geöffnet …",
            (Self::Open, false) => "Opening consens…",
            (Self::Restore, true) => "Vorherige Version wird wiederhergestellt …",
            (Self::Restore, false) => "Restoring the previous version…",
        }
    }
}

struct Shown {
    child: Child,
    lines: ChildStdin,
    step: Step,
}

thread_local! {
    static SHOWN: RefCell<Option<Shown>> = const { RefCell::new(None) };
    #[cfg(test)]
    static TOLD: RefCell<Vec<Option<Step>>> = const { RefCell::new(Vec::new()) };
}

#[cfg(test)]
pub fn told() -> Vec<Option<Step>> {
    TOLD.take()
}

/// Opens the window if there is none. An installation does not depend on it.
pub fn show(step: Step) {
    #[cfg(test)]
    TOLD.with_borrow_mut(|told| {
        if told.last() != Some(&Some(step)) {
            told.push(Some(step));
        }
    });
    SHOWN.with_borrow_mut(|shown| {
        if shown.is_none() {
            *shown = begin(step);
        }
        if let Some(shown) = shown.as_mut().filter(|shown| shown.step != step) {
            shown.step = step;
            let _ = writeln!(shown.lines, "{}", step.name());
        }
    });
}

fn begin(step: Step) -> Option<Shown> {
    if cfg!(test) {
        return None;
    }
    let mut command = Command::new(std::env::current_exe().ok()?);
    command.args([PROGRESS, &super::mac::language()]).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
    let mut child = command.spawn().ok()?;
    let mut lines = child.stdin.take()?;
    let _ = writeln!(lines, "{}", step.name());
    Some(Shown { child, lines, step })
}

/// Returns once the next window may take the front.
pub fn end() {
    #[cfg(test)]
    TOLD.with_borrow_mut(|told| told.push(None));
    let Some(Shown { mut child, lines, .. }) = SHOWN.take() else { return };
    drop(lines);
    let (tell, yielded) = mpsc::channel();
    std::thread::spawn(move || {
        let _ = child.stdout.take().map(|output| BufReader::new(output).read_line(&mut String::new()));
        let _ = tell.send(());
        let _ = child.wait();
    });
    let _ = yielded.recv_timeout(Duration::from_secs(1));
}

/// The window belongs to this installer and is not another consens at work.
pub fn is_window(pid: i32) -> bool {
    SHOWN.with_borrow(|shown| shown.as_ref().is_some_and(|shown| shown.child.id() as i32 == pid))
}

pub struct Window {
    pub window: Retained<NSWindow>,
    sentence: Retained<NSTextField>,
    bar: Retained<NSProgressIndicator>,
    time: Retained<NSTextField>,
    since: Instant,
    de: bool,
}

impl Window {
    pub fn new(main: MainThreadMarker, de: bool) -> Self {
        let frame = |y: f64, height: f64| NSRect::new(NSPoint::new(20.0, y), NSSize::new(SIZE.width - 40.0, height));
        let window = unsafe {
            NSWindow::initWithContentRect_styleMask_backing_defer(
                NSWindow::alloc(main),
                NSRect::new(NSPoint::ZERO, SIZE),
                NSWindowStyleMask::Titled | NSWindowStyleMask::FullSizeContentView,
                NSBackingStoreType::Buffered,
                false,
            )
        };
        window.setTitle(&NSString::from_str("consens"));
        window.setTitleVisibility(NSWindowTitleVisibility::Hidden);
        window.setTitlebarAppearsTransparent(true);
        window.setMovableByWindowBackground(true);
        let text = |size: f64| {
            let label = NSTextField::labelWithString(&NSString::new(), main);
            label.setAlignment(NSTextAlignment::Center);
            let font = if size > 12.0 { NSFont::boldSystemFontOfSize(size) } else { NSFont::monospacedDigitSystemFontOfSize_weight(size, 0.0) };
            label.setFont(Some(&font));
            label
        };
        let (sentence, time) = (text(13.0), text(11.0));
        sentence.setFrame(frame(64.0, 18.0));
        time.setFrame(frame(32.0, 16.0));
        let bar = NSProgressIndicator::initWithFrame(NSProgressIndicator::alloc(main), NSRect::new(NSPoint::new(50.0, 30.0), NSSize::new(SIZE.width - 100.0, 20.0)));
        bar.setIndeterminate(true);
        bar.setDisplayedWhenStopped(false);
        if let Some(view) = window.contentView() {
            if let Some(image) = super::mac_move::icon() {
                let icon = NSImageView::imageViewWithImage(&image, main);
                icon.setFrame(NSRect::new(NSPoint::new((SIZE.width - 64.0) / 2.0, 98.0), NSSize::new(64.0, 64.0)));
                icon.setAccessibilityElement(false);
                view.addSubview(&icon);
            }
            view.addSubview(&sentence);
            view.addSubview(&bar);
            view.addSubview(&time);
        }
        window.center();
        Self { window, sentence, bar, time, since: Instant::now(), de }
    }

    pub fn say(&self, step: Step) {
        let text = NSString::from_str(step.sentence(self.de));
        self.sentence.setStringValue(&text);
        self.bar.setAccessibilityLabel(Some(&text));
        // VoiceOver reads the window when it opens, and a changed text only when it is told.
        unsafe {
            let info = NSDictionary::<NSString, AnyObject>::from_slices(&[NSAccessibilityAnnouncementKey], &[&*text as &AnyObject]);
            NSAccessibilityPostNotificationWithUserInfo(&self.window, NSAccessibilityAnnouncementRequestedNotification, Some(&info));
        }
    }

    /// Without motion the time that really passed shows that the work goes on.
    pub fn tick(&self, still: bool) {
        self.time.setHidden(!still);
        unsafe {
            if still {
                self.bar.stopAnimation(None);
                let passed = self.since.elapsed().as_secs();
                let text = format!("{} {}:{:02}", if self.de { "Läuft seit" } else { "Running for" }, passed / 60, passed % 60);
                self.time.setStringValue(&NSString::from_str(&text));
            } else {
                self.bar.startAnimation(None);
            }
        }
    }
}

/// Since macOS 14 an app comes to the front only when the active one lets it.
fn let_the_installer_in_front(app: &NSApplication) {
    if let Some(installer) = NSRunningApplication::runningApplicationWithProcessIdentifier(unsafe { libc::getppid() })
        && unsafe { msg_send![app, respondsToSelector: sel!(yieldActivationToApplication:)] }
    {
        let _: () = unsafe { msg_send![app, yieldActivationToApplication: &*installer] };
    }
}

pub fn run(language: &str) {
    let Some(main) = MainThreadMarker::new() else { return };
    let mut lines = BufReader::new(std::io::stdin()).lines().map_while(Result::ok).filter_map(|line| Step::named(&line));
    let Some(first) = lines.next() else { return };
    let app = NSApplication::sharedApplication(main);
    app.setActivationPolicy(NSApplicationActivationPolicy::Regular);
    let window = Window::new(main, language.starts_with("de"));
    window.say(first);
    window.tick(reduced());
    window.window.makeKeyAndOrderFront(None);
    super::mac::to_front();
    let (tell, steps) = mpsc::channel();
    std::thread::spawn(move || {
        lines.for_each(|step| {
            let _ = tell.send(step);
        });
    });
    let active = app.clone();
    let update = RcBlock::new(move |_: *mut AnyObject| {
        window.tick(reduced());
        loop {
            match steps.try_recv() {
                Ok(step) => window.say(step),
                Err(mpsc::TryRecvError::Empty) => return,
                Err(mpsc::TryRecvError::Disconnected) => break,
            }
        }
        let_the_installer_in_front(&active);
        println!();
        std::thread::sleep(OVERLAP);
        std::process::exit(0);
    });
    let Some(timers) = AnyClass::get(c"NSTimer") else { return };
    let _: Retained<AnyObject> = unsafe { msg_send![timers, scheduledTimerWithTimeInterval: 0.1f64, repeats: true, block: &*update] };
    app.run();
}

fn reduced() -> bool {
    NSWorkspace::sharedWorkspace().accessibilityDisplayShouldReduceMotion()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_step_says_in_one_sentence_what_happens() {
        for (step, name) in STEPS {
            assert_eq!(Step::named(&format!("{name}\n")), Some(step));
            assert!(step.sentence(true).ends_with(" …") && step.sentence(false).ends_with('…'));
            assert!(step.sentence(true).chars().count() < 45);
        }
        assert_eq!(Step::named("100 %"), None);
    }
}
