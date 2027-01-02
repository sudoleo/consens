//! The few things each system does its own way.

#[cfg(target_os = "macos")]
mod mac;
#[cfg(target_os = "macos")]
mod mac_adoption;
#[cfg(target_os = "macos")]
pub use mac_adoption::Adoption;
#[cfg(target_os = "macos")]
mod mac_menu;
#[cfg(target_os = "macos")]
mod mac_move;
#[cfg(target_os = "macos")]
mod mac_progress;
#[cfg(target_os = "macos")]
pub use mac::*;
#[cfg(target_os = "macos")]
pub use mac_move::service_unavailable;
#[cfg(target_os = "macos")]
pub use mac_progress::{PROGRESS, run as show_progress};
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

pub fn pixels(picture: &[u8]) -> (Vec<u8>, u32, u32) {
    let mut reader = png::Decoder::new(std::io::Cursor::new(picture)).read_info().expect("our own picture");
    let mut rgba = vec![0; reader.output_buffer_size().unwrap_or_default()];
    let info = reader.next_frame(&mut rgba).expect("our own picture");
    (rgba, info.width, info.height)
}

pub fn now() -> f64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0.0, |since| since.as_millis() as f64)
}

/// Without the feature there is no such thing, and the type has no value.
#[cfg(not(all(feature = "picture", target_os = "macos")))]
pub enum Picture {}

#[cfg(not(all(feature = "picture", target_os = "macos")))]
impl Picture {
    pub fn prepare<T>(&self, _: &mut tao::event_loop::EventLoop<T>) {
        match *self {}
    }

    pub fn draw(&self, _: &tao::window::Window, _: &wry::WebView) {
        match *self {}
    }
}
#[cfg(all(feature = "picture", target_os = "macos"))]
mod picture;
#[cfg(all(feature = "picture", target_os = "macos"))]
pub use picture::{Picture, picture_of_menu, picture_of_progress};
