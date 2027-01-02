use std::ffi::c_void;
use std::os::windows::process::CommandExt;
use std::path::PathBuf;
use std::process::Command;
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use tao::dpi::{LogicalSize, PhysicalPosition};
use tao::event_loop::{EventLoop, EventLoopWindowTarget};
use tao::platform::windows::WindowExtWindows;
use tao::window::{Window, WindowBuilder};
use tray_icon::menu::{Icon as MenuIcon, IconMenuItem, IsMenuItem, Menu};
use tray_icon::{Icon, TrayIcon, TrayIconBuilder};
use windows::ApplicationModel::{StartupTask, StartupTaskState};
use windows::Win32::Foundation::HWND;
use windows::Win32::System::Com::{CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE, CoCreateInstance, CoInitializeEx};
use windows::Win32::UI::Shell::{FOS_FORCEFILESYSTEM, FOS_PICKFOLDERS, FileOpenDialog, IFileOpenDialog, IShellItem, SHCreateItemFromParsingName, SIGDN_FILESYSPATH};
use windows::core::HSTRING;
use windows_sys::Win32::Foundation::{ERROR_SUCCESS, FILETIME, LPARAM, LRESULT, RECT, SYSTEMTIME, WPARAM};
use windows_sys::Win32::Globalization::GetUserDefaultUILanguage;
use windows_sys::Win32::Graphics::Dwm::{DWMWA_CAPTION_COLOR, DWMWA_TEXT_COLOR, DwmSetWindowAttribute};
use windows_sys::Win32::Storage::Packaging::Appx::GetCurrentPackageFullName;
use windows_sys::Win32::System::Power::{ES_CONTINUOUS, ES_SYSTEM_REQUIRED, GetSystemPowerStatus, SYSTEM_POWER_STATUS, SetThreadExecutionState};
use windows_sys::Win32::System::Registry::{HKEY_CURRENT_USER, RRF_RT_REG_DWORD, RegGetValueW};
use windows_sys::Win32::System::SystemInformation::GetTickCount64;
use windows_sys::Win32::System::Threading::{BELOW_NORMAL_PRIORITY_CLASS, CREATE_NO_WINDOW, GetCurrentThreadId};
use windows_sys::Win32::System::Time::{FileTimeToSystemTime, SystemTimeToTzSpecificLocalTime};
use windows_sys::Win32::UI::Controls::{SetWindowThemeAttribute, WTA_NONCLIENT, WTA_OPTIONS, WTNCA_NODRAWCAPTION, WTNCA_NODRAWICON};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    CBTACTIVATESTRUCT, CallNextHookEx, CreateWindowExW, HCBT_ACTIVATE, HWND_TOPMOST, IDOK, MB_DEFBUTTON2, MB_ICONQUESTION, MB_OKCANCEL, MB_SETFOREGROUND, MessageBoxW, SPI_GETWORKAREA, SWP_NOACTIVATE, SWP_NOMOVE,
    SWP_NOSIZE, SWP_SHOWWINDOW, SetWindowPos, SetWindowsHookExW, SystemParametersInfoW, WH_CBT, WS_EX_TOPMOST, WS_POPUP,
};

use super::Local;
use crate::view::{self, Item, Question, Work};

pub const MARK: &[u8] = include_bytes!("../../icons/mark-windows.png");
const LOOK: &str = r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize";
/// Named in windows/AppxManifest.xml.
const TASK: &str = "consens";

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain([0]).collect()
}

pub fn local(at: f64) -> Local {
    // Windows counts in steps of 100 ns since 1601.
    let ticks = (at as u64) * 10_000 + 116_444_736_000_000_000;
    let time = FILETIME { dwLowDateTime: ticks as u32, dwHighDateTime: (ticks >> 32) as u32 };
    let (mut universal, mut here): (SYSTEMTIME, SYSTEMTIME) = unsafe { std::mem::zeroed() };
    unsafe {
        FileTimeToSystemTime(&time, &mut universal);
        SystemTimeToTzSpecificLocalTime(std::ptr::null(), &universal, &mut here);
    }
    Local { month: here.wMonth.into(), day: here.wDay.into(), hour: here.wHour.into(), minute: here.wMinute.into() }
}

fn folder() -> Option<PathBuf> {
    Some(std::env::current_exe().ok()?.parent()?.to_path_buf())
}

/// Node and the program lie beside this file.
pub fn program() -> Option<(PathBuf, PathBuf)> {
    let folder = folder()?;
    Some((folder.join("node.exe"), folder.join("connect.mjs")))
}

