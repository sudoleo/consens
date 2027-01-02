//! The two signed copies and a locked plan identify both sides of an interrupted
//! exchange. The trial reports its first state before the old copy is retired.
use std::ffi::CString;
use std::fs;
use std::io::{BufRead, BufReader, ErrorKind, Read, Write};
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, Instant};

use objc2::rc::Retained;
use objc2::runtime::{AnyClass, AnyObject};
use objc2::{AnyThread, msg_send};
use objc2_app_kit::{NSImage, NSRunningApplication};
use objc2_foundation::{NSData, NSSize, NSString};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::mac_progress::{self as progress, Step};

const ID: &str = "io.consens.desktop";
const NAME: &str = "consens.app";
const STAGE: &str = ".consens-install";
const RETIRED: &str = ".consens-retired";
const LEGACY: &str = ".consens-old.app";
const PATIENCE: Duration = Duration::from_secs(60);
const TRIAL: &str = "--consens-trial";
const QUARANTINE: &str = "com.apple.quarantine";

#[derive(Debug, PartialEq)]
enum Issue {
    Busy,
    Unknown,
    Service,
    Pairing,
    Restore,
    Older,
    /// What runs here is ahead of this download.
    Newer([u32; 3]),
    Permission,
    Space,
    Different,
    Backup,
    Start,
}

type Result<T> = std::result::Result<T, Issue>;

impl From<std::io::Error> for Issue {
    fn from(error: std::io::Error) -> Self {
        match error.raw_os_error() {
            Some(libc::ENOSPC | libc::EDQUOT) => Self::Space,
            _ => Self::Permission,
        }
    }
}

impl Issue {
    fn message(&self, de: bool) -> (&'static str, &'static str, &'static str) {
        match (self, de) {
            (Self::Busy, true) => ("consens arbeitet noch", "Deine Antworten und Projekte laufen weiter. Öffne den Download erneut, wenn die Arbeit abgeschlossen ist.", "Fenster schließen"),
            (Self::Busy, false) => ("consens is still working", "Your replies and projects will keep running. Open the download again when they finish.", "Close window"),
            (Self::Service, true) => ("consens wird noch vorbereitet", "Auf deinem Mac läuft consens schon ohne App. Sobald es sich selbst aktualisiert hat, geht es hier von allein weiter.", "Erneut prüfen"),
            (Self::Service, false) => ("Preparing consens", "consens already runs on your Mac without the app. Once it has updated itself, installation continues here by itself.", "Check again"),
            (Self::Pairing, true) => ("Erst das Verbinden abschließen", "Verbinde dein Konto oder brich das Verbinden ab. Danach geht die Installation hier von selbst weiter.", "Verbinden fortsetzen"),
            (Self::Pairing, false) => ("Finish connecting first", "Connect your account or cancel connecting. Installation then continues here by itself.", "Continue connecting"),
            (Self::Restore, true) => ("Vorherige Version wiederherstellen?", "Die Aktualisierung von consens wurde unterbrochen. Deine bisherige Version kann wieder geöffnet werden.", "Version wiederherstellen"),
            (Self::Restore, false) => ("Restore the previous version?", "The consens update was interrupted. You can reopen your previous version.", "Restore version"),
            (Self::Unknown, true) => ("Status von consens nicht verfügbar", "Prüfe unter „Einstellungen“ → „Verbindungen“ das Menü neben deinem Mac. Öffne danach den Download erneut.", "Fenster schließen"),
            (Self::Unknown, false) => ("consens status unavailable", "Check the menu next to your Mac in Settings → Connections. Then reopen the download.", "Close window"),
            (Self::Older, true) => ("Installierte App öffnen?", "Auf deinem Mac ist bereits diese oder eine neuere Version von consens installiert.", "consens öffnen"),
            (Self::Older, false) => ("Open the installed app?", "This version of consens or a newer one is already on your Mac.", "Open consens"),
            (Self::Newer(_), true) => {
                ("Auf deinem Mac läuft eine neuere Version", "Dieser Download ist älter. consens läuft unverändert weiter. Auf consens.io siehst du, ob es schon eine neuere App gibt.", "Nach neuer App suchen")
            }
            (Self::Newer(_), false) => ("Your Mac has a newer version", "This download is older. consens keeps running as it is. Check consens.io to see if a newer app is available.", "Check for a new app"),
            (Self::Permission, true) => ("Programme im Finder zeigen?", "Du kannst hier keine Apps installieren. Bitte die Person, die diesen Mac verwaltet, um Schreibzugriff auf diesen Ordner.", "Ordner zeigen"),
            (Self::Permission, false) => ("Show Applications in Finder?", "You can’t install apps here. Ask the person who manages this Mac for permission to write to this folder.", "Show folder"),
            (Self::Space, true) => ("Speicherplatz prüfen?", "Für consens ist zu wenig Platz auf deinem Mac. Öffne den Download erneut, sobald Platz frei ist.", "Speicher öffnen"),
            (Self::Space, false) => ("Check available storage?", "There’s too little space on your Mac for consens. Open the download again after freeing up some space.", "Open Storage"),
            (Self::Different, true) => ("App im Finder zeigen?", "Diese Kopie von consens lässt sich nicht überprüfen. Sie bleibt unverändert.", "App zeigen"),
            (Self::Different, false) => ("Show the app in Finder?", "This copy of consens couldn’t be verified. It will stay as it is.", "Show app"),
            (Self::Backup, true) => ("Hilfe zu consens öffnen?", "consens kann die vorhandenen Dateien nicht sicher zuordnen. Sie bleiben erhalten. Der Support hilft dir bei der Installation.", "Hilfe öffnen"),
            (Self::Backup, false) => ("Open consens help?", "consens can’t verify the existing files. They’ll stay in place. Support can help you finish installing.", "Open help"),
            (Self::Start, true) => ("Programme im Finder zeigen?", "consens konnte nicht starten. Öffne die App im Ordner „Programme“ erneut.", "Ordner zeigen"),
            (Self::Start, false) => ("Show Applications in Finder?", "consens couldn’t start. Try opening the app again in Applications.", "Show folder"),
        }
    }

    fn ask(&self) -> bool {
        #[cfg(test)]
        if matches!(self, Self::Restore) {
            return matches!(std::env::var("CONSENS_TEST_INTERRUPT").as_deref(), Ok("recover" | "again"));
        }
        progress::end();
        let Some(alert) = self.alert(super::mac::language().starts_with("de")) else { return false };
        let choice: isize = unsafe { msg_send![&*alert, runModal] };
        take_away(&alert);
        choice == 1000 && !matches!(self, Self::Busy | Self::Unknown)
    }

    fn alert(&self, de: bool) -> Option<Retained<AnyObject>> {
        let (question, text, action) = self.message(de);
        let class = AnyClass::get(c"NSAlert")?;
        super::mac::to_front();
        let close = matches!(self, Self::Busy | Self::Unknown);
        // No default key equivalent. A Return intended for another window must not accept.
        unsafe {
            let alert: Retained<AnyObject> = msg_send![class, new];
            if let Some(image) = icon() {
                let _: () = msg_send![&*alert, setIcon: &*image];
            }
            let _: () = msg_send![&*alert, setMessageText: &*NSString::from_str(question)];
            let _: () = msg_send![&*alert, setInformativeText: &*NSString::from_str(text)];
            let cancel = match (self, de) {
                (Self::Service | Self::Pairing | Self::Newer(_), true) => "Später",
                (Self::Service | Self::Pairing | Self::Newer(_), false) => "Later",
                (_, true) => "Abbrechen",
                (_, false) => "Cancel",
            };
            for label in [action, cancel].into_iter().take(if close { 1 } else { 2 }) {
                let button: Retained<AnyObject> = msg_send![&*alert, addButtonWithTitle: &*NSString::from_str(label)];
                let _: () = msg_send![&*button, setKeyEquivalent: &*NSString::from_str("")];
            }
            Some(alert)
        }
    }

