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

const ID: &str = "io.consens.desktop";
const NAME: &str = "consens.app";
const STAGE: &str = ".consens-install";
const LEGACY: &str = ".consens-old.app";
const PATIENCE: Duration = Duration::from_secs(60);
const TRIAL: &str = "--consens-trial";

#[derive(Debug, PartialEq)]
enum Issue {
    Busy,
    Unknown,
    Service,
    Check,
    Pending,
    Restore,
    Older,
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
            (Self::Service, true) => ("Zu consens wechseln?", "Auf deinem Mac läuft eine frühere Version von Connect. Sie braucht zuerst ein Update. Deine Antworten und Projekte laufen weiter.", "Update öffnen"),
            (Self::Service, false) => ("Switch to consens?", "The older version of Connect on this Mac needs an update first. Your replies and projects will keep running.", "Open update"),
            (Self::Check, true) => ("Ist Connect bereit?", "Warte auf alle Antworten. Wähle in jeder Vorschau „Projekt stoppen“. Bleib für das automatische Update online.", "Update prüfen"),
            (Self::Check, false) => ("Is Connect ready?", "Let all replies finish. Choose “Stop project” in each open preview. Stay online so Connect can update automatically.", "Check update"),
            (Self::Pending, true) => ("Hilfe zum Update öffnen?", "Das Update für Connect ist noch nicht fertig. Deine Verbindung bleibt erhalten. Der Support von consens hilft dir beim Wechsel.", "Hilfe öffnen"),
            (Self::Pending, false) => ("Get help with the update?", "Connect hasn’t finished updating. You’ll stay connected. The consens support team can help you switch.", "Open help"),
            (Self::Restore, true) => ("Vorherige Version wiederherstellen?", "Die Aktualisierung von consens wurde unterbrochen. Deine bisherige Version kann wieder geöffnet werden.", "Version wiederherstellen"),
            (Self::Restore, false) => ("Restore the previous version?", "The consens update was interrupted. You can reopen your previous version.", "Restore version"),
            (Self::Unknown, true) => ("Download schließen?", "consens läuft noch. Beende die App nach der letzten Antwort und öffne den Download erneut.", "Download schließen"),
            (Self::Unknown, false) => ("Close the download?", "consens is still running. Quit the app after the last reply and open the download again.", "Close download"),
            (Self::Older, true) => ("Installierte App öffnen?", "Auf deinem Mac ist bereits diese oder eine neuere Version von consens installiert.", "consens öffnen"),
            (Self::Older, false) => ("Open the installed app?", "This version of consens or a newer one is already on your Mac.", "Open consens"),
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
            return std::env::var("CONSENS_TEST_INTERRUPT").as_deref() == Ok("recover");
        }
        let de = super::mac::language().starts_with("de");
        let (question, text, action) = self.message(de);
        let Some(class) = AnyClass::get(c"NSAlert") else { return false };
        super::mac::to_front();
        let close = matches!(self, Self::Busy | Self::Unknown);
        // No default key equivalent. A Return intended for another window must not accept.
        let choice: isize = unsafe {
            let alert: Retained<AnyObject> = msg_send![class, new];
            // Launch Services may still be indexing a newly mounted download.
            if let Some(app) = bundle()
                && let Ok(bytes) = fs::read(app.join("Contents/Resources/consens.icns"))
                && let Some(image) = NSImage::initWithData(NSImage::alloc(), &NSData::with_bytes(&bytes))
            {
                let _: () = msg_send![&*image, setSize: NSSize::new(64.0, 64.0)];
                let _: () = msg_send![&*alert, setIcon: &*image];
            }
            let _: () = msg_send![&*alert, setMessageText: &*NSString::from_str(question)];
            let _: () = msg_send![&*alert, setInformativeText: &*NSString::from_str(text)];
            let cancel = if de { "Abbrechen" } else { "Cancel" };
            for label in [action, cancel].into_iter().take(if close { 1 } else { 2 }) {
                let button: Retained<AnyObject> = msg_send![&*alert, addButtonWithTitle: &*NSString::from_str(label)];
                let _: () = msg_send![&*button, setKeyEquivalent: &*NSString::from_str("")];
            }
            msg_send![&*alert, runModal]
        };
        choice == 1000 && !close
    }

    fn show(&self, folder: &Path) {
        if !self.ask() {
            return;
        }
        let mut open = Command::new("/usr/bin/open");
        match self {
            Self::Space => open.arg("x-apple.systempreferences:com.apple.settings.Storage"),
            Self::Backup | Self::Pending => open.arg("https://consens.io/support"),
            Self::Different => open.arg("-R").arg(folder.join(NAME)),
            Self::Older => open.arg(folder.join(NAME)),
            _ => open.arg(folder),
        };
        let _ = open.status();
    }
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
    NSRunningApplication::runningApplicationsWithBundleIdentifier(&NSString::from_str(ID)).iter().any(|other| other.processIdentifier() != own)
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

