//! The computer app of consens (docs/connect.md, "Einrichten ohne Terminal").
//!
//! One binary, two kinds of process. The one that stays is only a symbol and
//! starts the program that does the work (connect/, in the bundled Node). A
//! window is a process of its own that ends when it closes, so that nobody
//! pays for a browser engine they are not looking at.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod menu;
mod program;
mod questions;
mod state;
mod stay;
mod system;
mod view;
mod window;
mod words;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.first().map(String::as_str) {
        #[cfg(all(feature = "picture", target_os = "macos"))]
        Some("--picture") if args.get(1).is_some_and(|kind| kind == "menu") => system::picture_of_menu(&args[2..]),
        #[cfg(all(feature = "picture", target_os = "macos"))]
        Some("--picture") if args.get(1).is_some_and(|kind| kind == "progress") => system::picture_of_progress(&args[2..]),
        #[cfg(all(feature = "picture", target_os = "macos"))]
        Some("--picture") => window::run(args.get(1).map_or("", String::as_str), false, Some(system::Picture::new(&args[2..]))),
        #[cfg(target_os = "macos")]
        Some(system::PROGRESS) => system::show_progress(args.get(1).map_or("", String::as_str)),
        Some("--window") => window::run(args.get(1).map_or("", String::as_str), args.get(2).is_some_and(|how| how == "quiet"), None),
        _ => stay::run(),
    }
}
