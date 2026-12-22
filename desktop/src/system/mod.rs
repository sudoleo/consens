//! The few things each system does its own way.

#[cfg(target_os = "macos")]
mod mac;
#[cfg(target_os = "macos")]
mod mac_menu;
#[cfg(target_os = "macos")]
pub use mac::*;
#[cfg(windows)]
mod windows;
#[cfg(windows)]
pub use windows::*;

/// A moment on the clock of this computer.
#[derive(Clone, Copy, Debug)]
pub struct Local {
    pub month: u32,
    pub day: u32,
    pub hour: u32,
    pub minute: u32,
}

pub fn now() -> f64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0.0, |since| since.as_millis() as f64)
}

/// Without the feature there is no such thing, and the type has no value.
#[cfg(not(feature = "picture"))]
pub enum Picture {}

#[cfg(not(feature = "picture"))]
impl Picture {
    pub fn prepare<T>(&self, _: &mut tao::event_loop::EventLoop<T>) {
        match *self {}
    }

    pub fn draw(&self, _: &tao::window::Window, _: &wry::WebView) {
        match *self {}
    }
}
#[cfg(feature = "picture")]
mod picture;
#[cfg(feature = "picture")]
pub use picture::{Picture, picture_of_menu};
