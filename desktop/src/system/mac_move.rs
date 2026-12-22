//! Opened from the downloads or a disk image, the app moves itself to where
//! apps live and starts again there. An older copy is kept beside it until the
//! new one has really begun, and comes back when it does not.
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, Instant};

use objc2::rc::Retained;
use objc2_app_kit::NSRunningApplication;
use objc2_foundation::NSString;

const ID: &str = "io.consens.desktop";
/// Never the name of the download: that one can be "consens 2.app" or anything else.
const NAME: &str = "consens.app";
const NEW: &str = ".consens-new.app";
const OLD: &str = ".consens-old.app";
const GONE: &str = ".consens-gone.app";
/// macOS checks a new app before its first start, which takes a while on an old Mac.
const PATIENCE: Duration = Duration::from_secs(60);

fn done(command: &mut Command) -> bool {
    command.status().is_ok_and(|status| status.success())
}

fn ours(app: &Path) -> bool {
    let found = Command::new("/usr/bin/plutil").args(["-extract", "CFBundleIdentifier", "raw", "-o", "-"]).arg(app.join("Contents").join("Info.plist")).output();
    found.is_ok_and(|found| found.status.success() && String::from_utf8_lossy(&found.stdout).trim() == ID)
}

/// Out of the way first: an app that is half deleted must not stand under its name.
fn discard(app: &Path) -> bool {
    let gone = app.with_file_name(GONE);
    let _ = std::fs::remove_dir_all(&gone);
    let moved = std::fs::rename(app, &gone).is_ok();
    let _ = std::fs::remove_dir_all(&gone);
    moved
}

/// Complete or not at all. A copy that was there lies beside the new one afterwards.
fn move_into(app: &Path, folder: &Path) -> Option<PathBuf> {
    let (there, fresh, old) = (folder.join(NAME), folder.join(NEW), folder.join(OLD));
    std::fs::create_dir_all(folder).ok()?;
    // Left by a move that was cut short: the last copy known to work.
    if old.exists() && !there.exists() {
        std::fs::rename(&old, &there).ok()?;
    }
    if there.exists() && !ours(&there) {
        return None;
    }
    let _ = std::fs::remove_dir_all(&fresh);
    if !done(Command::new("/usr/bin/ditto").arg(app).arg(&fresh)) || !ours(&fresh) {
        let _ = std::fs::remove_dir_all(&fresh);
        return None;
    }
    // The person has opened it and macOS has agreed; it would ask a second time for the copy.
    done(Command::new("/usr/bin/xattr").args(["-dr", "com.apple.quarantine"]).arg(&fresh));
    // With both there, the one in the middle has never begun and is not worth keeping.
    let free = if !there.exists() {
        true
    } else if old.exists() {
        discard(&there)
    } else {
        std::fs::rename(&there, &old).is_ok()
    };
    if free && std::fs::rename(&fresh, &there).is_ok() {
        return Some(there);
    }
    if !there.exists() {
        // Should this fail as well, the old copy stays where the next move finds it.
        let _ = std::fs::rename(&old, &there);
    }
    let _ = std::fs::remove_dir_all(&fresh);
    None
}

/// The new copy has not begun: the old one takes its place again.
fn put_back(folder: &Path) -> bool {
    let (there, old) = (folder.join(NAME), folder.join(OLD));
    old.exists() && (!there.exists() || discard(&there)) && std::fs::rename(&old, &there).is_ok()
}

fn others() -> Vec<Retained<NSRunningApplication>> {
    let own = std::process::id() as i32;
    NSRunningApplication::runningApplicationsWithBundleIdentifier(&NSString::from_str(ID)).iter().filter(|other| other.processIdentifier() != own).collect()
}

fn until(limit: Duration, reached: impl Fn() -> bool) -> bool {
    let end = Instant::now() + limit;
    while !reached() {
        if Instant::now() > end {
            return false;
        }
        std::thread::sleep(Duration::from_millis(200));
    }
    true
}

/// The program under it ends with it.
fn end(others: &[Retained<NSRunningApplication>]) {
    // Not `isTerminated`, which only changes while an event loop runs.
    let ended = || others.iter().all(|other| unsafe { libc::kill(other.processIdentifier(), 0) } != 0);
    others.iter().for_each(|other| {
        other.terminate();
    });
    if !until(Duration::from_secs(10), ended) {
        others.iter().for_each(|other| {
            other.forceTerminate();
        });
        until(Duration::from_secs(5), ended);
    }
}

/// With LSMultipleInstancesProhibited in Info.plist this would report success and start nothing while this process still runs.
fn open(app: &Path) -> bool {
    done(Command::new("/usr/bin/open").arg("-n").arg(app))
}

/// This bundle, when it is one.
fn bundle() -> Option<PathBuf> {
    let app = std::env::current_exe().ok()?.canonicalize().ok()?.ancestors().nth(3)?.to_path_buf();
    app.extension().is_some_and(|end| end == "app").then_some(app)
}

/// Returns true when another copy has taken over.
pub fn settle() -> bool {
    let (Some(home), Some(app)) = (std::env::var_os("HOME").map(PathBuf::from), bundle()) else { return false };
    // macOS runs an app it does not know yet from a random read-only place.
    let passing = app.starts_with("/Volumes") || app.starts_with(home.join("Downloads")) || app.components().any(|part| part.as_os_str() == "AppTranslocation");
    if !passing || !ours(&app) {
        return false;
    }
    end(&others());
    let Some(there) = [PathBuf::from("/Applications"), home.join("Applications")].iter().find_map(|folder| move_into(&app, folder)) else { return false };
    let old = there.with_file_name(OLD);
    let opened = open(&there);
    if !old.exists() || (opened && until(PATIENCE, || !old.exists())) {
        return opened;
    }
    end(&others());
    // It may have begun in this very moment; then its own copy is what there is.
    let _ = there.parent().is_some_and(put_back);
    open(&there)
}

