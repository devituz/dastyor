//! Runs a program for what it prints, and never waits for it longer than asked.

use std::io::Read;
#[cfg(unix)]
use std::os::fd::AsRawFd;
use std::process::{ChildStdout, Command, Stdio};
use std::time::{Duration, Instant};

/// Runs a program and returns what it printed, or `None` if it fails or outlives the timeout.
pub fn run_with_timeout(program: &str, args: &[&str], timeout: Duration) -> Option<String> {
    let mut command = Command::new(program);
    command.args(args);
    output_within(command, timeout)
}

/// Everything `output` holds. Bytes that are not UTF-8 are replaced: on Windows a program may print window titles in the
/// system's code page, and one such byte must not lose the lines around it.
fn text_of(mut output: impl Read) -> String {
    let mut bytes = Vec::new();
    let _ = output.read_to_end(&mut bytes);
    String::from_utf8_lossy(&bytes).into_owned()
}

/// What a program prints. One it leaves in the background can hold the same pipe open for ever: only what is in the pipe
/// is read, and the rest goes nowhere, on a thread of its own. A closed pipe would end that program at its next line.
#[cfg(unix)]
struct Printed {
    pipe: ChildStdout,
    bytes: Vec<u8>,
}

#[cfg(unix)]
impl Printed {
    fn new(pipe: ChildStdout) -> Self {
        Self { pipe, bytes: Vec::new() }
    }

    fn read_ready(&mut self) {
        let mut ready = libc::c_int::default();
        // SAFETY: the pipe is open, and FIONREAD writes one int.
        unsafe { libc::ioctl(self.pipe.as_raw_fd(), libc::FIONREAD, &mut ready) };
        let _ = self.pipe.by_ref().take(u64::try_from(ready).unwrap_or_default()).read_to_end(&mut self.bytes);
    }

    /// Reads the rest of what is there. Call once the program has ended: all it printed is in the pipe by then.
    fn finish(&mut self) -> bool {
        self.read_ready();
        true
    }

    fn text(self) -> Option<String> {
        let text = text_of(self.bytes.as_slice());
        self.let_go();
        Some(text)
    }

    fn let_go(mut self) {
        std::thread::spawn(move || std::io::copy(&mut self.pipe, &mut std::io::sink()));
    }
}

/// What a program prints, read to its end.
#[cfg(not(unix))]
struct Printed {
    reader: std::thread::JoinHandle<String>,
}

#[cfg(not(unix))]
impl Printed {
    fn new(pipe: ChildStdout) -> Self {
        Self { reader: std::thread::spawn(move || text_of(pipe)) }
    }

    fn read_ready(&mut self) {}

    /// Whether the pipe was read to its end. A program left in the background can keep it open after its parent ended:
    /// never join past the deadline.
    fn finish(&mut self) -> bool {
        self.reader.is_finished()
    }

    fn text(self) -> Option<String> {
        self.reader.join().ok()
    }

    fn let_go(self) {}
}