/// No console window, and behind whatever the person is doing.
pub fn quiet(command: &mut Command) -> &mut Command {
    command.creation_flags(CREATE_NO_WINDOW | BELOW_NORMAL_PRIORITY_CLASS)
}

pub fn step_back(_: u32) {}

pub fn prepare_stay<T>(_: &mut EventLoop<T>) {}

pub fn prepare_window<T>(_: &mut EventLoop<T>) {}

fn flag(key: &str, name: &str) -> Option<u32> {
    let (mut value, mut size) = (0u32, 4u32);
    let asked = unsafe { RegGetValueW(HKEY_CURRENT_USER, wide(key).as_ptr(), wide(name).as_ptr(), RRF_RT_REG_DWORD, std::ptr::null_mut(), (&raw mut value).cast(), &mut size) };
    (asked == ERROR_SUCCESS).then_some(value)
}

fn dark() -> bool {
    flag(LOOK, "AppsUseLightTheme") == Some(0)
}

/// The taskbar has a brightness of its own. Without the entry it is dark.
pub fn pale_symbol() -> bool {
    flag(LOOK, "SystemUsesLightTheme") != Some(1)
}

pub fn tray(rgba: Vec<u8>, width: u32, height: u32, tooltip: &str) -> Option<TrayIcon> {
    TrayIconBuilder::new().with_icon(Icon::from_rgba(rgba, width, height).ok()?).with_tooltip(tooltip).with_menu_on_left_click(true).build().ok()
}

pub fn repaint(tray: &TrayIcon, rgba: Vec<u8>, width: u32, height: u32) {
    let _ = tray.set_icon(Icon::from_rgba(rgba, width, height).ok());
}

pub fn window(builder: WindowBuilder) -> WindowBuilder {
    let (rgba, width, height) = super::pixels(include_bytes!("../../icons/store-44.png"));
    builder.with_minimizable(false).with_maximizable(false).with_window_icon(tao::window::Icon::from_rgba(rgba, width, height).ok())
}

/// The title bar takes the colour of the page and keeps only the cross; the icon is for the taskbar. Windows 10 knows no colour here and shows its usual one.
pub fn finish_window(window: &Window) {
    let hwnd = window.hwnd() as *mut c_void;
    let (red, green, blue, _) = background();
    let colour = u32::from(red) | u32::from(green) << 8 | u32::from(blue) << 16;
    for what in [DWMWA_CAPTION_COLOR, DWMWA_TEXT_COLOR] {
        unsafe { DwmSetWindowAttribute(hwnd, what as u32, (&raw const colour).cast(), 4) };
    }
    // Not by a style: tao writes all of them again when the window is shown.
    let bare = WTNCA_NODRAWCAPTION | WTNCA_NODRAWICON;
    let options = WTA_OPTIONS { dwFlags: bare, dwMask: bare };
    unsafe { SetWindowThemeAttribute(hwnd, WTA_NONCLIENT, (&raw const options).cast(), size_of::<WTA_OPTIONS>() as u32) };
}

/// The screen without the taskbar.
fn free_area() -> Option<RECT> {
    let mut free = RECT { left: 0, top: 0, right: 0, bottom: 0 };
    (unsafe { SystemParametersInfoW(SPI_GETWORKAREA, 0, (&raw mut free).cast(), 0) } != 0).then_some(free)
}

/// In the corner beside the clock, where the symbol is.
pub fn place<T>(window: &Window, _: &EventLoopWindowTarget<T>, _: LogicalSize<f64>) {
    let Some(free) = free_area() else { return };
    let (size, gap) = (window.outer_size(), (12.0 * window.scale_factor()) as i32);
    window.set_outer_position(PhysicalPosition::new((free.right - size.width as i32 - gap).max(free.left), (free.bottom - size.height as i32 - gap).max(free.top)));
}

pub use self::place as beside;

pub fn prepare_quiet_window<T>(_: &mut EventLoop<T>) {}

/// In front of the others and without the keyboard.
pub fn show_quietly<T>(window: &Window, target: &EventLoopWindowTarget<T>, size: LogicalSize<f64>) {
    place(window, target, size);
    unsafe { SetWindowPos(window.hwnd() as *mut c_void, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW) };
}