    fn show(&self, folder: &Path) {
        if !self.ask() {
            return;
        }
        let mut open = Command::new("/usr/bin/open");
        match self {
            Self::Space => open.arg("x-apple.systempreferences:com.apple.settings.Storage"),
            Self::Backup => open.arg("https://consens.io/support"),
            // The page offers an app only when it is at least what runs here, so nobody downloads this one again.
            Self::Newer([major, minor, patch]) => open.arg(format!("https://www.consens.io/app?connect=desktop-update&have={major}.{minor}.{patch}")),
            Self::Different => open.arg("-R").arg(folder.join(NAME)),
            Self::Older => open.arg(folder.join(NAME)),
            _ => open.arg(folder),
        };
        let _ = open.status();
    }
}

// Launch Services may still be indexing a newly mounted download.
pub(super) fn icon() -> Option<Retained<NSImage>> {
    let bytes = fs::read(bundle()?.join("Contents/Resources/consens.icns")).ok()?;
    let image = NSImage::initWithData(NSImage::alloc(), &NSData::with_bytes(&bytes))?;
    image.setSize(NSSize::new(64.0, 64.0));
    Some(image)
}

/// AppKit would do it with the next turn of the run loop. Installing or restoring holds that up for seconds, with an answered window in front of the person.
fn take_away(alert: &AnyObject) {
    unsafe {
        let window: Retained<AnyObject> = msg_send![alert, window];
        let _: () = msg_send![&*window, orderOut: None::<&AnyObject>];
        if let Some(drawing) = AnyClass::get(c"CATransaction") {
            let _: () = msg_send![drawing, flush];
        }
    }
}

pub fn service_unavailable() {
    Issue::Unknown.ask();
}

fn present(path: &Path) -> bool {
    !matches!(fs::symlink_metadata(path), Err(e) if e.kind() == ErrorKind::NotFound)
}

fn field(app: &Path, name: &str) -> Result<String> {
    let output = Command::new("/usr/bin/plutil").args(["-extract", name, "raw", "-o", "-"]).arg(app.join("Contents/Info.plist")).output()?;
    if !output.status.success() {
        return Err(Issue::Different);
    }
    Ok(String::from_utf8_lossy(&output.stdout).trim().to_owned())
}

fn version(text: &str) -> Result<[u32; 3]> {
    let parts: Vec<_> = text.split('.').map(str::parse::<u32>).collect::<std::result::Result<_, _>>().map_err(|_| Issue::Different)?;
    parts.try_into().map_err(|_| Issue::Different)
}

#[derive(Debug, PartialEq, Serialize, Deserialize)]
struct Copy {
    version: [u32; 3],
    test: bool,
    inode: u64,
    hash: String,
}

