use std::path::PathBuf;
use std::process::Command;
use std::ptr::NonNull;
use std::time::Duration;

use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::{AnyClass, AnyObject};
use objc2::{MainThreadMarker, MainThreadOnly, msg_send};
use objc2_app_kit::{NSApplication, NSApplicationActivationPolicy, NSFloatingWindowLevel, NSModalResponse, NSModalResponseOK, NSOpenPanel, NSToolbar, NSWindow, NSWindowToolbarStyle};
use objc2_foundation::{NSString, NSURL};
use tao::dpi::{LogicalPosition, LogicalSize};
use tao::event_loop::{EventLoop, EventLoopWindowTarget};
use tao::platform::macos::{ActivationPolicy, EventLoopExtMacOS, WindowBuilderExtMacOS, WindowExtMacOS};
use tao::window::{Window, WindowBuilder};
use tray_icon::{Icon, TrayIcon, TrayIconBuilder};

use super::Local;
pub use super::mac_menu::{adorn, special_item, work_item};
pub use super::mac_move::{on_trial, proven, settle};

pub fn local(at: f64) -> Local {
    let seconds = (at / 1000.0) as libc::time_t;
    let mut found: libc::tm = unsafe { std::mem::zeroed() };
    unsafe { libc::localtime_r(&seconds, &mut found) };
    Local { month: found.tm_mon as u32 + 1, day: found.tm_mday as u32, hour: found.tm_hour as u32, minute: found.tm_min as u32 }
}

/// Node and the program lie in the bundle beside this binary.
pub fn program() -> Option<(PathBuf, PathBuf)> {
    let contents = std::env::current_exe().ok()?.canonicalize().ok()?.parent()?.parent()?.to_path_buf();
    Some((contents.join("MacOS").join("consens-connect"), contents.join("Resources").join("connect.mjs")))
}

/// Behind whatever the person is doing.
pub fn quiet(command: &mut Command) -> &mut Command {
    command
}

pub fn step_back(pid: u32) {
    unsafe { libc::setpriority(libc::PRIO_PROCESS, pid, 10) };
}

/// The app that stays has no place in the Dock and must never come to the front.
pub fn prepare_stay<T>(events: &mut EventLoop<T>) {
    events.set_activation_policy(ActivationPolicy::Accessory);
    events.set_activate_ignoring_other_apps(false);
}

pub fn prepare_window<T>(events: &mut EventLoop<T>) {
    events.set_activation_policy(ActivationPolicy::Regular);
    events.set_activate_ignoring_other_apps(true);
}

/// It has no place in the Dock and does not become the active app until somebody clicks into it.
pub fn prepare_quiet_window<T>(events: &mut EventLoop<T>) {
    prepare_stay(events);
}

/// Keep the number in the browser visible on the left.
pub fn beside<T>(window: &Window, target: &EventLoopWindowTarget<T>, size: LogicalSize<f64>) {
    if let Some(screen) = target.primary_monitor() {
        let (at, wide) = (screen.position().to_logical::<f64>(screen.scale_factor()), screen.size().to_logical::<f64>(screen.scale_factor()));
        window.set_outer_position(LogicalPosition::new(at.x + wide.width - size.width - 16.0, at.y + 48.0));
    }
}

/// It stays above other windows, because nothing in the Dock would bring it back.
pub fn show_quietly<T>(window: &Window, target: &EventLoopWindowTarget<T>, size: LogicalSize<f64>) {
    beside(window, target, size);
    if let Some(window) = native(window) {
        window.setLevel(NSFloatingWindowLevel);
        window.orderFrontRegardless();
    }
}

/// It begins in the user's own folder, which the program never takes: a hasty yes allows nothing (connect/places.mjs).
/// `done` ends the process.
pub fn choose_folder(title: &str, button: &str, done: fn(Option<PathBuf>)) {
    let Some(main) = MainThreadMarker::new() else { return };
    let app = NSApplication::sharedApplication(main);
    app.setActivationPolicy(NSApplicationActivationPolicy::Accessory);
    let panel = NSOpenPanel::openPanel(main);
    panel.setCanChooseFiles(false);
    panel.setCanChooseDirectories(true);
    panel.setCanCreateDirectories(true);
    panel.setAllowsMultipleSelection(false);
    if let Some(home) = std::env::home_dir().as_deref().and_then(std::path::Path::to_str) {
        panel.setDirectoryURL(Some(&NSURL::fileURLWithPath(&NSString::from_str(home))));
    }
    panel.setMessage(Some(&NSString::from_str(title)));
    panel.setPrompt(Some(&NSString::from_str(button)));
    panel.setLevel(NSFloatingWindowLevel);
    let chosen = panel.clone();
    let answer = RcBlock::new(move |answer: NSModalResponse| {
        let path = if answer == NSModalResponseOK { chosen.URL().and_then(|url| url.path()) } else { None };
        done(path.map(|path| PathBuf::from(path.to_string())));
    });
    panel.beginWithCompletionHandler(&answer);
    panel.orderFrontRegardless();
    app.run();
}

pub fn tray(rgba: Vec<u8>, width: u32, height: u32, tooltip: &str) -> Option<TrayIcon> {
    TrayIconBuilder::new().with_icon_templated(icon(rgba, width, height)?).with_tooltip(tooltip).with_menu_on_left_click(true).build().ok()
}

pub fn repaint(tray: &TrayIcon, rgba: Vec<u8>, width: u32, height: u32) {
    let _ = tray.set_icon_templated(icon(rgba, width, height));
}

