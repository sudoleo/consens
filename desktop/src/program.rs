//! The program that does the work: started, listened to, and started again when it breaks.
use std::io::{BufRead, BufReader, Write};
use std::process::{ChildStdin, Command, Stdio};
use std::time::{Duration, Instant};

use crate::system;

/// connect/desktop.mjs: another app is at work here already.
pub const ALREADY: i32 = 3;
const LONGEST: Duration = Duration::from_secs(60);
/// Whoever ran this long did not break at the start.
const STEADY: Duration = Duration::from_secs(60);

pub enum News {
    Line(String),
    Ended(Option<i32>),
}

#[derive(Debug, PartialEq)]
pub enum Next {
    Quit,
    Again(Duration),
}

pub struct Program {
    input: Option<ChildStdin>,
    #[cfg(target_os = "macos")]
    pub adoption: Option<system::Adoption>,
    /// The app begins with the computer only because it was about to take over from the terminal service.
    #[cfg(target_os = "macos")]
    pub registered: bool,
    started: Instant,
    wait: Duration,
}

impl Program {
    pub fn new() -> Self {
        Self {
            input: None,
            #[cfg(target_os = "macos")]
            adoption: None,
            #[cfg(target_os = "macos")]
            registered: false,
            started: Instant::now(),
            wait: Duration::from_secs(1),
        }
    }

    /// `tell` is called from other threads. Returns false when nothing could be started.
    pub fn start(&mut self, tell: impl Fn(News) + Clone + Send + 'static) -> bool {
        self.started = Instant::now();
        let Some((node, entry)) = system::program() else { return false };
        let mut command = Command::new(node);
        command.env_remove("CONSENS_ADOPT");
        #[cfg(target_os = "macos")]
        if let Some(adoption) = &self.adoption {
            command.env("CONSENS_ADOPT", &adoption.file);
        }
        // Return temporary allocations from loading the bundle to macOS. desktop.mjs keeps this local to Node.
        #[cfg(target_os = "macos")]
        if std::env::var_os("MallocSpaceEfficient").is_none() {
            command.env("MallocSpaceEfficient", "1").env("CONSENS_OWN_MALLOC", "1");
        }
        // An option from outside must not change what the bundled Node loads.
        command.env_remove("NODE_OPTIONS").arg(entry).arg("desktop").stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
        let Ok(mut child) = system::quiet(&mut command).spawn() else { return false };
        system::step_back(child.id());
        self.input = child.stdin.take();
        let output = child.stdout.take();
        std::thread::spawn(move || {
            for line in output.into_iter().flat_map(|output| BufReader::new(output).lines()).map_while(Result::ok) {
                tell(News::Line(line));
            }
            tell(News::Ended(child.wait().ok().and_then(|status| status.code())));
        });
        true
    }

    pub fn send(&mut self, line: &str) {
        if let Some(input) = &mut self.input {
            let _ = writeln!(input, "{line}");
        }
    }

    /// It ends when nobody holds its input any more.
    pub fn let_go(&mut self) {
        self.input = None;
    }

    pub fn ended(&mut self, code: Option<i32>) -> Next {
        self.input = None;
        #[cfg(target_os = "macos")]
        if let Some(adoption) = self.adoption.take()
            && !adoption.restore()
        {
            system::service_unavailable();
        }
        if matches!(code, Some(0 | ALREADY)) {
            return Next::Quit;
        }
        if self.started.elapsed() > STEADY {
            self.wait = Duration::from_secs(1);
        }
        let wait = self.wait;
        self.wait = (wait * 2).min(LONGEST);
        Next::Again(wait)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_wanted_end_is_one_and_a_broken_program_comes_back_ever_more_slowly() {
        let mut program = Program::new();
        assert_eq!(program.ended(Some(0)), Next::Quit);
        assert_eq!(program.ended(Some(ALREADY)), Next::Quit);
        let waits: Vec<u64> = (0..8)
            .map(|_| match program.ended(None) {
                Next::Again(wait) => wait.as_secs(),
                Next::Quit => 0,
            })
            .collect();
        assert_eq!(waits, [1, 2, 4, 8, 16, 32, 60, 60]);
    }
}
