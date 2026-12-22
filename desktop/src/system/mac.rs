use std::path::{Path, PathBuf};
use std::process::Command;
use std::ptr::NonNull;
use std::time::Duration;

use objc2::rc::Retained;
use objc2::runtime::{AnyClass, AnyObject};
use objc2::{MainThreadMarker, MainThreadOnly, msg_send};
use objc2_app_kit::{NSApplication, NSRunningApplication, NSToolbar, NSWindow, NSWindowToolbarStyle};
use objc2_foundation::NSString;
use tao::dpi::LogicalSize;
use tao::event_loop::{EventLoop, EventLoopWindowTarget};
use tao::platform::macos::{ActivationPolicy, EventLoopExtMacOS, WindowBuilderExtMacOS, WindowExtMacOS};
use tao::window::{Window, WindowBuilder};
use tray_icon::{Icon, TrayIcon, TrayIconBuilder};

use super::Local;
pub use super::mac_menu::{adorn, special_item, work_item};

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
}

/// Right after the computer has started everything wants to begin at once; this can wait.
pub fn quiet_start() -> Option<Duration> {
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

/// Opened from the downloads or a disk image, the app moves itself to where apps live and starts again there.
pub fn settle() -> bool {
    let Some(home) = std::env::var_os("HOME").map(PathBuf::from) else { return false };
    let Some(app) = std::env::current_exe().ok().and_then(|exe| exe.canonicalize().ok()).and_then(|exe| exe.ancestors().nth(3).map(Path::to_path_buf)) else { return false };
    // macOS runs an app it does not know yet from a random read-only place.
    let passing = app.starts_with("/Volumes") || app.starts_with(home.join("Downloads")) || app.components().any(|part| part.as_os_str() == "AppTranslocation");
    if !passing || app.extension().is_none_or(|end| end != "app") {
        return false;
    }
    // An older version that is running makes room, and the program under it ends with it.
    let own = std::process::id() as i32;
    for other in NSRunningApplication::runningApplicationsWithBundleIdentifier(&NSString::from_str("io.consens.desktop")) {
        if other.processIdentifier() != own {
            other.terminate();
        }
    }
    let Some(there) = [PathBuf::from("/Applications"), home.join("Applications")].iter().find_map(|folder| move_into(&app, folder)) else { return false };
    Command::new("/usr/bin/open").arg("-n").arg(there).status().is_ok_and(|status| status.success())
}

/// Complete or not at all: what was there stays until the new copy is.
fn move_into(app: &Path, folder: &Path) -> Option<PathBuf> {
    let there = folder.join(app.file_name()?);
    let (fresh, old) = (folder.join(".consens-new.app"), folder.join(".consens-old.app"));
    let clean = || {
        [&fresh, &old].iter().for_each(|left| {
            let _ = std::fs::remove_dir_all(left);
        })
    };
    clean();
    std::fs::create_dir_all(folder).ok()?;
    let done = |command: &mut Command| command.status().is_ok_and(|status| status.success());
    if !done(Command::new("/usr/bin/ditto").arg(app).arg(&fresh)) {
        clean();
        return None;
    }
    // The person has opened it and macOS has agreed; it would ask a second time for the copy.
    done(Command::new("/usr/bin/xattr").args(["-dr", "com.apple.quarantine"]).arg(&fresh));
    let had = std::fs::rename(&there, &old).is_ok();
    if std::fs::rename(&fresh, &there).is_err() {
        if had {
            let _ = std::fs::rename(&old, &there);
        }
        clean();
        return None;
    }
    clean();
    Some(there)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn moving_replaces_the_old_copy_and_loses_the_mark_of_a_download() {
        let place = std::env::temp_dir().join(format!("consens-move-{}", std::process::id()));
        let (app, folder) = (place.join("Downloads").join("consens.app"), place.join("Applications"));
        std::fs::create_dir_all(&app).unwrap();
        std::fs::create_dir_all(folder.join("consens.app")).unwrap();
        std::fs::write(folder.join("consens.app").join("old"), "").unwrap();
        std::fs::write(app.join("new"), "").unwrap();
        assert!(Command::new("/usr/bin/xattr").args(["-w", "com.apple.quarantine", "0081;0;x;"]).arg(&app).status().unwrap().success());
        let there = move_into(&app, &folder).unwrap();
        assert!(there.join("new").exists() && !there.join("old").exists() && app.exists());
        assert_eq!(std::fs::read_dir(&folder).unwrap().count(), 1);
        let marks = Command::new("/usr/bin/xattr").arg(&there).output().unwrap();
        assert!(!String::from_utf8_lossy(&marks.stdout).contains("quarantine"));
        std::fs::write(place.join("file"), "").unwrap();
        assert!(move_into(&app, &place.join("file").join("no")).is_none());
        std::fs::remove_dir_all(place).unwrap();
    }
}