fn icon(rgba: Vec<u8>, width: u32, height: u32) -> Option<Icon> {
    Icon::from_rgba_with_scale(rgba, width, height, 2.0).ok()
}

pub const MARK: &[u8] = include_bytes!("../../icons/mark-mac.png");

pub fn window(builder: WindowBuilder) -> WindowBuilder {
    builder.with_titlebar_transparent(true).with_title_hidden(true).with_fullsize_content_view(true)
}

fn native(window: &Window) -> Option<&NSWindow> {
    NonNull::new(window.ns_window().cast::<NSWindow>()).map(|found| unsafe { found.as_ref() })
}

pub fn finish_window(window: &Window) {
    let (Some(window), Some(main)) = (native(window), MainThreadMarker::new()) else { return };
    // An empty toolbar gives the window the large corners and the inset buttons of a modern one.
    let toolbar = NSToolbar::initWithIdentifier(NSToolbar::alloc(main), &NSString::from_str("consens"));
    window.setToolbar(Some(&toolbar));
    window.setToolbarStyle(NSWindowToolbarStyle::Unified);
}

pub fn to_front() {
    if let Some(main) = MainThreadMarker::new() {
        #[allow(deprecated)]
        NSApplication::sharedApplication(main).activateIgnoringOtherApps(true);
    }
}

// Keeping the computer awake, only while an answer is running.
#[link(name = "IOKit", kind = "framework")]
unsafe extern "C" {
    fn IOPMAssertionCreateWithName(kind: *const NSString, level: u32, name: *const NSString, id: *mut u32) -> i32;
    fn IOPMAssertionRelease(id: u32) -> i32;
}

#[derive(Default)]
pub struct Awake(Option<u32>);

impl Awake {
    pub fn set(&mut self, on: bool) {
        match (on, self.0) {
            (true, None) => {
                let mut id = 0;
                let (kind, name) = (NSString::from_str("PreventUserIdleSystemSleep"), NSString::from_str("consens"));
                if unsafe { IOPMAssertionCreateWithName(&*kind, 255, &*name, &mut id) } == 0 {
                    self.0 = Some(id);
                }
            }
            (false, Some(id)) => {
                unsafe { IOPMAssertionRelease(id) };
                self.0 = None;
            }
            _ => {}
        }
    }
}

/// None where the program finds out by itself.
pub fn mains() -> Option<bool> {
    None
}

/// Nothing to keep: the pages are ours and hold nothing.
pub fn browser_folder() -> Option<PathBuf> {
    None
}

/// Seen for a moment before the page has painted.
pub fn background() -> (u8, u8, u8, u8) {
    if dark() { (30, 30, 32, 255) } else { (255, 255, 255, 255) }
}

pub(super) fn dark() -> bool {
    MainThreadMarker::new().is_some_and(|main| NSApplication::sharedApplication(main).effectiveAppearance().name().to_string().contains("Dark"))
}

/// In the middle, a little above the centre, as the system places its own questions.
pub fn place<T>(window: &Window, _: &EventLoopWindowTarget<T>, _: LogicalSize<f64>) {
    if let Some(window) = native(window) {
        window.center();
    }
}

pub fn language() -> String {
    objc2_foundation::NSLocale::preferredLanguages().firstObject().map(|found| found.to_string()).unwrap_or_default()
}

#[link(name = "ServiceManagement", kind = "framework")]
unsafe extern "C" {}

/// The system's own entry under "Login Items", which the person can switch off there as well.
fn login_item() -> Option<Retained<AnyObject>> {
    let home = std::env::var_os("HOME").map(PathBuf::from)?;
    let exe = std::env::current_exe().ok()?.canonicalize().ok()?;
    // Started from a disk image, the downloads or a build folder it would register a place that goes away.
    if !exe.starts_with("/Applications") && !exe.starts_with(home.join("Applications")) {
        return None;
    }
    let class = AnyClass::get(c"SMAppService")?;
    unsafe { msg_send![class, mainAppService] }
}

/// None when this copy cannot start by itself.
pub fn autostart() -> Option<bool> {
    let status: isize = unsafe { msg_send![&*login_item()?, status] };
    Some(status == 1)
}

pub fn set_autostart(on: bool) {
    let Some(item) = login_item() else { return };
    let none: *mut *mut AnyObject = std::ptr::null_mut();
    let _: bool = unsafe { if on { msg_send![&*item, registerAndReturnError: none] } else { msg_send![&*item, unregisterAndReturnError: none] } };
    if on && autostart() == Some(false) {
        let _ = Command::new("/usr/bin/open").arg("x-apple.systempreferences:com.apple.LoginItems-Settings.extension").spawn();
    }
}

/// Right after the computer has started everything wants to begin at once; this can wait, unless another copy waits for it.
pub fn quiet_start() -> Option<Duration> {
    if on_trial() {
        return None;
    }
    let mut booted = libc::timeval { tv_sec: 0, tv_usec: 0 };
    let mut size = std::mem::size_of::<libc::timeval>();
    let asked = unsafe { libc::sysctlbyname(c"kern.boottime".as_ptr(), (&raw mut booted).cast(), &mut size, std::ptr::null_mut(), 0) };
    let up = super::now() / 1000.0 - booted.tv_sec as f64;
    (asked == 0 && (0.0..180.0).contains(&up) && autostart() == Some(true)).then_some(Duration::from_secs(30))
}

/// The menu bar tints the symbol itself.
pub fn pale_symbol() -> bool {
    false
}

/// A Mac always has its browser engine.
pub fn ask_plainly(_: &crate::view::Question) -> Option<bool> {
    None
}
