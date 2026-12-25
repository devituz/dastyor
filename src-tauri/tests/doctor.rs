//! The setup report, and the built app binary run with `--doctor` and a stand-in Python in a checkout's `.venv`.

use std::ffi::OsString;

use dastyor_lib::doctor::*;
use dastyor_lib::permissions::Permissions;

fn words(words: &[&str]) -> Vec<OsString> {
    words.iter().map(OsString::from).collect()
}

fn facts() -> Facts {
    Facts {
        desktop: Desktop::MacOs(Ok(Permissions::ALL)),
        probe: Ok(Probe { runtime: None }),
    }
}

fn broken() -> Facts {
    Facts {
        probe: Ok(Probe { runtime: Some("cua_driver does not load".into()) }),
        ..facts()
    }
}

fn statuses(facts: &Facts) -> Vec<(Status, String)> {
    lines(facts).into_iter().map(|l| (l.status, l.text)).collect()
}

fn fixes(facts: &Facts) -> Vec<String> {
    lines(facts).into_iter().filter_map(|l| l.fix).collect()
}

fn names(facts: &Facts) -> Vec<&'static str> {
    lines(facts).iter().map(|check| check.name).collect()
}

#[test]
fn only_the_doctor_flag_starts_the_check_and_json_is_opt_in() {
    assert_eq!(wants_json(&words(&["--doctor"])), Some(Ok(false)));
    assert_eq!(wants_json(&words(&["--doctor", "--json"])), Some(Ok(true)));
    assert_eq!(wants_json(&words(&["--mcp"])), None);
    assert_eq!(wants_json(&[]), None);
}

#[test]
fn anything_else_after_the_flag_is_refused_with_the_usage() {
    for wrong in [&["--doctor", "--ping"][..], &["--doctor", "--json", "--json"], &["--doctor", "now"]] {
        let error = wants_json(&words(wrong)).unwrap().unwrap_err();
        assert!(error.contains("Use --doctor or --doctor --json"), "{error}");
    }
}

#[test]
fn wayland_is_found_by_session_type_or_by_its_display_even_beside_xwayland() {
    assert_eq!(linux_session(Some("wayland"), None, None), LinuxSession::Wayland);
    assert_eq!(linux_session(Some("x11"), Some("wayland-0"), Some(":0")), LinuxSession::Wayland);
    assert_eq!(linux_session(Some("x11"), Some(""), Some(":0")), LinuxSession::X11);
    assert_eq!(linux_session(None, None, Some("")), LinuxSession::NoDisplay);
}

#[test]
fn a_complete_setup_passes() {
    let (text, healthy) = report(&lines(&facts()));
    assert!(healthy);
    assert!(lines(&facts()).iter().all(|l| l.status == Status::Ok), "{text}");
    assert!(text.contains("ok       Agent runtime: ready"), "{text}");
    assert!(text.contains("Everything Dastyor needs is in place."), "{text}");
    assert!(!text.contains("To fix"), "{text}");
}

#[test]
fn every_check_has_a_stable_name_the_windows_and_scripts_can_match_on() {
    assert_eq!(names(&facts()), ["accessibility_permission", "screen_recording_permission", "agent_runtime"]);
    let unchecked = Facts { desktop: Desktop::MacOs(Err("Couldn't check permissions.".into())), ..facts() };
    assert_eq!(names(&unchecked), ["permissions", "agent_runtime"]);
    assert_eq!(names(&Facts { desktop: Desktop::Windows, ..facts() }), ["agent_runtime"]);
}

#[test]
fn the_json_report_is_one_object_with_the_same_checks_and_fixes_as_the_text() {
    for (facts, wanted) in [(facts(), true), (broken(), false)] {
        let checks = lines(&facts);
        let (text, healthy) = json_report(&checks);
        assert_eq!((healthy, report(&checks).1), (wanted, wanted));
        assert_eq!(text.lines().count(), 1, "{text}");
        let parsed: serde_json::Value = serde_json::from_str(&text).unwrap();
        assert_eq!(parsed["healthy"], wanted);
        let reported = parsed["checks"].as_array().unwrap();
        assert_eq!(reported.len(), checks.len());
        for (reported, check) in reported.iter().zip(&checks) {
            assert_eq!(reported["name"], check.name);
            assert_eq!(reported["status"], check.status.name());
            assert_eq!(reported["text"], check.text);
            assert_eq!(reported["fix"], serde_json::json!(check.fix));
        }
    }
}

#[test]
fn each_missing_macos_permission_names_its_settings_page() {
    let facts = Facts {
        desktop: Desktop::MacOs(Ok(Permissions {
            accessibility: false,
            screen: false,
        })),
        ..facts()
    };
    let fixes = fixes(&facts);
    assert!(fixes[0].contains("Privacy & Security → Accessibility"), "{fixes:?}");
    assert!(fixes[1].contains("Privacy & Security → Screen & System Audio Recording"), "{fixes:?}");
    assert!(
        fixes[0].contains("run `tccutil reset Accessibility uz.delgo.dastyor.helper && tccutil reset PostEvent uz.delgo.dastyor.helper`"),
        "{fixes:?}"
    );
    assert!(fixes[1].contains("run `tccutil reset ScreenCapture uz.delgo.dastyor.helper`"), "{fixes:?}");
    assert!(!report(&lines(&facts)).1);
}

#[test]
fn a_permission_check_that_cannot_run_warns_without_failing() {
    let facts = Facts {
        desktop: Desktop::MacOs(Err("Couldn't check permissions.".into())),
        ..facts()
    };
    assert_eq!(statuses(&facts)[0], (Status::Warn, "Permissions: Couldn't check permissions.".into()));
    assert!(report(&lines(&facts)).1);
}