fn kept(name: &str) -> Option<PathBuf> {
    let app = bundle()?;
    let found = app.with_file_name(name);
    (app.file_name()? == NAME && found.exists()).then_some(found)
}

/// This copy is new here and the one before it still waits beside it.
pub fn on_trial() -> bool {
    kept(OLD).is_some()
}

/// The program has answered: the copy before this one is not needed any more.
pub fn proven() {
    let old = kept(OLD);
    if old.is_none() && kept(GONE).is_none() {
        return;
    }
    let Some(app) = bundle() else { return };
    // At once under another name, which is what the waiting copy looks for.
    let gone = app.with_file_name(GONE);
    if let Some(old) = old {
        let _ = std::fs::remove_dir_all(&gone);
        let _ = std::fs::rename(old, &gone);
    }
    std::thread::spawn(move || std::fs::remove_dir_all(gone));
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Place(PathBuf);

    impl Place {
        fn new(name: &str) -> Self {
            let place = std::env::temp_dir().join(format!("consens-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&place);
            std::fs::create_dir_all(place.join("Applications")).unwrap();
            Self(place)
        }

        fn folder(&self) -> PathBuf {
            self.0.join("Applications")
        }

        /// An app that is only its name and a word to tell it by.
        fn app(&self, at: &str, id: &str, word: &str) -> PathBuf {
            let app = self.0.join(at);
            std::fs::create_dir_all(app.join("Contents")).unwrap();
            std::fs::write(app.join("Contents").join("Info.plist"), format!("<plist version=\"1.0\"><dict><key>CFBundleIdentifier</key><string>{id}</string></dict></plist>")).unwrap();
            std::fs::write(app.join("word"), word).unwrap();
            app
        }

        fn word(&self, name: &str) -> String {
            std::fs::read_to_string(self.folder().join(name).join("word")).unwrap_or_default()
        }

        fn names(&self) -> Vec<String> {
            let mut names: Vec<_> = std::fs::read_dir(self.folder()).unwrap().map(|entry| entry.unwrap().file_name().into_string().unwrap()).collect();
            names.sort();
            names
        }
    }

    impl Drop for Place {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn the_new_copy_gets_the_fixed_name_and_the_old_one_stays_beside_it() {
        let place = Place::new("move");
        let app = place.app("Downloads/consens 2.app", ID, "new");
        assert!(done(Command::new("/usr/bin/xattr").args(["-w", "com.apple.quarantine", "0081;0;x;"]).arg(&app)));
        let there = move_into(&app, &place.folder()).unwrap();
        assert_eq!((there.file_name().unwrap().to_str(), place.names()), (Some(NAME), vec![NAME.to_string()]));
        let marks = Command::new("/usr/bin/xattr").arg(&there).output().unwrap();
        assert!(!String::from_utf8_lossy(&marks.stdout).contains("quarantine"));

        let newer = place.app("Downloads/consens 3.app", ID, "newer");
        assert!(move_into(&newer, &place.folder()).is_some());
        assert_eq!((place.word(NAME), place.word(OLD)), ("newer".into(), "new".into()));
        assert!(put_back(&place.folder()));
        assert_eq!((place.word(NAME), place.names()), ("new".into(), vec![NAME.to_string()]));
        assert!(!put_back(&place.folder()));
        assert_eq!(place.word(NAME), "new");
    }

    #[test]
    fn what_is_not_ours_is_neither_replaced_nor_moved_in() {
        let place = Place::new("foreign");
        place.app("Applications/consens.app", "com.example.consens", "theirs");
        let app = place.app("Downloads/consens.app", ID, "new");
        assert!(move_into(&app, &place.folder()).is_none());
        assert_eq!((place.word(NAME), place.names()), ("theirs".into(), vec![NAME.to_string()]));
        let other = place.app("Downloads/other.app", "com.example.other", "other");
        assert!(move_into(&other, &place.0.join("empty")).is_none());
        assert_eq!(std::fs::read_dir(place.0.join("empty")).unwrap().count(), 0);
        std::fs::write(place.0.join("file"), "").unwrap();
        assert!(move_into(&app, &place.0.join("file").join("no")).is_none());
    }

    #[test]
    fn a_move_cut_short_never_costs_the_copy_that_worked() {
        let place = Place::new("cut");
        place.app("Applications/.consens-old.app", ID, "works");
        // The copy does not succeed: the last good one is in its place again.
        assert!(move_into(&place.0.join("Downloads/missing.app"), &place.folder()).is_none());
        assert_eq!((place.word(NAME), place.names()), ("works".into(), vec![NAME.to_string()]));

        // Moved, but never begun; then the next version comes.
        assert!(move_into(&place.app("Downloads/2.app", ID, "never began"), &place.folder()).is_some());
        assert!(move_into(&place.app("Downloads/3.app", ID, "third"), &place.folder()).is_some());
        assert_eq!((place.word(NAME), place.word(OLD), place.names().len()), ("third".into(), "works".into(), 2));
    }
}
