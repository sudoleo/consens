//! The terminal service remains the fallback until the app owns the control socket.
use std::path::{Path, PathBuf};
use std::process::Command;

use super::mac::{autostart, set_autostart};

pub struct Adoption {
    pub file: PathBuf,
    contents: Vec<u8>,
}

impl Adoption {
    /// `registered` becomes true when this is what made the app begin with the computer.
    pub fn prepare(registered: &mut bool) -> Result<Option<Self>, ()> {
        let home = std::env::var_os("HOME").map(PathBuf::from).ok_or(())?;
        let root = std::env::var_os("CONSENS_HOME").map(PathBuf::from).unwrap_or_else(|| home.join(".consens"));
        Self::at(&home.join("Library/LaunchAgents/io.consens.connect.plist"), &root, || {
            if autostart() == Some(false) {
                set_autostart(true);
                *registered = true;
            }
            autostart()
        })
    }

    fn at(file: &Path, root: &Path, register: impl FnOnce() -> Option<bool>) -> Result<Option<Self>, ()> {
        if !file.try_exists().map_err(|_| ())? {
            return Ok(None);
        }
        let contents = std::fs::read(file).map_err(|_| ())?;
        let home = Command::new("/usr/bin/plutil").args(["-extract", "EnvironmentVariables.CONSENS_HOME", "raw", "-o", "-"]).arg(file).output().map_err(|_| ())?;
        if !home.status.success() || Path::new(String::from_utf8_lossy(&home.stdout).trim_end_matches('\n')) != root {
            return Ok(None);
        }
        if register() != Some(true) {
            return Err(());
        }
        Ok(Some(Self { file: file.into(), contents }))
    }

    /// A concurrent installer may already have registered a different service.
    fn unchanged(&self) -> bool {
        std::fs::read(&self.file).is_ok_and(|bytes| bytes == self.contents)
    }

    pub fn finish(&self) {
        if self.unchanged() {
            let _ = std::fs::remove_file(&self.file);
        }
    }

    pub fn restore(&self) -> bool {
        if !self.unchanged() {
            return true;
        }
        #[cfg(test)]
        {
            std::fs::write(self.file.with_extension("restored"), b"bootstrap").is_ok()
        }
        #[cfg(not(test))]
        {
            let domain = format!("gui/{}", unsafe { libc::getuid() });
            let label = format!("{domain}/io.consens.connect");
            // launchd may still be releasing the old registration after bootout.
            for _ in 0..30 {
                if !self.unchanged() {
                    return true;
                }
                if Command::new("/bin/launchctl").args(["bootstrap", &domain]).arg(&self.file).status().is_ok_and(|s| s.success()) {
                    return true;
                }
                if let Ok(loaded) = Command::new("/bin/launchctl").args(["print", &label]).output()
                    && loaded.status.success()
                    && String::from_utf8_lossy(&loaded.stdout).lines().any(|line| line.trim() == format!("path = {}", self.file.display()))
                    && Command::new("/bin/launchctl").args(["kickstart", &label]).status().is_ok_and(|s| s.success())
                {
                    return true;
                }
                std::thread::sleep(std::time::Duration::from_millis(300));
            }
            false
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn early_trial_exit_restores_the_terminal_service() {
        let file = std::env::temp_dir().join(format!("consens-trial-{}.plist", std::process::id()));
        let root = Path::new("/home/test");
        std::fs::write(&file, "<plist version=\"1.0\"><dict><key>EnvironmentVariables</key><dict><key>CONSENS_HOME</key><string>/home/test</string></dict></dict></plist>").unwrap();
        let mut program = crate::program::Program::new();
        for (code, trial) in [(crate::program::ALREADY, false), (1, true)] {
            program.adoption = Adoption::at(&file, root, || Some(true)).unwrap();
            program.registered = true;
            assert!(program.adoption.is_some());
            assert_eq!(crate::stay::after_exit(&mut program, Some(code), false, trial), crate::program::Next::Quit);
            assert!(program.adoption.is_none() && file.is_file() && file.with_extension("restored").is_file());
            assert!(!program.registered, "an app that does not take over must not come back at every login");
        }
        program.registered = true;
        assert!(matches!(crate::stay::after_exit(&mut program, Some(1), false, false), crate::program::Next::Again(_)));
        assert!(program.registered, "it tries again, and only then is it clear who begins with the computer");
        std::fs::remove_file(file.with_extension("restored")).unwrap();
        std::fs::remove_file(file).unwrap();
    }

    #[test]
    fn only_a_confirmed_login_and_a_working_app_can_retire_the_same_service() {
        let file = std::env::temp_dir().join(format!("consens-adopt-{}.plist", std::process::id()));
        let root = Path::new("/home/a & b");
        let plist = "<plist version=\"1.0\"><dict><key>EnvironmentVariables</key><dict><key>CONSENS_HOME</key><string>/home/a &amp; b</string></dict></dict></plist>";
        std::fs::write(&file, plist).unwrap();
        assert!(Adoption::at(&file, Path::new("/other"), || panic!()).unwrap().is_none());
        for status in [None, Some(false)] {
            assert!(Adoption::at(&file, root, || status).is_err());
            assert_eq!(std::fs::read_to_string(&file).unwrap(), plist);
        }
        let handover = Adoption::at(&file, root, || Some(true)).unwrap().unwrap();
        assert!(file.exists());
        std::fs::write(&file, "another installation").unwrap();
        assert!(handover.restore());
        assert!(!file.with_extension("restored").exists());
        handover.finish();
        assert!(file.exists());
        std::fs::write(&file, plist).unwrap();
        handover.finish();
        assert!(!file.exists());
    }
}