#[test]
fn wayland_fails_and_says_how_to_switch_while_x11_passes() {
    let wayland = Facts {
        desktop: Desktop::Linux(LinuxSession::Wayland),
        ..facts()
    };
    assert!(fixes(&wayland)[0].contains("X11 session"));
    assert!(!report(&lines(&wayland)).1);
    let x11 = Facts {
        desktop: Desktop::Linux(LinuxSession::X11),
        ..facts()
    };
    assert_eq!(statuses(&x11)[0], (Status::Ok, "Desktop session: X11".into()));
}

#[test]
fn a_missing_runtime_is_fixed_by_a_reinstall() {
    let missing = Facts { probe: Err("not found at /x/python3".into()), ..facts() };
    assert_eq!(statuses(&missing)[2], (Status::Missing, "Agent runtime: not found at /x/python3".into()));
    for facts in [missing, broken()] {
        assert_eq!(fixes(&facts), ["Reinstall Dastyor."]);
        assert!(!report(&lines(&facts)).1);
    }
}

#[test]
fn the_probe_line_is_found_among_other_output_and_only_one_that_answers_counts() {
    assert_eq!(parse_probe("warning: noise\n{\"runtime\":null}\nmore\n"), Some(Probe { runtime: None }));
    assert_eq!(parse_probe(r#"{"runtime":"broken"}"#), Some(Probe { runtime: Some("broken".into()) }));
    for output in ["Traceback (most recent call last):", "{}", "", r#"{"runtime":1}"#] {
        assert_eq!(parse_probe(output), None, "{output}");
    }
}

#[cfg(unix)]
mod common;

#[cfg(unix)]
mod binary {
    use super::common::write_script;
    use std::path::Path;
    use std::process::{Command, Output};

    const APP: &str = env!("CARGO_BIN_EXE_dastyor");
    const GRANTED: &str = r#"{"accessibility":true,"input":true,"screenCapture":true}"#;

    /// A bridge whose Python answers the permission check and, for the probe, records what it was given.
    fn bridge(probe: &str) -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        let bin = dir.path().join(".venv").join("bin");
        std::fs::create_dir_all(&bin).unwrap();
        let seen = dir.path().join("seen");
        let script = format!(
            "#!/bin/sh\ncase \"$*\" in\n*dastyor_bridge.doctor*)\n  \
             echo \"$*\" > '{}'\n  \
             echo '{probe}';;\n*) echo '{GRANTED}';;\nesac\n",
            seen.display()
        );
        write_script(&bin.join("python"), &script);
        dir
    }

    fn doctor(bridge: &Path, arguments: &[&str]) -> (Option<i32>, String, String) {
        let home = bridge.join("home");
        std::fs::create_dir_all(&home).unwrap();
        let Output { status, stdout, stderr } = Command::new(APP)
            .args(arguments)
            .env("DASTYOR_BRIDGE_DIR", bridge)
            .env("DASTYOR_HOME", &home)
            .output()
            .unwrap();
        (status.code(), String::from_utf8(stdout).unwrap(), String::from_utf8(stderr).unwrap())
    }

    #[test]
    fn a_complete_setup_exits_zero_and_runs_the_probe_without_options() {
        let bridge = bridge(r#"{"runtime":null}"#);
        let (code, text, _) = doctor(bridge.path(), &["--doctor"]);
        assert_eq!(code, Some(0), "{text}");
        assert!(text.contains("ok       Agent runtime: ready"), "{text}");
        let seen = std::fs::read_to_string(bridge.path().join("seen")).unwrap();
        assert_eq!(seen.trim(), "-m dastyor_bridge.doctor");
    }

    #[test]
    fn a_missing_runtime_exits_non_zero_with_a_numbered_fix() {
        let bridge = bridge(r#"{"runtime":"cua_driver does not load"}"#);
        let (code, text, _) = doctor(bridge.path(), &["--doctor"]);
        assert_eq!(code, Some(1), "{text}");
        assert!(text.contains("missing  Agent runtime: cua_driver does not load"), "{text}");
        assert!(text.contains("1. Reinstall Dastyor."), "{text}");
    }

    #[test]
    fn a_bridge_without_python_is_a_missing_runtime() {
        let bridge = tempfile::tempdir().unwrap();
        let (code, text, _) = doctor(bridge.path(), &["--doctor"]);
        assert_eq!(code, Some(1), "{text}");
        assert!(text.contains("missing  Agent runtime: not found or not working at"), "{text}");
    }

    #[test]
    fn json_prints_one_object_and_exits_as_the_text_does() {
        for (probe, wanted, status) in [
            (r#"{"runtime":null}"#, 0, "ok"),
            (r#"{"runtime":"cua_driver does not load"}"#, 1, "missing"),
        ] {
            let bridge = bridge(probe);
            let (code, text, _) = doctor(bridge.path(), &["--doctor", "--json"]);
            assert_eq!(code, Some(wanted), "{text}");
            assert_eq!(text.lines().count(), 1, "{text}");
            let parsed: serde_json::Value = serde_json::from_str(&text).unwrap();
            assert_eq!(parsed["healthy"], wanted == 0);
            let checks = parsed["checks"].as_array().unwrap();
            let runtime = checks.iter().find(|check| check["name"] == "agent_runtime").unwrap();
            assert_eq!(runtime["status"], status);
        }
    }

    #[test]
    fn an_unknown_argument_exits_with_the_usage() {
        let bridge = bridge("{}");
        let (code, _, error) = doctor(bridge.path(), &["--doctor", "--ping"]);
        assert_eq!(code, Some(2));
        assert!(error.contains("--doctor --json"), "{error}");
        assert!(!bridge.path().join("seen").exists(), "nothing was run");
    }
}