fn inspect(app: &Path) -> Result<Copy> {
    let info = fs::symlink_metadata(app).map_err(|_| Issue::Different)?;
    if !info.is_dir() || field(app, "CFBundleIdentifier")? != ID || field(app, "CFBundleExecutable")? != "consens" {
        return Err(Issue::Different);
    }
    let version = version(&field(app, "CFBundleVersion")?)?;
    let description = Command::new("/usr/bin/codesign").arg("-dvvv").arg(app).output()?;
    let details = String::from_utf8_lossy(&description.stderr);
    let test = details.lines().any(|line| line == "Signature=adhoc");
    let hash = details.lines().find_map(|line| line.strip_prefix("CDHash=")).ok_or(Issue::Different)?.to_owned();
    let mut verify = Command::new("/usr/bin/codesign");
    verify.args(["--verify", "--deep", "--strict", "--all-architectures"]);
    if !test {
        let team = include_str!("../../mac/team.txt").trim();
        verify.arg(format!(r#"-R=anchor apple generic and identifier "{ID}" and certificate leaf[subject.OU] = "{team}" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists"#));
    }
    if !description.status.success() || !verify.arg(app).status()?.success() {
        return Err(Issue::Different);
    }
    Ok(Copy { version, test, inode: info.ino(), hash })
}

fn compatible(source: &Path, next: &Copy, installed: &Path, before: &Copy) -> Result<()> {
    // Test copies only exchange with test copies carrying the exact same embedded runtime.
    let runtime = "Contents/MacOS/consens-connect";
    if next.test != before.test || (next.test && !Command::new("/usr/bin/cmp").arg("-s").arg(source.join(runtime)).arg(installed.join(runtime)).status()?.success()) {
        return Err(Issue::Different);
    }
    if next.version <= before.version {
        return Err(Issue::Older);
    }
    Ok(())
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

fn others() -> bool {
    let own = std::process::id() as i32;
    NSRunningApplication::runningApplicationsWithBundleIdentifier(&NSString::from_str(ID)).iter().any(|other| other.processIdentifier() != own && !progress::is_window(other.processIdentifier()))
}

fn request(socket: &Path, line: &str) -> Result<Option<Value>> {
    let mut stream = match UnixStream::connect(socket) {
        Ok(stream) => stream,
        Err(e) if matches!(e.kind(), ErrorKind::NotFound | ErrorKind::ConnectionRefused) => return Ok(None),
        Err(_) => return Err(Issue::Unknown),
    };
    let wait = Some(Duration::from_secs(3));
    stream.set_read_timeout(wait)?;
    stream.set_write_timeout(wait)?;
    writeln!(stream, "{line}").map_err(|_| Issue::Unknown)?;
    let mut reply = String::new();
    BufReader::new(stream.take(128 * 1024)).read_line(&mut reply).map_err(|_| Issue::Unknown)?;
    serde_json::from_str(&reply).map(Some).map_err(|_| Issue::Unknown)
}

fn busy(answer: &Value) -> Issue {
    if answer["connecting"].is_string() { Issue::Pairing } else { Issue::Busy }
}

fn status(socket: &Path) -> Result<Option<Value>> {
    idle(request(socket, "status"))
}

/// What the service answered, if it may be stopped.
fn idle(reply: Result<Option<Value>>) -> Result<Option<Value>> {
    let Some(answer) = reply? else {
        return if others() { Err(Issue::Unknown) } else { Ok(None) };
    };
    match answer["busy"].as_bool() {
        Some(true) => Err(busy(&answer)),
        None if answer["host"].is_null() && answer["version"].is_string() && answer["pid"].is_u64() => Err(Issue::Service),
        Some(false) if answer["update"]["holding"]["answers"].as_u64().unwrap_or_default() == 0 => Ok(Some(answer)),
        _ => Err(Issue::Unknown),
    }
}

// The terminal service keeps its own handover with an idle check at the moment it stops.
fn release(socket: &Path, update: bool) -> Result<bool> {
    let Some(current) = status(socket)? else { return Ok(false) };
    if current["host"] != "desktop" {
        return Ok(false);
    }
    let pid = current["pid"].as_u64().ok_or(Issue::Unknown)?;
    let parent = current["parent"].as_u64().ok_or(Issue::Unknown)?;
    if !update || parent == 0 {
        return Err(Issue::Unknown);
    }
    let command = format!("replace {}", json!({ "pid": pid }));
    let response = request(socket, &command)?.ok_or(Issue::Unknown)?;
    if response["replacing"] != true {
        return Err(busy(&response));
    }
    if !until(Duration::from_secs(15), || unsafe { libc::kill(parent as i32, 0) } != 0 && matches!(request(socket, "status"), Ok(None))) {
        return Err(Issue::Unknown);
    }
    Ok(true)
}

fn socket(home: &Path) -> PathBuf {
    let root = std::env::var_os("CONSENS_HOME").map(PathBuf::from).unwrap_or_else(|| home.join(".consens"));
    let file = root.join("connect.sock");
    if file.as_os_str().len() < 100 {
        return file;
    }
    // Same fallback address as connect/control.mjs for long home directories.
    unsafe extern "C" {
        fn CC_SHA256(bytes: *const u8, len: u32, digest: *mut u8) -> *mut u8;
    }
    let bytes = root.as_os_str().as_bytes();
    let mut digest = [0; 32];
    unsafe { CC_SHA256(bytes.as_ptr(), bytes.len() as u32, digest.as_mut_ptr()) };
    let key = format!("{:016x}", u64::from_be_bytes(digest[..8].try_into().unwrap()));
    PathBuf::from(format!("/tmp/consens-{key}.sock"))
}

// macOS can exchange both directories as one filesystem operation. A first install must not overwrite a concurrent one.
fn exchange(from: &Path, to: &Path, existing: bool) -> Result<()> {
    unsafe extern "C" {
        fn renamex_np(from: *const libc::c_char, to: *const libc::c_char, flags: u32) -> i32;
    }
    let from = CString::new(from.as_os_str().as_bytes()).map_err(|_| Issue::Permission)?;
    let to = CString::new(to.as_os_str().as_bytes()).map_err(|_| Issue::Permission)?;
    const RENAME_SWAP: u32 = 2;
    const RENAME_EXCL: u32 = 4;
    let flags = if existing { RENAME_SWAP } else { RENAME_EXCL };
    if unsafe { renamex_np(from.as_ptr(), to.as_ptr(), flags) } == 0 { Ok(()) } else { Err(std::io::Error::last_os_error().into()) }
}

fn checkpoint(name: &str) {
    #[cfg(test)]
    if std::env::var("CONSENS_TEST_INTERRUPT").as_deref() == Ok(name) {
        unsafe { libc::raise(libc::SIGKILL) };
    }
    #[cfg(not(test))]
    let _ = name;
}

fn open(app: &Path, trial: bool) -> bool {
    #[cfg(test)]
    if let Ok(interruption) = std::env::var("CONSENS_TEST_INTERRUPT") {
        if trial {
            checkpoint("launched");
            if matches!(interruption.as_str(), "reverted" | "reverting") {
                return false;
            }
            mark(&app.with_file_name(STAGE), "started").unwrap();
            checkpoint("confirmed");
        }
        return true;
    }
    let mut command = Command::new("/usr/bin/open");
    command.arg("-n").arg(app);
    if trial {
        command.args(["--args", TRIAL]);
    }
    command.status().is_ok_and(|status| status.success())
}

fn prepare(app: &Path, fresh: &Path, expected: &Copy) -> Result<Copy> {
    let copy = Command::new("/usr/bin/ditto").env_remove("DITTONORSRC").env("LC_ALL", "C").arg("--qtn").arg(app).arg(fresh).output()?;
    if !copy.status.success() {
        let reason = String::from_utf8_lossy(&copy.stderr);
        return Err(if reason.contains("No space left") || reason.contains("quota exceeded") { Issue::Space } else { Issue::Permission });
    }
    progress::show(Step::Check);
    let next = inspect(fresh)?;
    if next.hash != expected.hash || next.test != expected.test || next.version != expected.version {
        return Err(Issue::Different);
    }
    // macOS runs a marked app from a shadow folder, where it would take itself for a download for good.
    // What the person has just let in is this very code, so the verified copy of it needs no second question.
    #[cfg(not(test))]
    if !admitted(fresh, std::process::id()) {
        return Err(Issue::Different);
    }
    if !Command::new("/usr/bin/xattr").args(["-d", "-r", "-s", QUARANTINE]).arg(fresh).status()?.success() {
        return Err(Issue::Permission);
    }
    Ok(next)
}

/// Whether `process` runs the code of this copy. Under Rosetta it may be the one for the other processor.
fn admitted(copy: &Path, process: u32) -> bool {
    let hash = |target: &[&std::ffi::OsStr]| {
        let output = Command::new("/usr/bin/codesign").arg("-dvvv").args(target).output().ok().filter(|output| output.status.success())?;
        String::from_utf8_lossy(&output.stderr).lines().find_map(|line| line.strip_prefix("CDHash=").map(str::to_owned))
    };
    let Some(running) = hash(&[format!("+{process}").as_ref()]) else { return false };
    let copy = copy.as_os_str();
    hash(&[copy]).as_ref() == Some(&running) || ["arm64", "x86_64"].iter().any(|kind| hash(&["-a".as_ref(), kind.as_ref(), copy]).as_ref() == Some(&running))
}

fn same(app: &Path, expected: &Copy) -> bool {
    inspect(app).as_ref() == Ok(expected)
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Plan {
    previous: Option<Copy>,
    next: Copy,
}

fn private(folder: &Path) -> Result<PathBuf> {
    let template = folder.join(".consens-prepare.XXXXXXXX");
    let mut name = CString::new(template.as_os_str().as_bytes()).map_err(|_| Issue::Permission)?.into_bytes_with_nul();
    if unsafe { libc::mkdtemp(name.as_mut_ptr().cast()) }.is_null() {
        return Err(std::io::Error::last_os_error().into());
    }
    Ok(Path::new(std::ffi::OsStr::from_bytes(&name[..name.len() - 1])).to_path_buf())
}

fn sync(folder: &Path) -> Result<()> {
    Ok(fs::File::open(folder)?.sync_all()?)
}

fn mark(stage: &Path, name: &str) -> Result<()> {
    fs::File::create_new(stage.join(name))?.sync_all()?;
    sync(stage)
}

// Publish only a complete copy. Until then a crash cannot reserve the installation slot.
fn publish(app: &Path, folder: &Path, previous: Option<Copy>, source: &Copy) -> Result<(Plan, fs::File)> {
    checkpoint("begin");
    let temp = private(folder)?;
    progress::show(if previous.is_some() { Step::Update } else { Step::Install });
    let result = (|| {
        let next = prepare(app, &temp.join(NAME), source)?;
        checkpoint("copied");
        let plan = Plan { previous, next };
        let mut file = fs::File::create_new(temp.join("plan.json"))?;
        file.try_lock().map_err(|_| Issue::Backup)?;
        let bytes = serde_json::to_vec(&plan).map_err(|_| Issue::Backup)?;
        file.write_all(&bytes)?;
        file.sync_all()?;
        sync(&temp)?;
        exchange(&temp, &folder.join(STAGE), false)?;
        Ok((plan, file))
    })();
    if result.is_err() {
        let _ = fs::remove_dir_all(&temp);
    }
    sync(folder)?;
    result
}

fn resume(stage: &Path) -> Result<(Plan, fs::File)> {
    let info = fs::symlink_metadata(stage)?;
    if !info.is_dir() || info.uid() != unsafe { libc::getuid() } || info.mode() & 0o077 != 0 {
        return Err(Issue::Backup);
    }
    let file = fs::OpenOptions::new().read(true).custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK).open(stage.join("plan.json"))?;
    // A closing installer may still hold the lock when its successor starts.
    for attempt in 0..=10 {
        match file.try_lock() {
            Ok(()) => break,
            Err(fs::TryLockError::WouldBlock) if attempt < 10 => std::thread::sleep(Duration::from_millis(50)),
            Err(_) => return Err(Issue::Backup),
        }
    }
    if !file.metadata()?.is_file() || file.metadata()?.len() > 4096 {
        return Err(Issue::Backup);
    }
    let plan = serde_json::from_reader(&file).map_err(|_| Issue::Backup)?;
    Ok((plan, file))
}

fn markers(stage: &Path, file: &fs::File) -> Result<(bool, bool)> {
    let saved = fs::symlink_metadata(stage.join("plan.json"))?;
    if !saved.is_file() || saved.ino() != file.metadata()?.ino() || saved.nlink() != 1 {
        return Err(Issue::Backup);
    }
    for entry in fs::read_dir(stage)? {
        let entry = entry?;
        let info = fs::symlink_metadata(entry.path())?;
        match entry.file_name().to_str() {
            Some(NAME) if info.is_dir() => {}
            Some("plan.json") if info.is_file() && info.ino() == file.metadata()?.ino() => {}
            Some("started" | "reverting") if info.is_file() && info.len() == 0 && info.nlink() == 1 => {}
            _ => return Err(Issue::Backup),
        }
    }
    let ready = present(&stage.join("started"));
    let reverting = present(&stage.join("reverting"));
    if ready && reverting { Err(Issue::Backup) } else { Ok((ready, reverting)) }
}

// Take an inventory before touching a single file. Remove only those entries,
// never a whole directory tree that might have gained other contents.
fn inventory(app: &Path) -> Result<Vec<(PathBuf, u64, bool)>> {
    fn visit(folder: &Path, names: &[&str], paths: &mut Vec<(PathBuf, u64, bool)>) -> Result<()> {
        let directory = fs::symlink_metadata(folder)?;
        if !directory.is_dir() {
            return Err(Issue::Backup);
        }
        for entry in fs::read_dir(folder)? {
            let entry = entry?;
            let name = entry.file_name().into_string().map_err(|_| Issue::Backup)?;
            if !names.contains(&name.as_str()) {
                return Err(Issue::Backup);
            }
            let allowed: &[&str] = match name.as_str() {
                "Contents" => &["Info.plist", "MacOS", "Resources", "_CodeSignature", "CodeResources"],
                "MacOS" => &["consens", "consens-connect"],
                "Resources" => &["consens.icns", "connect.mjs", "node-license.txt", "version.txt"],
                "_CodeSignature" => &["CodeResources"],
                _ => {
                    let info = fs::symlink_metadata(entry.path())?;
                    if !info.is_file() || info.nlink() != 1 {
                        return Err(Issue::Backup);
                    }
                    paths.push((entry.path(), info.ino(), false));
                    continue;
                }
            };
            visit(&entry.path(), allowed, paths)?;
        }
        paths.push((folder.into(), directory.ino(), true));
        Ok(())
    }
    let mut paths = Vec::new();
    if present(app) {
        visit(app, &["Contents"], &mut paths)?;
    }
    Ok(paths)
}

fn clean(folder: &Path, plan: &Plan, lock: &fs::File, old: bool, expected: (bool, bool)) -> Result<()> {
    let there = folder.join(NAME);
    let done = folder.join(RETIRED);
    let other = done.join(NAME);
    let intact = if old { plan.check(&other, &there) } else { plan.check(&there, &other) };
    if !intact || markers(&done, lock)? != expected {
        return Err(Issue::Backup);
    }
    for (path, inode, directory) in inventory(&other)? {
        let info = fs::symlink_metadata(&path)?;
        if info.ino() != inode || info.is_dir() != directory || info.is_symlink() {
            return Err(Issue::Backup);
        }
        if directory {
            fs::remove_dir(path)?;
        } else {
            fs::remove_file(path)?;
        }
    }
    if markers(&done, lock)? != expected {
        return Err(Issue::Backup);
    }
    for (remove, name) in [(expected.0, "started"), (expected.1, "reverting"), (true, "plan.json")] {
        if remove {
            fs::remove_file(done.join(name))?;
        }
    }
    fs::remove_dir(done)?;
    checkpoint("cleaned");
    Ok(())
}

fn retry_cleanup(folder: &Path) -> Result<()> {
    let done = folder.join(RETIRED);
    let (plan, lock) = resume(&done)?;
    let expected = markers(&done, &lock)?;
    let old = !expected.0 && plan.previous.is_some();
    clean(folder, &plan, &lock, old, expected)
}

// Vacate the installation slot atomically. An interruption leaves a locked
// plan in a known place, which a later start can verify again.
fn retire(folder: &Path, plan: &Plan, lock: &fs::File, old: bool) -> Result<()> {
    let stage = folder.join(STAGE);
    let expected = markers(&stage, lock)?;
    inventory(&stage.join(NAME))?;
    exchange(&stage, &folder.join(RETIRED), false)?;
    sync(folder)?;
    checkpoint("retired");
    clean(folder, plan, lock, old, expected)
}

impl Plan {
    fn check(&self, candidate: &Path, backup: &Path) -> bool {
        same(candidate, &self.next)
            && match &self.previous {
                Some(old) => same(backup, old) && compatible(candidate, &self.next, backup, old).is_ok(),
                None => !present(backup),
            }
    }
}

#[derive(Debug, PartialEq)]
enum Launch {
    Here,
    Installed,
    Done,
}

fn install(app: &Path, folder: &Path, socket: &Path) -> Result<Launch> {
    let there = folder.join(NAME);
    let stage = folder.join(STAGE);
    let fresh = stage.join(NAME);
    if present(&folder.join(LEGACY)) {
        return Err(Issue::Backup);
    }
    let resuming = present(&stage);
    progress::show(if resuming { Step::Check } else { Step::Prepare });
    let (plan, lock) = if resuming {
        resume(&stage).map_err(|error| {
            #[cfg(test)]
            eprintln!("Cannot lock or read installation plan: {error:?}");
            let _ = error;
            Issue::Backup
        })?
    } else {
        let source = inspect(app)?;
        let previous = if present(&there) {
            let before = inspect(&there)?;
            compatible(app, &source, &there, &before)?;
            Some(before)
        } else {
            None
        };
        // Whether this download is of any use comes first: nobody should wait for work to end only to hear that it is not.
        let reply = request(socket, "status");
        check_running(&reply, &source)?;
        idle(reply)?;
        fs::create_dir_all(folder)?;
        if !fs::symlink_metadata(folder)?.is_dir() {
            return Err(Issue::Permission);
        }
        publish(app, folder, previous, &source)?
    };
    checkpoint("prepared");
    let (ready, reverting) = markers(&stage, &lock).inspect_err(|_| {
        #[cfg(test)]
        eprintln!("Inconsistent installation markers");
    })?;
    if plan.check(&fresh, &there) {
        if ready {
            return Err(Issue::Backup);
        }
        if reverting || (app == there && plan.previous.is_some()) {
            let _ = retire(folder, &plan, &lock, true);
            return Ok(if app == there { Launch::Here } else { Launch::Installed });
        }
        if resuming {
            let reply = request(socket, "status");
            if let Err(issue) = check_running(&reply, &plan.next) {
                // Otherwise this copy would stand in the way of the newer download.
                let _ = retire(folder, &plan, &lock, true);
                return Err(issue);
            }
            idle(reply)?;
        }
        let stopped = release(socket, plan.previous.is_some())?;
        checkpoint("released");
        if !plan.check(&fresh, &there) {
            return Err(Issue::Backup);
        }
        if let Err(error) = exchange(&fresh, &there, plan.previous.is_some()) {
            if stopped && plan.check(&fresh, &there) {
                let _ = retire(folder, &plan, &lock, true);
                drop(lock);
                open(&there, false);
            }
            return Err(error);
        }
        sync(folder)?;
        checkpoint("exchanged");
    } else if plan.check(&there, &fresh) {
        if ready || plan.previous.is_none() {
            let _ = retire(folder, &plan, &lock, false);
            return Ok(if app == there { Launch::Here } else { Launch::Installed });
        }
        if !reverting && !Issue::Restore.ask() {
            return Ok(Launch::Done);
        }
        return restore(&plan, folder, socket, &lock);
    } else {
        #[cfg(test)]
        eprintln!("Unexpected copies: installed {:?}, staged {:?}, previous {:?}, next {:?}", inspect(&there), inspect(&fresh), plan.previous, plan.next);
        return Err(Issue::Backup);
    }
    if !plan.check(&there, &fresh) {
        return Err(Issue::Backup);
    }
    if plan.previous.is_none() {
        let _ = retire(folder, &plan, &lock, false);
        return Ok(Launch::Installed);
    }
    let started = stage.join("started");
    progress::show(Step::Open);
    let confirmed = open(&there, true) && until(PATIENCE, || started.is_file());
    if !confirmed && !until(Duration::from_secs(8), || !others() || started.is_file()) {
        return Err(Issue::Backup);
    }
    if !markers(&stage, &lock)?.0 {
        return restore(&plan, folder, socket, &lock);
    }
    // The new copy is there. Cleaning up behind it needs no window.
    progress::end();
    if !plan.check(&there, &fresh) {
        return Err(Issue::Backup);
    }
    let _ = retire(folder, &plan, &lock, false);
    Ok(Launch::Done)
}

fn restore(plan: &Plan, folder: &Path, socket: &Path, lock: &fs::File) -> Result<Launch> {
    progress::show(Step::Restore);
    let there = folder.join(NAME);
    let stage = folder.join(STAGE);
    let fresh = stage.join(NAME);
    let (ready, reverting) = markers(&stage, lock)?;
    if ready || !plan.check(&there, &fresh) {
        return Err(Issue::Backup);
    }
    if !reverting {
        mark(&stage, "reverting")?;
    }
    checkpoint("reverting");
    checkpoint("again");
    release(socket, true)?;
    if others() || !plan.check(&there, &fresh) || markers(&stage, lock)? != (false, true) {
        return Err(Issue::Backup);
    }
    exchange(&fresh, &there, true)?;
    let _ = sync(folder);
    checkpoint("reverted");
    if !plan.check(&fresh, &there) {
        return Err(Issue::Backup);
    }
    let _ = retire(folder, plan, lock, true);
    Ok(Launch::Installed)
}

/// A service that updated itself can be ahead of a download.
fn check_running(reply: &Result<Option<Value>>, source: &Copy) -> Result<()> {
    if let Ok(Some(active)) = reply
        && let Some(running) = active["version"].as_str()
        && let running = version(running)?
        && running > source.version
    {
        return Err(Issue::Newer(running));
    }
    Ok(())
}

fn progress(reply: Option<&Value>, de: bool) -> Option<String> {
    let say = |german: &'static str, english: &'static str| if de { german } else { english };
    let Some(answer) = reply.filter(|a| a["pid"].is_u64() && a["host"].is_null()) else {
        return Some(say("Der Status ist gerade nicht verfügbar. consens prüft von selbst weiter.", "Status is temporarily unavailable. consens will keep checking.").into());
    };
    let Some(number) = answer["version"].as_str().filter(|v| v.len() < 24 && version(v).is_ok()) else { return progress(None, de) };
    let update = &answer["update"];
    let holding = &update["holding"];
    let reason = if answer["online"] == false {
        say("consens ist gerade offline. Prüfe deine Internetverbindung.", "consens is offline. Check your internet connection.")
    } else if holding["answers"].as_u64().unwrap_or_default() > 0 {
        say("Das Update wartet, bis alle Antworten fertig sind.", "The update is waiting for replies to finish.")
    } else if holding["projects"].as_array().is_some_and(|p| !p.is_empty()) {
        say("Das Update wartet auf ein Projekt. Wenn du fertig bist, wähle „Projekt stoppen“ in der Vorschau.", "The update is waiting for a project. When you’re ready, choose “Stop the project” in the preview.")
    } else if holding["viewing"] == true {
        say("Schließe den Browser oder Simulator neben dem Chat, wenn du fertig bist.", "Close the browser or simulator beside the chat when you’re ready.")
    } else if holding["other"] == true || answer["busy"] == true {
        say("consens arbeitet noch im Hintergrund.", "consens is still working in the background.")
    } else if answer["busy"] == false && answer["online"] == true && answer["stopping"] != true && update["pending"] != true {
        return None;
    } else if update["result"] == "failed" {
        say("consens konnte das Update nicht laden. Prüfe die Internetverbindung.", "consens couldn’t download the update. Check your internet connection.")
    } else if update["available"].is_string() || update["pending"] == true {
        say("Das Update wird automatisch installiert, sobald consens bereit ist.", "The update installs automatically when consens is ready.")
    } else {
        say("Für diesen Mac gibt es noch kein passendes Update. Du kannst später weitermachen.", "There’s no suitable update for this Mac yet. You can continue later.")
    };
    Some(format!("Version {number}\n{reason}"))
}

/// Where the connecting stands. None once it is settled.
fn connecting(reply: Option<&Value>, de: bool) -> Option<String> {
    let text = match (reply?["connecting"].as_str()?, de) {
        ("browser" | "checking", true) => "Die Seite zum Verbinden ist noch in deinem Browser offen.",
        ("browser" | "checking", false) => "The page for connecting is still open in your browser.",
        (_, true) => "Das Fenster zum Verbinden ist noch offen.",
        (_, false) => "The window for connecting is still open.",
    };
    Some(text.into())
}

/// What the window says next: nothing new, another text, or that the wait is over.
fn heard(reply: Result<Option<Value>>, pairing: bool, de: bool) -> Option<Option<String>> {
    match reply {
        // One late answer does not mean that the person is done connecting.
        Err(_) if pairing => None,
        reply if pairing => Some(connecting(reply.ok().flatten().as_ref(), de)),
        reply => Some(progress(reply.ok().flatten().as_ref(), de)),
    }
}

// Keep the modal run loop responsive even if a service takes the full socket timeout.
fn wait_for(issue: &Issue, socket: &Path) -> bool {
    use block2::RcBlock;
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSApplication, NSTextAlignment, NSTextField};
    use std::sync::mpsc;

    let Some(main) = MainThreadMarker::new() else { return false };
    let de = super::mac::language().starts_with("de");
    let Some(alert) = issue.alert(de) else { return false };
    let (wake, requests) = mpsc::sync_channel(1);
    let (send, states) = mpsc::channel();
    let socket = socket.to_owned();
    let pairing = *issue == Issue::Pairing;
    std::thread::spawn(move || {
        loop {
            if heard(request(&socket, "status"), pairing, de).is_some_and(|text| send.send(text).is_err()) {
                break;
            }
            match requests.recv_timeout(Duration::from_secs(if pairing { 1 } else { 2 })) {
                // The app brings its window to the front, or the page in the browser.
                Ok(()) if pairing => drop(request(&socket, "show")),
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
                _ => {}
            }
        }
    });
    let application = NSApplication::sharedApplication(main);
    let initial = if de { "Status wird geprüft …" } else { "Checking status…" };
    let detail = NSTextField::labelWithString(&NSString::from_str(initial), main);
    unsafe {
        detail.setAlignment(NSTextAlignment::Center);
        let _: () = msg_send![&*detail, setLineBreakMode: 0isize];
        let _: () = msg_send![&*detail, setMaximumNumberOfLines: 0isize];
        let _: () = msg_send![&*detail, setFrameSize: NSSize::new(286.0, 84.0)];
        let _: () = msg_send![&*alert, setAccessoryView: &*detail];
        let update = RcBlock::new(move |_: *mut AnyObject| {
            if let Some(state) = states.try_iter().last() {
                if let Some(text) = state {
                    let _: () = msg_send![&*detail, setStringValue: &*NSString::from_str(&text)];
                } else {
                    let _: () = msg_send![&*application, stopModalWithCode: 1002isize];
                }
            }
        });
        let (Some(timers), Some(loops)) = (AnyClass::get(c"NSTimer"), AnyClass::get(c"NSRunLoop")) else { return false };
        let timer: Retained<AnyObject> = msg_send![timers, timerWithTimeInterval: 0.2f64, repeats: true, block: &*update];
        let events: Retained<AnyObject> = msg_send![loops, currentRunLoop];
        let _: () = msg_send![&*events, addTimer: &*timer, forMode: &*NSString::from_str("NSModalPanelRunLoopMode")];
        progress::end();
        super::mac::to_front();
        let ready = loop {
            let choice: isize = msg_send![&*alert, runModal];
            if choice != 1000 {
                break choice == 1002;
            }
            let _ = wake.try_send(());
        };
        let _: () = msg_send![&*timer, invalidate];
        take_away(&alert);
        ready
    }
}

fn bundle() -> Option<PathBuf> {
    let app = std::env::current_exe().ok()?.canonicalize().ok()?.ancestors().nth(3)?.to_path_buf();
    app.extension().is_some_and(|end| end == "app").then_some(app)
}

fn occupied(folder: &Path) -> bool {
    [NAME, LEGACY, STAGE].iter().any(|name| present(&folder.join(name)))
}

/// A download never becomes the running app itself.
pub fn settle() -> bool {
    let (Some(home), Some(app)) = (std::env::var_os("HOME").map(PathBuf::from), bundle()) else { return false };
    let passing = app.starts_with("/Volumes") || app.starts_with(home.join("Downloads")) || app.components().any(|part| part.as_os_str() == "AppTranslocation");
    let system = Path::new("/Applications");
    let personal = home.join("Applications");
    let socket = socket(&home);
    let folder = if !passing {
        let Some(parent) = app.parent() else { return false };
        if on_trial() || (parent != system && parent != personal) || app != parent.join(NAME) {
            return false;
        }
        parent
    } else if occupied(&personal) && !occupied(system) {
        &personal
    } else {
        system
    };
    if passing {
        progress::show(Step::Prepare);
    }
    if present(&folder.join(RETIRED)) {
        let _ = retry_cleanup(folder);
    }
    if !passing && !present(&folder.join(STAGE)) {
        return false;
    }
    let mut target = folder;
    let result = loop {
        match install(&app, target, &socket) {
            Err(Issue::Permission) if passing && target == system && !occupied(system) && !occupied(&personal) => target = &personal,
            Err(issue @ (Issue::Service | Issue::Pairing)) => {
                if !wait_for(&issue, &socket) {
                    return true;
                }
            }
            result => break result,
        }
    };
    if result == Ok(Launch::Installed) {
        progress::show(Step::Open);
    }
    // The plan lock must be gone before a relaunch. A verified app already
    // running from Applications simply continues even if cleanup has to wait.
    match result {
        Ok(Launch::Here) => {
            progress::end();
            return false;
        }
        Ok(Launch::Installed) if !open(&target.join(NAME), false) => Issue::Start.show(target),
        Ok(Launch::Installed) => wait_for_app(&socket),
        Err(issue) => issue.show(target),
        _ => {}
    }
    progress::end();
    true
}

/// The window stays until the app takes over: it is connected, or has begun to connect.
fn wait_for_app(socket: &Path) {
    let status = || request(socket, "status").ok().flatten().filter(|answer| answer["host"] == "desktop");
    if until(Duration::from_secs(30), || status().is_some()) {
        until(Duration::from_secs(3), || status().is_none_or(|answer| answer["online"] == true || answer["busy"] == true));
    }
}

pub fn on_trial() -> bool {
    std::env::args_os().nth(1).is_some_and(|argument| argument == TRIAL)
}

pub fn proven() {
    if on_trial()
        && let Some(app) = bundle()
        && app.file_name().is_some_and(|name| name == NAME)
    {
        let _ = mark(&app.with_file_name(STAGE), "started");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::{DirBuilderExt, PermissionsExt, symlink};
    use std::os::unix::net::UnixListener;

    struct Place(PathBuf);

    impl Place {
        fn new(name: &str) -> Self {
            let path = PathBuf::from(format!("/tmp/consens-move-{}-{name}", std::process::id()));
            fs::DirBuilder::new().mode(0o700).create(&path).unwrap();
            Self(path)
        }

        fn app(&self, name: &str, version: &str) -> PathBuf {
            let app = self.0.join(name);
            let contents = app.join("Contents");
            fs::create_dir_all(contents.join("MacOS")).unwrap();
            let plist = include_str!("../../mac/Info.plist").replace("VERSION", version);
            fs::write(contents.join("Info.plist"), plist).unwrap();
            fs::copy("/usr/bin/true", contents.join("MacOS/consens")).unwrap();
            fs::copy("/usr/bin/true", contents.join("MacOS/consens-connect")).unwrap();
            assert!(Command::new("/usr/bin/codesign").args(["--force", "-s", "-"]).arg(contents.join("MacOS/consens-connect")).status().unwrap().success());
            assert!(Command::new("/usr/bin/codesign").args(["--force", "-s", "-"]).arg(&app).status().unwrap().success());
            app
        }
    }

    impl Drop for Place {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn the_installed_copy_can_start_without_removing_a_finished_plan() {
        for marker in ["started", "reverting"] {
            let place = Place::new(marker);
            let target = place.app(NAME, "1.0.0");
            let source = place.app("from.app", "2.0.0");
            let stage = place.0.join(STAGE);
            let (_, lock) = publish(&source, &place.0, Some(inspect(&target).unwrap()), &inspect(&source).unwrap()).unwrap();
            if marker == "started" {
                exchange(&stage.join(NAME), &target, true).unwrap();
            }
            mark(&stage, marker).unwrap();
            drop(lock);
            fs::remove_dir_all(&source).unwrap();
            fs::set_permissions(&place.0, fs::Permissions::from_mode(0o500)).unwrap();
            let result = install(&target, &place.0, &place.0.join("connect.sock"));
            fs::set_permissions(&place.0, fs::Permissions::from_mode(0o700)).unwrap();
            assert_eq!(result, Ok(Launch::Here), "{marker}");
            assert!(stage.exists());
            assert_eq!(install(&target, &place.0, &place.0.join("connect.sock")), Ok(Launch::Here));
            assert!(!stage.exists());
        }
    }

    #[test]
    fn the_service_window_allows_another_check_and_names_no_unknown_state() {
        assert_eq!(Issue::Service.message(true).2, "Erneut prüfen");
        assert_eq!(Issue::Service.message(false).2, "Check again");
        assert_eq!(Issue::Unknown.message(true).0, "Status von consens nicht verfügbar");
        assert_eq!(Issue::Unknown.message(false).0, "consens status unavailable");
    }

    #[test]
    fn the_person_sees_what_an_installation_does() {
        use Step::{Check, Install, Open, Prepare, Restore, Update};
        let place = Place::new("steps");
        let source = place.app("from.app", "1.0.0");
        let socket = place.0.join("connect.sock");
        progress::told();
        assert_eq!(install(&source, &place.0, &socket), Ok(Launch::Installed));
        assert_eq!(progress::told(), [Some(Prepare), Some(Install), Some(Check)]);
        // Nothing stands beside a question or an error: whoever shows one ends this first.
        assert_eq!(install(&source, &place.0, &socket), Err(Issue::Older));
        assert_eq!(progress::told(), [Some(Prepare)]);
        fs::remove_dir_all(&source).unwrap();
        place.app("from.app", "2.0.0");
        let worker = |phase: &str| {
            let run = Command::new(std::env::current_exe().unwrap())
                .args(["--exact", "system::mac_move::tests::interruption_worker", "--nocapture"])
                .env("CONSENS_TEST_FOLDER", &place.0)
                .env("CONSENS_TEST_INTERRUPT", phase)
                .output()
                .unwrap();
            String::from_utf8(run.stdout).unwrap()
        };
        // The new copy has reported itself: what is left to clean up needs no window.
        let steps = worker("recover");
        assert!(steps.contains(&format!("{:?}", [Some(Prepare), Some(Update), Some(Check), Some(Open), None])), "{steps}");
        fs::remove_dir_all(&source).unwrap();
        place.app("from.app", "3.0.0");
        worker("launched");
        let steps = worker("recover");
        assert!(steps.contains(&format!("{:?}", [Some(Check), Some(Restore)])), "{steps}");
    }

    #[test]
    fn interruption_worker() {
        let Some(dir) = std::env::var_os("CONSENS_TEST_FOLDER").map(PathBuf::from) else { return };
        let result = install(&dir.join("from.app"), &dir, &dir.join("connect.sock"));
        assert!(result.is_ok() || result == Err(Issue::Older), "{result:?}");
        println!("{:?}", progress::told());
    }

    #[test]
    fn a_hard_interruption_always_leaves_a_verified_app_after_restart() {
        use std::os::unix::process::ExitStatusExt;
        for step in ["begin", "copied", "prepared", "released", "exchanged", "launched", "confirmed", "reverting", "reverted", "retired", "cleaned"] {
            let place = Place::new(&format!("kill-{step}"));
            let target = place.app(NAME, "1.0.0");
            place.app("from.app", "2.0.0");
            let run = |phase: &str| {
                Command::new(std::env::current_exe().unwrap())
                    .args(["--exact", "system::mac_move::tests::interruption_worker", "--nocapture"])
                    .env("CONSENS_TEST_FOLDER", &place.0)
                    .env("CONSENS_TEST_INTERRUPT", phase)
                    .status()
                    .unwrap()
            };
            assert_eq!(run(step).signal(), Some(libc::SIGKILL), "{step}");
            if step == "exchanged" {
                assert_eq!(run("again").signal(), Some(libc::SIGKILL));
            }
            assert!(run("recover").success(), "{step}");
            assert!(!present(&place.0.join(STAGE)), "{step}");
            let version = inspect(&target).unwrap().version;
            assert_eq!(version, if matches!(step, "exchanged" | "launched" | "reverting" | "reverted") { [1, 0, 0] } else { [2, 0, 0] }, "{step}");
        }
    }

    #[test]
    fn a_wait_has_one_action_and_an_old_service_has_an_update_path() {
        assert_eq!(Issue::Busy.message(true).0, "consens arbeitet noch");
        assert_eq!(Issue::Busy.message(true).2, "Fenster schließen");
        assert_eq!(Issue::Service.message(true).2, "Erneut prüfen");
        assert_eq!(Issue::Backup.message(true).2, "Hilfe öffnen");
    }

    #[test]
    fn numeric_versions_and_publishers_must_agree() {
        let path = Path::new("unused");
        let copy = |text| Copy { version: version(text).unwrap(), test: false, inode: 1, hash: String::new() };
        let old = copy("1.2.9");
        let newer = copy("1.2.10");
        assert!(version("1.2").is_err());
        assert!(version("1.x.3").is_err());
        assert_eq!(compatible(path, &newer, path, &old), Ok(()));
        assert_eq!(compatible(path, &old, path, &newer), Err(Issue::Older));
        assert_eq!(compatible(path, &old, path, &old), Err(Issue::Older));
        assert_eq!(compatible(path, &Copy { test: true, ..newer }, path, &old), Err(Issue::Different));
    }

    fn marked(app: &Path) -> bool {
        let paths = [app.to_path_buf(), app.join("Contents/Info.plist"), app.join("Contents/MacOS/consens")];
        paths.iter().any(|path| Command::new("/usr/bin/xattr").args(["-p", QUARANTINE]).arg(path).output().unwrap().status.success())
    }

    fn mark_download(app: &Path) {
        assert!(Command::new("/usr/bin/xattr").args(["-w", "-r", QUARANTINE, "0081;0;x;"]).arg(app).status().unwrap().success());
    }

    #[test]
    fn only_a_verified_copy_of_the_admitted_app_loses_the_download_mark() {
        let place = Place::new("prepared");
        let first = place.app(NAME, "1.0.0");
        let source = place.app("from.app", "2.0.0");
        let fresh = place.0.join("prepared.app");
        let old = inspect(&first).unwrap();
        mark_download(&source);
        let other = Copy { hash: "0".repeat(40), ..inspect(&source).unwrap() };
        assert_eq!(prepare(&source, &fresh, &other), Err(Issue::Different));
        assert!(marked(&fresh));
        fs::remove_dir_all(&fresh).unwrap();
        let next = prepare(&source, &fresh, &inspect(&source).unwrap()).unwrap();
        assert!(!marked(&fresh) && marked(&source) && same(&fresh, &next));
        assert!(exchange(&fresh, &first, false).is_err());
        assert!(same(&first, &old));
        exchange(&fresh, &first, true).unwrap();
        assert!(same(&first, &next) && same(&fresh, &old));
        exchange(&fresh, &first, true).unwrap();
        assert!(same(&first, &old) && same(&fresh, &next));
        fs::write(fresh.join("Contents/Info.plist"), "broken").unwrap();
        assert!(!same(&fresh, &next));
    }

    #[test]
    fn an_unwritable_destination_leaves_the_service_and_the_installed_app_alone() {
        let place = Place::new("denied");
        let target = place.app(NAME, "1.0.0");
        let before = inspect(&target).unwrap();
        let source = place.app("from.app", "2.0.0");
        let socket = place.0.join("connect.sock");
        let listener = UnixListener::bind(&socket).unwrap();
        let other = std::thread::spawn(move || {
            let (mut client, _) = listener.accept().unwrap();
            let mut line = String::new();
            BufReader::new(&client).read_line(&mut line).unwrap();
            assert_eq!(line, "status\n");
            writeln!(client, "{}", json!({"busy":false})).unwrap();
        });
        fs::set_permissions(&place.0, fs::Permissions::from_mode(0o500)).unwrap();
        let result = install(&source, &place.0, &socket);
        fs::set_permissions(&place.0, fs::Permissions::from_mode(0o700)).unwrap();
        assert_eq!(result, Err(Issue::Permission));
        assert!(same(&target, &before));
        other.join().unwrap();
    }

    #[test]
    fn a_backup_is_never_taken_on_its_name_alone() {
        let place = Place::new("backup");
        let outside = place.0.join("other");
        fs::create_dir(&outside).unwrap();
        fs::write(outside.join("keep"), "unchanged").unwrap();
        for name in [LEGACY, STAGE] {
            let link = place.0.join(name);
            symlink(&outside, &link).unwrap();
            assert_eq!(install(&outside, &place.0, &outside), Err(Issue::Backup));
            assert!(link.is_symlink());
            assert!(outside.join("keep").exists());
            fs::remove_file(link).unwrap();
        }
    }

    #[test]
    fn a_running_or_unknown_answer_defers_the_move() {
        let place = Place::new("busy");
        let socket = place.0.join("connect.sock");
        let listener = UnixListener::bind(&socket).unwrap();
        let other = std::thread::spawn(move || {
            for response in [
                json!({"busy":true}),
                json!({"busy":true,"connecting":"confirm"}),
                json!({}),
                json!({"version":"1.17.19","pid":77}),
                json!({"host":"desktop","pid":88,"parent":3,"busy":false}),
                json!({"error":"busy","connecting":"confirm"}),
            ] {
                let (mut client, _) = listener.accept().unwrap();
                let mut line = String::new();
                BufReader::new(&client).read_line(&mut line).unwrap();
                if response["error"] == "busy" {
                    assert_eq!(line, "replace {\"pid\":88}\n");
                } else {
                    assert_eq!(line, "status\n");
                }
                writeln!(client, "{response}").unwrap();
            }
        });
        assert_eq!(status(&socket), Err(Issue::Busy));
        assert_eq!(status(&socket), Err(Issue::Pairing));
        assert_eq!(status(&socket), Err(Issue::Unknown));
        assert_eq!(status(&socket), Err(Issue::Service));
        assert_eq!(release(&socket, true), Err(Issue::Pairing));
        other.join().unwrap();
    }

    #[test]
    fn only_a_confirmed_idle_successor_can_complete_the_update() {
        let old = json!({"pid":42,"version":"1.17.19","online":true,"update":{"holding":{"projects":["sample"]}}});
        assert!(progress(Some(&old), false).unwrap().contains("Stop the project"));
        assert!(progress(Some(&old), true).unwrap().contains("Projekt stoppen"));
        assert!(progress(None, true).is_some());
        let mut next = json!({"pid":43,"version":"1.18.0","online":false,"busy":false});
        assert!(progress(Some(&next), true).unwrap().contains("offline"));
        next["online"] = json!(true);
        assert!(progress(Some(&next), false).is_none());
        next["busy"] = json!(true);
        assert!(progress(Some(&next), false).is_some());
    }

    #[test]
    fn what_is_open_is_named_until_it_is_settled() {
        let open = |step: &str| json!({"pid":42,"host":"desktop","busy":true,"connecting":step});
        assert!(connecting(Some(&open("browser")), true).unwrap().contains("Browser"));
        assert!(connecting(Some(&open("confirm")), true).unwrap().contains("Fenster"));
        assert!(connecting(Some(&open("failed")), false).unwrap().contains("window"));
        // Whatever comes then, the installation itself finds out.
        for next in [Some(json!({"host":"desktop","busy":false})), Some(json!({"host":"desktop","busy":true})), None] {
            assert_eq!(heard(Ok(next), true, true), Some(None));
        }
        assert_eq!(heard(Err(Issue::Unknown), true, true), None, "a late answer changes nothing");
        assert!(heard(Err(Issue::Unknown), false, true).flatten().unwrap().contains("nicht verfügbar"));
    }

    #[test]
    fn another_installer_and_unknown_files_preserve_both_copies() {
        let place = Place::new("conflict");
        let target = place.app(NAME, "1.0.0");
        let source = place.app("from.app", "2.0.0");
        let stage = place.0.join(STAGE);
        let fresh = stage.join(NAME);
        let socket = place.0.join("connect.sock");
        let (plan, lock) = publish(&source, &place.0, Some(inspect(&target).unwrap()), &inspect(&source).unwrap()).unwrap();
        assert_eq!(install(&source, &place.0, &socket), Err(Issue::Backup));
        assert!(plan.check(&fresh, &target));
        drop(lock);
        exchange(&fresh, &target, true).unwrap();
        assert_eq!(install(&source, &place.0, &socket), Ok(Launch::Done));
        assert!(plan.check(&target, &fresh));
        fs::write(stage.join("unknown"), "keep").unwrap();
        assert_eq!(install(&source, &place.0, &socket), Err(Issue::Backup));
        assert!(plan.check(&target, &fresh));
        assert_eq!(fs::read_to_string(stage.join("unknown")).unwrap(), "keep");
        fs::remove_file(stage.join("unknown")).unwrap();
        fs::write(fresh.join("Contents/Info.plist"), "incomplete").unwrap();
        assert_eq!(install(&source, &place.0, &socket), Err(Issue::Backup));
        assert!(same(&target, &plan.next) && fresh.exists());
    }

    #[test]
    fn a_late_unknown_file_survives_cleanup_even_inside_the_backup() {
        let place = Place::new("late");
        let target = place.app(NAME, "1.0.0");
        let source = place.app("from.app", "2.0.0");
        let stage = place.0.join(STAGE);
        let done = place.0.join(RETIRED);
        let (_, lock) = publish(&source, &place.0, Some(inspect(&target).unwrap()), &inspect(&source).unwrap()).unwrap();
        exchange(&stage.join(NAME), &target, true).unwrap();
        mark(&stage, "started").unwrap();
        exchange(&stage, &done, false).unwrap();
        drop(lock);
        for file in [done.join("extra"), done.join(NAME).join("Contents/MacOS/extra")] {
            fs::write(&file, "keep").unwrap();
            assert!(retry_cleanup(&place.0).is_err());
            assert_eq!(fs::read_to_string(&file).unwrap(), "keep");
            assert!(done.join(NAME).exists());
            fs::remove_file(file).unwrap();
        }
        retry_cleanup(&place.0).unwrap();
        assert!(!done.exists());
    }

    #[test]
    fn rollback_reports_an_unwritable_parent_and_keeps_both_copies() {
        let place = Place::new("rollback");
        let target = place.app(NAME, "1.0.0");
        let source = place.app("from.app", "2.0.0");
        let stage = place.0.join(STAGE);
        let (plan, lock) = publish(&source, &place.0, Some(inspect(&target).unwrap()), &inspect(&source).unwrap()).unwrap();
        exchange(&stage.join(NAME), &target, true).unwrap();
        fs::set_permissions(&place.0, fs::Permissions::from_mode(0o500)).unwrap();
        let reply = restore(&plan, &place.0, &place.0.join("connect.sock"), &lock);
        fs::set_permissions(&place.0, fs::Permissions::from_mode(0o700)).unwrap();
        assert_eq!(reply, Err(Issue::Permission));
        assert!(plan.check(&target, &stage.join(NAME)));
        assert_eq!(restore(&plan, &place.0, &place.0.join("connect.sock"), &lock), Ok(Launch::Installed));
    }

    fn answering(place: &Place, reply: &'static str) -> PathBuf {
        let socket = place.0.join("connect.sock");
        let listener = UnixListener::bind(&socket).unwrap();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let mut stream = stream.unwrap();
                let mut line = String::new();
                BufReader::new(stream.try_clone().unwrap()).read_line(&mut line).unwrap();
                let _ = writeln!(stream, "{reply}");
            }
        });
        socket
    }

    #[test]
    fn only_the_code_that_runs_admits_its_copy() {
        let mut running = Command::new("/bin/sleep").arg("20").spawn().unwrap();
        let id = running.id();
        let result = (admitted(Path::new("/bin/sleep"), id), admitted(Path::new("/usr/bin/true"), id));
        let _ = running.kill();
        let _ = running.wait();
        assert_eq!(result, (true, false));
        assert!(!admitted(Path::new("/bin/sleep"), id));
    }

    #[test]
    fn a_newer_service_keeps_running_and_says_so_even_while_it_works() {
        for busy in ["true", "false"] {
            let place = Place::new(if busy == "true" { "newer-busy" } else { "newer-idle" });
            let source = place.app("from.app", "2.0.0");
            let folder = place.0.join("apps");
            fs::create_dir(&folder).unwrap();
            let socket = answering(&place, if busy == "true" { r#"{"busy":true,"version":"99.0.0"}"# } else { r#"{"busy":false,"version":"99.0.0"}"# });
            assert_eq!(install(&source, &folder, &socket), Err(Issue::Newer([99, 0, 0])));
            assert!(!occupied(&folder));
            // An installation interrupted before the service moved on must not hold up the newer download either.
            let (_, lock) = publish(&source, &folder, None, &inspect(&source).unwrap()).unwrap();
            drop(lock);
            assert_eq!(install(&source, &folder, &socket), Err(Issue::Newer([99, 0, 0])));
            assert!(!occupied(&folder));
        }
    }

    #[test]
    fn the_same_version_at_work_is_offered_to_open() {
        let place = Place::new("same-busy");
        let source = place.app("from.app", "2.0.0");
        let folder = place.0.join("apps");
        fs::create_dir(&folder).unwrap();
        fs::rename(place.app("installed.app", "2.0.0"), folder.join(NAME)).unwrap();
        let socket = answering(&place, r#"{"busy":true,"host":"desktop","version":"2.0.0"}"#);
        assert_eq!(install(&source, &folder, &socket), Err(Issue::Older));
    }

    #[test]
    fn installation_errors_offer_one_action_in_both_languages() {
        assert_eq!(Issue::from(std::io::Error::from_raw_os_error(libc::ENOSPC)), Issue::Space);
        assert_eq!(Issue::from(std::io::Error::from_raw_os_error(libc::EACCES)), Issue::Permission);
        for issue in [Issue::Permission, Issue::Space, Issue::Backup, Issue::Busy, Issue::Older, Issue::Newer([1, 0, 0]), Issue::Different, Issue::Start, Issue::Unknown, Issue::Service, Issue::Pairing, Issue::Restore] {
            for de in [true, false] {
                let (title, text, action) = issue.message(de);
                assert_eq!(title.ends_with('?'), !matches!(issue, Issue::Busy | Issue::Unknown | Issue::Service | Issue::Pairing | Issue::Newer(_)));
                assert!(!text.contains('?') && action.contains(' '));
            }
        }
    }
}
