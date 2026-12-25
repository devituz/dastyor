//! `Dastyor --doctor [--json]` says what the agent needs, what is missing and how to fix it.
//! The bridge's Python reports on the agent runtime; this module reads the rest.

use std::ffi::OsString;
use std::fmt::Write as _;
use std::path::Path;
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::backend::Invocation;
use crate::mcp_mode::after_flag;
use crate::output::output_within;
use crate::permissions::{self, tcc_services, Permission, Permissions, HELPER_BUNDLE};

const FLAG: &str = "--doctor";
const JSON: &str = "--json";
/// The probe imports every module of the agent, which takes seconds when nothing of it is in memory yet.
const PROBE_TIMEOUT: Duration = Duration::from_secs(90);
const HELPER_APP: &str = "Dastyor Helper";

/// How the check prints its report: `true` for JSON, `false` for text. None when the command line does not start with
/// `--doctor`.
pub fn wants_json(command_line: &[OsString]) -> Option<Result<bool, String>> {
    Some(match after_flag(FLAG, command_line)? {
        Ok(arguments) => match arguments.as_slice() {
            [] => Ok(false),
            [only] if only == JSON => Ok(true),
            _ => Err(format!("unknown arguments {arguments:?}. Use {FLAG} or {FLAG} {JSON}.")),
        },
        Err(bad) => Err(format!("this argument is not valid Unicode: {bad:?}")),
    })
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LinuxSession {
    X11,
    Wayland,
    NoDisplay,
}

/// The session the agent would run in.
pub fn linux_session(session_type: Option<&str>, wayland_display: Option<&str>, display: Option<&str>) -> LinuxSession {
    let set = |value: Option<&str>| value.is_some_and(|v| !v.is_empty());
    if session_type == Some("wayland") || set(wayland_display) {
        LinuxSession::Wayland
    } else if set(display) {
        LinuxSession::X11
    } else {
        LinuxSession::NoDisplay
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Desktop {
    MacOs(Result<Permissions, String>),
    Linux(LinuxSession),
    Windows,
}

/// What the bridge's Python found: a problem with the agent runtime in plain words, or none.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct Probe {
    pub runtime: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Facts {
    pub desktop: Desktop,
    /// The probe's answer, or why it could not run.
    pub probe: Result<Probe, String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    Ok,
    Missing,
    Warn,
}

impl Status {
    pub fn name(self) -> &'static str {
        match self {
            Status::Ok => "ok",
            Status::Missing => "missing",
            Status::Warn => "warn",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Line {
    /// A stable name scripts can match on, whatever the wording of `text` becomes.
    pub name: &'static str,
    pub status: Status,
    pub text: String,
    pub fix: Option<String>,
}

fn line(name: &'static str, status: Status, text: String, fix: Option<String>) -> Line {
    Line { name, status, text, fix }
}

fn permission(name: &'static str, label: &str, granted: bool, pane: &str, which: Permission) -> Line {
    if granted {
        return line(name, Status::Ok, format!("{label}: on for the agent's helper, {HELPER_APP}"), None);
    }
    let reset: Vec<String> = tcc_services(which)
        .iter()
        .map(|service| format!("tccutil reset {service} {HELPER_BUNDLE}"))
        .collect();
    let fix = format!(
        "Open System Settings → Privacy & Security → {pane} and turn on {HELPER_APP}. \
         The menu bar icon's Permissions… (Ruxsatlar…) opens it for you. If it is already on, it may belong to \
         another copy of {HELPER_APP}: run `{}`, then turn it on again.",
        reset.join(" && ")
    );
    line(name, Status::Missing, format!("{label}: off for the agent's helper, {HELPER_APP}"), Some(fix))
}

fn desktop_lines(desktop: &Desktop) -> Vec<Line> {
    match desktop {
        Desktop::MacOs(Ok(granted)) => vec![
            permission(
                "accessibility_permission",
                "Accessibility",
                granted.accessibility,
                "Accessibility",
                Permission::Accessibility,
            ),
            permission(
                "screen_recording_permission",
                "Screen Recording",
                granted.screen,
                "Screen & System Audio Recording",
                Permission::Screen,
            ),
        ],
        Desktop::MacOs(Err(error)) => vec![line("permissions", Status::Warn, format!("Permissions: {error}"), None)],
        Desktop::Linux(LinuxSession::X11) => {
            vec![line("desktop_session", Status::Ok, "Desktop session: X11".into(), None)]
        }
        Desktop::Linux(LinuxSession::Wayland) => vec![line(
            "desktop_session",
            Status::Missing,
            "Desktop session: Wayland, where the agent can't take screenshots, click or type".into(),
            Some("Log out and pick an X11 session (\"GNOME on Xorg\" or \"Plasma (X11)\") at the login screen.".into()),
        )],
        Desktop::Linux(LinuxSession::NoDisplay) => {
            vec![line(
                "desktop_session",
                Status::Warn,
                "Desktop session: no display found in this terminal".into(),
                None,
            )]
        }
        Desktop::Windows => vec![],
    }
}

fn runtime_line(probe: &Result<Probe, String>) -> Line {
    let problem = match probe {
        Err(error) => Some(error),
        Ok(found) => found.runtime.as_ref(),
    };
    match problem {
        Some(problem) => line(
            "agent_runtime",
            Status::Missing,
            format!("Agent runtime: {problem}"),
            Some("Reinstall Dastyor.".into()),
        ),
        None => line("agent_runtime", Status::Ok, "Agent runtime: ready".into(), None),
    }
}

/// One line per check, in the order the report prints them.
pub fn lines(facts: &Facts) -> Vec<Line> {
    let mut lines = desktop_lines(&facts.desktop);
    lines.push(runtime_line(&facts.probe));
    lines
}

/// The printed report, and whether everything the agent needs is in place.
pub fn report(lines: &[Line]) -> (String, bool) {
    let mut text = String::from("Dastyor setup check\n");
    for check in lines {
        let _ = writeln!(text, "{:<8} {}", check.status.name(), check.text);
    }
    let fixes: Vec<&String> = lines.iter().filter_map(|check| check.fix.as_ref()).collect();
    if fixes.is_empty() {
        text.push_str("\nEverything Dastyor needs is in place.\n");
    } else {
        text.push_str("\nTo fix:\n");
        for (number, fix) in fixes.iter().enumerate() {
            let _ = writeln!(text, "{}. {fix}", number + 1);
        }
    }
    (text, healthy(lines))
}

fn healthy(lines: &[Line]) -> bool {
    lines.iter().all(|check| check.status != Status::Missing)
}

/// The same checks as one JSON object for scripts, and whether everything the agent needs is in place.
pub fn json_report(lines: &[Line]) -> (String, bool) {
    let checks: Vec<serde_json::Value> = lines
        .iter()
        .map(|check| {
            serde_json::json!({
                "name": check.name,
                "status": check.status.name(),
                "text": check.text,
                "fix": check.fix,
            })
        })
        .collect();
    let healthy = healthy(lines);
    let mut text = serde_json::json!({ "healthy": healthy, "checks": checks }).to_string();
    text.push('\n');
    (text, healthy)
}

/// The probe's JSON line, among whatever else the runtime printed. A line without the field is no answer.
pub fn parse_probe(output: &str) -> Option<Probe> {
    let of = |line: &str| {
        let value: serde_json::Value = serde_json::from_str(line).ok()?;
        value.get("runtime")?;
        serde_json::from_value(value).ok()
    };
    output.lines().rev().find_map(of)
}

fn desktop(bridge_dir: &Path) -> Desktop {
    if cfg!(target_os = "macos") {
        Desktop::MacOs(permissions::check(bridge_dir))
    } else if cfg!(windows) {
        Desktop::Windows
    } else {
        let var = |name: &str| std::env::var(name).ok();
        let (session, wayland, display) = (var("XDG_SESSION_TYPE"), var("WAYLAND_DISPLAY"), var("DISPLAY"));
        Desktop::Linux(linux_session(session.as_deref(), wayland.as_deref(), display.as_deref()))
    }
}

fn probe(bridge_dir: &Path) -> Result<Probe, String> {
    let invocation = Invocation::doctor(bridge_dir, cfg!(windows));
    let missing = || format!("not found or not working at {}", invocation.program.display());
    let output = output_within(invocation.command(), PROBE_TIMEOUT).ok_or_else(missing)?;
    parse_probe(&output).ok_or_else(missing)
}

/// Checks the setup, for the windows and for the command-line report.
pub(crate) fn inspect(bridge_dir: &Path) -> Vec<Line> {
    lines(&Facts { desktop: desktop(bridge_dir), probe: probe(bridge_dir) })
}

/// Prints the report and returns the exit code: 0 when everything the agent needs is in place.
pub fn check(bridge_dir: &Path, json: bool) -> i32 {
    let checks = inspect(bridge_dir);
    let (text, healthy) = if json { json_report(&checks) } else { report(&checks) };
    print!("{text}");
    i32::from(!healthy)
}