/// Runs `command` and returns what it printed, or `None` if it fails or outlives the timeout.
pub fn output_within(mut command: Command, timeout: Duration) -> Option<String> {
    hide_console(&mut command);
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let mut printed = Printed::new(child.stdout.take()?);
    let deadline = Instant::now() + timeout;
    loop {
        printed.read_ready();
        match child.try_wait().map(|ended| ended.filter(|_| printed.finish())) {
            Ok(Some(_)) => return printed.text(),
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(20)),
            _ => {
                printed.let_go();
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
}

#[cfg(windows)]
fn hide_console(command: &mut Command) {
    use std::os::windows::process::CommandExt;
    command.creation_flags(crate::backend::CREATE_NO_WINDOW);
}

#[cfg(not(windows))]
fn hide_console(_command: &mut Command) {}

#[cfg(test)]
mod tests {
    use super::*;

    /// A console shared with this process, or one with a window, is one the person could see.
    #[cfg(windows)]
    #[test]
    fn a_program_run_for_its_output_gets_a_console_of_its_own_without_a_window() {
        let script = r#"
            $k = Add-Type -PassThru -Name K -Namespace W -MemberDefinition '
                [DllImport("kernel32.dll")] public static extern IntPtr GetConsoleWindow();
                [DllImport("kernel32.dll")] public static extern uint GetConsoleProcessList(uint[] ids, uint count);'
            "window=$($k::GetConsoleWindow()) programs=$($k::GetConsoleProcessList((New-Object 'uint32[]' 8), 8))"
        "#;
        let printed = run_with_timeout("powershell", &["-NoProfile", "-Command", script], Duration::from_secs(60));
        assert_eq!(printed.as_deref().map(str::trim), Some("window=0 programs=1"));
    }

    #[cfg(unix)]
    #[test]
    fn gives_up_on_a_program_that_takes_too_long() {
        let started = Instant::now();
        let output = run_with_timeout("/bin/sh", &["-c", "sleep 5"], Duration::from_millis(200));
        assert_eq!(output, None);
        assert!(started.elapsed() < Duration::from_secs(2));
    }

    #[cfg(unix)]
    #[test]
    fn returns_what_a_quick_program_printed() {
        let output = run_with_timeout("/bin/sh", &["-c", "printf hi"], Duration::from_secs(5));
        assert_eq!(output.as_deref(), Some("hi"));
    }

    #[cfg(unix)]
    fn timed(script: &str, args: &[&str], limit: Duration) -> (Option<String>, Duration) {
        let started = Instant::now();
        let output = run_with_timeout("/bin/sh", &[&["-c", script, "sh"], args].concat(), limit);
        (output, started.elapsed())
    }

    #[cfg(unix)]
    #[test]
    fn a_program_left_in_the_background_delays_nothing() {
        let (output, took) = timed("sleep 3 & printf hi", &[], Duration::from_secs(10));
        assert_eq!(output.as_deref(), Some("hi"));
        assert!(took < Duration::from_millis(1500), "{took:?}");
    }

    #[cfg(unix)]
    #[test]
    fn a_program_left_in_the_background_goes_on_and_can_still_print() {
        let dir = tempfile::tempdir().unwrap();
        let done = dir.path().join("done");
        let script = "(sleep 1; echo late; echo later; touch \"$1\") & printf hi";
        assert_eq!(timed(script, &[done.to_str().unwrap()], Duration::from_secs(10)).0.as_deref(), Some("hi"));
        assert!(!done.exists());
        let until = Instant::now() + Duration::from_secs(5);
        while !done.exists() && Instant::now() < until {
            std::thread::sleep(Duration::from_millis(50));
        }
        assert!(done.exists(), "its output went nowhere and ended it");
    }

    #[cfg(unix)]
    #[test]
    fn the_limit_holds_with_a_program_in_the_background_and_a_shell_that_waits() {
        let (output, took) = timed("sleep 3 & printf hi; sleep 3", &[], Duration::from_millis(200));
        assert_eq!(output, None);
        assert!(took < Duration::from_millis(1500), "{took:?}");
    }

    #[cfg(unix)]
    #[test]
    fn what_a_program_printed_just_before_it_ended_is_read() {
        let mut child = Command::new("/bin/sh").args(["-c", "sleep 3 & printf hi"]).stdout(Stdio::piped()).spawn().unwrap();
        let mut printed = Printed::new(child.stdout.take().unwrap());
        child.wait().unwrap();
        assert!(printed.finish());
        assert_eq!(printed.text().as_deref(), Some("hi"));
    }

    #[cfg(unix)]
    #[test]
    fn output_longer_than_a_pipe_holds_is_read_whole() {
        let (output, _) = timed("head -c 300000 /dev/zero | tr '\\0' x", &[], Duration::from_secs(10));
        assert_eq!(output.map(|text| text.len()), Some(300_000));
    }

    #[test]
    fn output_in_another_code_page_keeps_the_lines_that_can_be_read() {
        // A window title in Windows-1252 ("Résumé"), then the list the caller looks for.
        let printed: &[u8] = b"R\xe9sum\xe9 - Word\n[\"Mail\", \"Notes\"]\n";
        let text = text_of(printed);
        assert_eq!(text.lines().last(), Some("[\"Mail\", \"Notes\"]"));
    }
}
