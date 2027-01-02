//! With a state on standard input:
//!   consens --picture <pair|access|device|hold|leave> <light|dark> <file>   a window's picture, without showing one or coming to the front
//!   consens --picture progress <light|dark> <file>       the window of an installation, for a line such as "de install" or "en check still"
//!   consens --picture menu <light|dark>                  opens the menu for two seconds; only the system can draw it, and only on the screen
use std::process::exit;

use block2::RcBlock;
use objc2::rc::Retained;
use objc2::{AnyThread, MainThreadMarker};
use objc2_app_kit::{NSAppearance, NSApplication, NSApplicationActivationPolicy, NSBitmapImageFileType, NSBitmapImageRep, NSImage, NSMenu, NSWindow};
use objc2_foundation::{NSDictionary, NSError, NSNumber, NSPoint, NSString};
use objc2_web_kit::WKSnapshotConfiguration;
use tao::event_loop::EventLoop;
use tao::platform::macos::{ActivationPolicy, EventLoopExtMacOS, WindowExtMacOS};
use tao::window::Window;
use tray_icon::menu::ContextMenu;
use wry::{WebView, WebViewExtMacOS};

pub struct Picture {
    dark: bool,
    file: String,
}

fn look(dark: bool) {
    let Some(main) = MainThreadMarker::new() else { return };
    let name = NSString::from_str(if dark { "NSAppearanceNameDarkAqua" } else { "NSAppearanceNameAqua" });
    NSApplication::sharedApplication(main).setAppearance(NSAppearance::appearanceNamed(&name).as_deref());
}

pub fn picture_of_menu(args: &[String]) {
    let Some(main) = MainThreadMarker::new() else { return };
    NSApplication::sharedApplication(main).setActivationPolicy(NSApplicationActivationPolicy::Accessory);
    look(args.first().is_some_and(|look| look == "dark"));
    let mut line = String::new();
    let _ = std::io::stdin().read_line(&mut line);
    let state = serde_json::from_str(&line).unwrap_or_else(|_| exit(2));
    let menu = crate::menu::build(&crate::view::menu(&state, super::now()));
    std::thread::spawn(|| {
        std::thread::sleep(std::time::Duration::from_secs(2));
        exit(0);
    });
    if let Some(menu) = unsafe { menu.ns_menu().cast::<NSMenu>().as_ref() } {
        println!("opening {}", super::now());
        menu.popUpMenuPositioningItem_atLocation_inView(None, NSPoint::new(60.0, 560.0), None);
    }
}

pub fn picture_of_progress(args: &[String]) {
    let (Some(main), Some(file)) = (MainThreadMarker::new(), args.get(1)) else { return };
    NSApplication::sharedApplication(main).setActivationPolicy(NSApplicationActivationPolicy::Prohibited);
    look(args.first().is_some_and(|look| look == "dark"));
    let mut line = String::new();
    let _ = std::io::stdin().read_line(&mut line);
    let words: Vec<&str> = line.split_whitespace().collect();
    let window = super::mac_progress::Window::new(main, words.contains(&"de"));
    if let Some(step) = words.iter().find_map(|word| super::mac_progress::Step::named(word)) {
        window.say(step);
    }
    window.tick(words.contains(&"still"));
    if let Some(frame) = window.window.contentView().and_then(|view| unsafe { view.superview() }) {
        let bounds = frame.bounds();
        if let Some(bitmap) = frame.bitmapImageRepForCachingDisplayInRect(bounds) {
            frame.cacheDisplayInRect_toBitmapImageRep(bounds, &bitmap);
            write(&bitmap, file);
        }
    }
}

fn write(bitmap: &NSBitmapImageRep, file: &str) {
    let data = unsafe { bitmap.representationUsingType_properties(NSBitmapImageFileType::PNG, &NSDictionary::new()) };
    if let Some(data) = data {
        let _ = std::fs::write(file, data.to_vec());
    }
}

impl Picture {
    pub fn new(args: &[String]) -> Self {
        Self { dark: args.first().is_some_and(|look| look == "dark"), file: args.get(1).cloned().unwrap_or_else(|| exit(2)) }
    }

    pub fn prepare<T>(&self, events: &mut EventLoop<T>) {
        events.set_activation_policy(ActivationPolicy::Prohibited);
        events.set_activate_ignoring_other_apps(false);
        look(self.dark);
    }

    /// `<file>` is the page, `<file>.frame.png` the window around it as the system draws it.
    pub fn draw(&self, window: &Window, page: &WebView) {
        let Some(main) = MainThreadMarker::new() else { return };
        let native: Option<&NSWindow> = unsafe { window.ns_window().cast::<NSWindow>().as_ref() };
        if let Some(frame) = native.and_then(|window| unsafe { window.contentView()?.superview() }) {
            let bounds = frame.bounds();
            if let Some(bitmap) = frame.bitmapImageRepForCachingDisplayInRect(bounds) {
                frame.cacheDisplayInRect_toBitmapImageRep(bounds, &bitmap);
                write(&bitmap, &format!("{}.frame.png", self.file));
            }
        }
        let settings = unsafe { WKSnapshotConfiguration::new(main) };
        let width = window.inner_size().to_logical::<f64>(window.scale_factor()).width;
        unsafe { settings.setSnapshotWidth(Some(&NSNumber::new_f64(width * 2.0 / window.scale_factor()))) };
        let file = self.file.clone();
        let done = RcBlock::new(move |image: *mut NSImage, _: *mut NSError| {
            let image: Option<Retained<NSImage>> = unsafe { Retained::retain(image) };
            if let Some(bitmap) = image.and_then(|image| NSBitmapImageRep::initWithData(NSBitmapImageRep::alloc(), &*image.TIFFRepresentation()?)) {
                write(&bitmap, &file);
                exit(0);
            }
            exit(1);
        });
        unsafe { page.webview().takeSnapshotWithConfiguration_completionHandler(Some(&settings), &done) };
    }
}