/// The system's dialog takes the keyboard as soon as it opens. It gets it from a click, or a moment later from whoever switches to it.
unsafe extern "system" fn without_keyboard(code: i32, window: WPARAM, more: LPARAM) -> LRESULT {
    static FIRST: OnceLock<Instant> = OnceLock::new();
    if code == HCBT_ACTIVATE as i32 && unsafe { (*(more as *const CBTACTIVATESTRUCT)).fMouse } == 0 && FIRST.get_or_init(Instant::now).elapsed() < Duration::from_secs(1) {
        return 1;
    }
    unsafe { CallNextHookEx(std::ptr::null_mut(), code, window, more) }
}

/// Never seen. What belongs to it lies in front of the others, as it does itself.
fn in_front() -> Option<HWND> {
    let free = free_area()?;
    let (width, height) = (free.right - free.left, free.bottom - free.top);
    let nothing = std::ptr::null_mut();
    let owner = unsafe { CreateWindowExW(WS_EX_TOPMOST, wide("STATIC").as_ptr(), std::ptr::null(), WS_POPUP, free.left, free.top, width, height, nothing, nothing, nothing, std::ptr::null()) };
    (!owner.is_null()).then_some(HWND(owner))
}

fn pick_folder(title: &str, button: &str) -> Option<PathBuf> {
    unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE).ok().ok()?;
        let dialog: IFileOpenDialog = CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER).ok()?;
        dialog.SetOptions(dialog.GetOptions().ok()? | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM).ok()?;
        dialog.SetTitle(&HSTRING::from(title)).ok()?;
        dialog.SetOkButtonLabel(&HSTRING::from(button)).ok()?;
        if let Some(home) = std::env::home_dir()
            && let Ok(home) = SHCreateItemFromParsingName::<_, _, IShellItem>(&HSTRING::from(home.as_path()), None)
        {
            let _ = dialog.SetFolder(&home);
        }
        SetWindowsHookExW(WH_CBT, Some(without_keyboard), std::ptr::null_mut(), GetCurrentThreadId());
        dialog.Show(in_front()).ok()?;
        // The process ends right after this, and its memory with it.
        dialog.GetResult().ok()?.GetDisplayName(SIGDN_FILESYSPATH).ok()?.to_string().ok().map(PathBuf::from)
    }
}

/// It begins in the user's own folder, which the program never takes: a hasty yes allows nothing (connect/places.mjs).
/// `done` ends the process.
pub fn choose_folder(title: &str, button: &str, done: fn(Option<PathBuf>)) {
    done(pick_folder(title, button));
}

/// `set_focus` has done it.
pub fn to_front() {}

/// Seen for a moment before the page has painted.
pub fn background() -> (u8, u8, u8, u8) {
    if dark() { (30, 30, 32, 255) } else { (255, 255, 255, 255) }
}

/// The browser engine insists on a folder. Nothing of ours is in it.
pub fn browser_folder() -> Option<PathBuf> {
    Some(PathBuf::from(std::env::var_os("LOCALAPPDATA")?).join("consens").join("window"))
}

/// Where the browser engine is missing the system asks the same question.
pub fn ask_plainly(question: &Question) -> Option<bool> {
    // It would be cut off, and nobody may agree to half a command.
    if question.quote.len() > 1000 {
        return None;
    }
    let chosen = question.choices.iter().find(|choice| choice.command == question.button.command);
    let mut text = question.title.replace('\n', " ");
    for part in
        [&question.name, &question.code, &question.quote, &question.text].into_iter().chain(chosen.map(|choice| &choice.title)).chain(chosen.map(|choice| &choice.text)).chain(question.facts.iter().map(|fact| &fact.text))
    {
        if !part.is_empty() {
            text += "\n\n";
            text += part;
        }
    }
    let careful = if question.careful { MB_DEFBUTTON2 } else { MB_SETFOREGROUND };
    Some(unsafe { MessageBoxW(std::ptr::null_mut(), wide(&text).as_ptr(), wide("consens").as_ptr(), MB_OKCANCEL | MB_ICONQUESTION | careful) } == IDOK)
}

#[derive(Default)]
pub struct Awake(bool);

impl Awake {
    pub fn set(&mut self, on: bool) {
        if on != self.0 {
            unsafe { SetThreadExecutionState(if on { ES_CONTINUOUS | ES_SYSTEM_REQUIRED } else { ES_CONTINUOUS }) };
            self.0 = on;
        }
    }
}