fn status(socket: &Path) -> Result<Option<Value>> {
    let Some(answer) = request(socket, "status")? else {
        return if others() { Err(Issue::Unknown) } else { Ok(None) };
    };
    match answer["busy"].as_bool() {
        Some(true) => Err(Issue::Busy),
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
        return Err(Issue::Busy);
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
    let next = inspect(fresh)?;
    if next.hash != expected.hash || next.test != expected.test || next.version != expected.version {
        return Err(Issue::Different);
    }
    Ok(next)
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
    file.try_lock().map_err(|_| Issue::Backup)?;
    if !file.metadata()?.is_file() || file.metadata()?.len() > 4096 {
        return Err(Issue::Backup);
    }
    let plan = serde_json::from_reader(&file).map_err(|_| Issue::Backup)?;
    Ok((plan, file))
}

fn markers(stage: &Path, file: &fs::File) -> Result<(bool, bool)> {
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

fn retire(folder: &Path) -> Result<()> {
    let temp = private(folder)?;
    let done = temp.join("done");
    exchange(&folder.join(STAGE), &done, false)?;
    sync(folder)?;
    checkpoint("retired");
    fs::remove_dir_all(temp)?;
    checkpoint("cleaned");
    Ok(())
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

fn start_installed(there: &Path) -> Result<()> {
    if open(there, false) { Ok(()) } else { Err(Issue::Start) }
}

fn install(app: &Path, folder: &Path, socket: &Path) -> Result<()> {
    let there = folder.join(NAME);
    let stage = folder.join(STAGE);
    let fresh = stage.join(NAME);
    if present(&folder.join(LEGACY)) {
        return Err(Issue::Backup);
    }
    let resuming = present(&stage);
    let (plan, lock) = if resuming {
        resume(&stage).map_err(|_| Issue::Backup)?
    } else {
        let active = status(socket)?;
        let source = inspect(app)?;
        let previous = if present(&there) {
            let before = inspect(&there)?;
            compatible(app, &source, &there, &before)?;
            Some(before)
        } else {
            None
        };
        check_running(active, &source)?;
        fs::create_dir_all(folder)?;
        if !fs::symlink_metadata(folder)?.is_dir() {
            return Err(Issue::Permission);
        }
        publish(app, folder, previous, &source)?
    };
    checkpoint("prepared");
    let (ready, reverting) = markers(&stage, &lock)?;
    if plan.check(&fresh, &there) {
        if ready {
            return Err(Issue::Backup);
        }
        if reverting {
            retire(folder)?;
            return start_installed(&there);
        }
        if resuming {
            check_running(status(socket)?, &plan.next)?;
        }
        let stopped = release(socket, plan.previous.is_some())?;
        checkpoint("released");
        if !plan.check(&fresh, &there) {
            return Err(Issue::Backup);
        }
        if let Err(error) = exchange(&fresh, &there, plan.previous.is_some()) {
            if stopped && plan.check(&fresh, &there) {
                retire(folder)?;
                start_installed(&there)?;
            }
            return Err(error);
        }
        sync(folder)?;
        checkpoint("exchanged");
    } else if plan.check(&there, &fresh) {
        if ready {
            retire(folder)?;
            return start_installed(&there);
        }
        if plan.previous.is_some() {
            if !reverting && !Issue::Restore.ask() {
                return Ok(());
            }
            return restore(&plan, folder, socket, &lock);
        }
    } else {
        return Err(Issue::Backup);
    }
    if !plan.check(&there, &fresh) {
        return Err(Issue::Backup);
    }
    if plan.previous.is_none() {
        retire(folder)?;
        return start_installed(&there);
    }
    let started = stage.join("started");
    let confirmed = open(&there, true) && until(PATIENCE, || started.is_file());
    if !confirmed && !until(Duration::from_secs(8), || !others() || started.is_file()) {
        return Err(Issue::Backup);
    }
    if !markers(&stage, &lock)?.0 {
        return restore(&plan, folder, socket, &lock);
    }
    if !plan.check(&there, &fresh) {
        return Err(Issue::Backup);
    }
    retire(folder)
}

fn restore(plan: &Plan, folder: &Path, socket: &Path, lock: &fs::File) -> Result<()> {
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
    release(socket, true)?;
    if others() || !plan.check(&there, &fresh) || markers(&stage, lock)? != (false, true) {
        return Err(Issue::Backup);
    }
    exchange(&fresh, &there, true).map_err(|_| Issue::Backup)?;
    sync(folder)?;
    checkpoint("reverted");
    if !plan.check(&fresh, &there) {
        return Err(Issue::Backup);
    }
    retire(folder)?;
    start_installed(&there)
}

fn check_running(active: Option<Value>, source: &Copy) -> Result<()> {
    if let Some(active) = active
        && let Some(running) = active["version"].as_str()
        && version(running)? > source.version
    {
        return Err(Issue::Unknown);
    }
    Ok(())
}

// The socket can vanish briefly during the service's own update. Only a
// positive idle reply from its successor allows us to continue here.
fn updated(socket: &Path) -> Result<()> {
    match status(socket) {
        Ok(Some(reply)) if reply["host"].is_null() && reply["pid"].is_u64() && reply["version"].is_string() => Ok(()),
        Err(Issue::Busy) => Err(Issue::Busy),
        _ => Err(Issue::Pending),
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
        if on_trial() || (parent != system && parent != personal) || app != parent.join(NAME) || !present(&parent.join(STAGE)) {
            return false;
        }
        parent
    } else if occupied(&personal) && !occupied(system) {
        &personal
    } else {
        system
    };
    let mut result = install(&app, folder, &socket);
    let mut target = folder;
    if result == Err(Issue::Permission) && folder == system && !occupied(system) && !occupied(&personal) {
        target = &personal;
        result = install(&app, target, &socket);
    }
    if result == Err(Issue::Service) {
        if !Issue::Service.ask() || !Issue::Check.ask() {
            return true;
        }
        result = updated(&socket).and_then(|()| install(&app, target, &socket));
        if result == Err(Issue::Service) {
            result = Err(Issue::Pending);
        }
    }
    if let Err(issue) = result {
        issue.show(target);
    }
    true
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
            assert!(result.is_ok(), "{marker}: {result:?}");
            assert!(stage.exists());
            assert!(install(&target, &place.0, &place.0.join("connect.sock")).is_ok());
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
    fn interruption_worker() {
        let Some(dir) = std::env::var_os("CONSENS_TEST_FOLDER").map(PathBuf::from) else { return };
        let result = install(&dir.join("from.app"), &dir, &dir.join("connect.sock"));
        assert!(result.is_ok() || result == Err(Issue::Older), "{result:?}");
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
        assert_eq!(Issue::Service.message(true).2, "Update öffnen");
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

    #[test]
    fn prepare_keeps_quarantine_and_the_exchange_is_reversible() {
        let place = Place::new("prepared");
        let first = place.app(NAME, "1.0.0");
        let source = place.app("from.app", "2.0.0");
        let fresh = place.0.join("prepared.app");
        let old = inspect(&first).unwrap();
        assert!(Command::new("/usr/bin/xattr").args(["-w", "com.apple.quarantine", "0081;0;x;"]).arg(&source).status().unwrap().success());
        let next = prepare(&source, &fresh, &inspect(&source).unwrap()).unwrap();
        assert!(Command::new("/usr/bin/xattr").args(["-p", "com.apple.quarantine"]).arg(&fresh).status().unwrap().success());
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
            for response in [json!({"busy":true}), json!({}), json!({"version":"1.17.19","pid":77}), json!({"host":"desktop","pid":88,"parent":3,"busy":false}), json!({"error":"busy"})] {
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
        assert_eq!(status(&socket), Err(Issue::Unknown));
        assert_eq!(status(&socket), Err(Issue::Service));
        assert_eq!(release(&socket, true), Err(Issue::Busy));
        other.join().unwrap();
    }

    #[test]
    fn only_a_confirmed_idle_successor_can_complete_the_update() {
        let place = Place::new("legacy");
        let socket = place.0.join("connect.sock");
        assert_eq!(updated(&socket), Err(Issue::Pending));
        let listener = UnixListener::bind(&socket).unwrap();
        let other = std::thread::spawn(move || {
            for response in [json!({"version":"1.17.19","pid":77}), json!({"busy":true}), json!({"version":"1.18.0","pid":88,"busy":false})] {
                let (mut client, _) = listener.accept().unwrap();
                let mut line = String::new();
                BufReader::new(&client).read_line(&mut line).unwrap();
                assert_eq!(line, "status\n");
                writeln!(client, "{response}").unwrap();
            }
        });
        assert_eq!(updated(&socket), Err(Issue::Pending));
        assert_eq!(updated(&socket), Err(Issue::Busy));
        assert_eq!(updated(&socket), Ok(()));
        other.join().unwrap();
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
        assert_eq!(install(&source, &place.0, &socket), Ok(()));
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
    fn installation_errors_offer_one_action_in_both_languages() {
        assert_eq!(Issue::from(std::io::Error::from_raw_os_error(libc::ENOSPC)), Issue::Space);
        assert_eq!(Issue::from(std::io::Error::from_raw_os_error(libc::EACCES)), Issue::Permission);
        for issue in [Issue::Permission, Issue::Space, Issue::Backup, Issue::Busy, Issue::Older, Issue::Different, Issue::Start, Issue::Unknown, Issue::Service, Issue::Restore, Issue::Check, Issue::Pending] {
            for de in [true, false] {
                let (title, text, action) = issue.message(de);
                assert_eq!(title.ends_with('?'), issue != Issue::Busy);
                assert!(!text.contains('?') && action.contains(' '));
            }
        }
    }
}