/// An unknown answer counts as battery: then nothing is kept in memory.
pub fn mains() -> Option<bool> {
    let mut power: SYSTEM_POWER_STATUS = unsafe { std::mem::zeroed() };
    Some(unsafe { GetSystemPowerStatus(&mut power) } != 0 && power.ACLineStatus == 1)
}

pub fn language() -> String {
    // The lower ten bits are the language, 7 is German.
    if unsafe { GetUserDefaultUILanguage() } & 0x3ff == 7 { "de" } else { "en" }.into()
}

fn packaged() -> bool {
    let mut length = 0;
    const NO_PACKAGE: u32 = 15700;
    unsafe { GetCurrentPackageFullName(&mut length, std::ptr::null_mut()) != NO_PACKAGE }
}

fn task() -> Option<StartupTask> {
    if !packaged() {
        return None;
    }
    StartupTask::GetAsync(&HSTRING::from(TASK)).ok()?.join().ok()
}

/// None for a copy that is not installed: Windows keeps this list only for packages.
pub fn autostart() -> Option<bool> {
    let state = task()?.State().ok()?;
    Some(matches!(state, StartupTaskState::Enabled | StartupTaskState::EnabledByPolicy))
}

pub fn set_autostart(on: bool) {
    let Some(task) = task() else { return };
    if !on {
        let _ = task.Disable();
        return;
    }
    let state = task.RequestEnableAsync().and_then(|asked| asked.join());
    // Once switched off in the settings, only the settings can switch it on again.
    if state == Ok(StartupTaskState::DisabledByUser) {
        let _ = quiet(&mut Command::new(system("explorer.exe"))).arg("ms-settings:startupapps").spawn();
    }
}

/// Never by a bare name: Windows would look beside this file and in the current folder first.
fn system(name: &str) -> PathBuf {
    PathBuf::from(std::env::var_os("SystemRoot").unwrap_or_else(|| r"C:\Windows".into())).join(name)
}

/// Right after the computer has started everything wants to begin at once; this can wait.
pub fn quiet_start() -> Option<Duration> {
    (unsafe { GetTickCount64() } < 180_000 && autostart() == Some(true)).then_some(Duration::from_secs(30))
}

fn decoded(png: &[u8]) -> Option<MenuIcon> {
    let (rgba, width, height) = super::pixels(png);
    MenuIcon::from_rgba(rgba, width, height).ok()
}

/// Windows' menus have one action a line, so this line is the stop.
pub fn work_item(work: &Work, plain: &dyn Fn(&str) -> String) -> Box<dyn IsMenuItem> {
    let logo: &[u8] = if work.provider == "claude" { include_bytes!("../../../static/icons/chat_icons/claude.png") } else { include_bytes!("../../../static/icons/chat_icons/chatgpt.png") };
    Box::new(IconMenuItem::with_id(&work.stop.command, format!("{}\t{}", plain(&work.stop.text), plain(&work.text)), true, decoded(logo), None))
}

/// The line with the state: a dot in its colour, the account at the right edge.
pub fn special_item(item: &Item, plain: &dyn Fn(&str) -> String) -> Option<Box<dyn IsMenuItem>> {
    let colour = match (item.dot, dark()) {
        ("", _) => return None,
        ("good", false) => [33, 120, 99],
        ("good", true) => [109, 192, 164],
        ("attention", false) => [183, 121, 31],
        ("attention", true) => [224, 180, 92],
        (_, false) => [110, 110, 115],
        (_, true) => [161, 161, 166],
    };
    let text = if item.detail.is_empty() { plain(&item.text) } else { format!("{}\t{}", plain(&item.text), plain(&item.detail)) };
    Some(Box::new(IconMenuItem::with_id(&item.command, text, true, dot(colour), None)))
}

fn dot([red, green, blue]: [u8; 3]) -> Option<MenuIcon> {
    const SIDE: u32 = 32;
    let rgba = (0..SIDE * SIDE)
        .flat_map(|index| {
            let (x, y) = (f64::from(index % SIDE) - 15.5, f64::from(index / SIDE) - 15.5);
            let cover = (7.5 - x.hypot(y)).clamp(0.0, 1.0);
            [red, green, blue, (cover * 255.0) as u8]
        })
        .collect();
    MenuIcon::from_rgba(rgba, SIDE, SIDE).ok()
}

pub fn adorn(_: &Menu, _: &view::Menu) {}

/// The Store has put it where it belongs, and Windows replaces a package as a whole or not at all.
pub fn settle() -> bool {
    false
}

pub fn on_trial() -> bool {
    false
}

pub fn proven() {}
