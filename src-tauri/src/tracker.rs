//! Knows which task is live by watching the lines that pass, so that a bridge
//! that dies mid-task is reported as a failure instead of a pill stuck on Working.

use serde_json::{json, Value};

use crate::remote::reply_id;

#[derive(Debug, Default)]
pub struct TaskTracker {
    live: Option<String>,
    /// The task the core ended itself: what its bridge still says of it comes too late.
    gone: Option<String>,
    /// Why the bridge said it ends itself: the reason for the task that is lost with it.
    last_words: Option<String>,
}

/// The only command that begins a task: another agent drives it.
const START: &str = "drive";
const ENDINGS: [&str; 3] = ["done", "failed", "stopped"];

fn kind_and_task(line: &str) -> Option<(String, String)> {
    let value: Value = serde_json::from_str(line).ok()?;
    Some((
        value.get("type")?.as_str()?.to_string(),
        value.get("task")?.as_str()?.to_string(),
    ))
}

/// The task a command line begins.
pub(crate) fn started_by(line: &str) -> Option<String> {
    kind_and_task(line).and_then(|(kind, task)| (kind == START).then_some(task))
}

fn last_words(line: &str) -> Option<String> {
    let value: Value = serde_json::from_str(line).ok()?;
    (value.get("type")? == "helper_ended").then_some(value.get("reason")?.as_str()?.to_string())
}

impl TaskTracker {
    /// Call as a bridge starts: what one before it said of its end is not about this one.
    pub fn bridge_starts(&mut self) {
        self.last_words = None;
    }

    /// The `failed` event for the live task as its bridge ends, if there is one: with the bridge's reason, when it gave one.
    pub fn bridge_ended(&mut self) -> Option<String> {
        let said = self.last_words.take();
        self.failure(said.as_deref().unwrap_or("The agent stopped unexpectedly"))
    }

    /// Call with every command line handed to the bridge.
    pub fn sent(&mut self, line: &str) {
        if let Some(task) = started_by(line) {
            self.gone = None;
            self.live = Some(task);
        }
    }

    /// Call with every line the bridge writes. False for one about the task the core ended, and for the answer to a step,
    /// which only that task can have had: nobody is to hear it.
    pub fn received(&mut self, line: &str) -> bool {
        self.last_words = self.last_words.take().or_else(|| last_words(line));
        let Some((kind, task)) = kind_and_task(line) else { return self.gone.is_none() || reply_id(line).is_none() };
        if ENDINGS.contains(&kind.as_str()) && self.live.as_deref() == Some(task.as_str()) {
            self.live = None;
        }
        self.gone.as_deref() != Some(task.as_str())
    }

    /// Whether a command is for the task the core ended after it was noted here.
    pub fn is_too_late(&self, line: &str) -> bool {
        self.gone.is_some() && self.gone == kind_and_task(line).map(|(_, task)| task)
    }

    pub fn is_busy(&self) -> bool {
        self.live.is_some()
    }

    /// Ends the live task from here, if there is one: the `stop` for its bridge and the `failed` event for the overlay.
    pub fn end(&mut self, reason: &str) -> Option<(String, String)> {
        let task = self.live.clone()?;
        let stop = json!({ "dir": "command", "type": "stop", "task": task });
        self.gone = Some(task);
        Some((stop.to_string(), self.failure(reason)?))
    }

    /// The `failed` event for the live task, if there is one. The task is then over.
    pub fn failure(&mut self, reason: &str) -> Option<String> {
        let task = self.live.take()?;
        let event = json!({
            "dir": "event",
            "type": "failed",
            "task": task,
            "reason": reason,
            "detail": "something may have changed; check the app",
        });
        Some(event.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const DRIVE: &str = r#"{"dir":"command","type":"drive","task":"t1","text":"x","mode":"act"}"#;

    fn failure(line: &str) -> Value {
        serde_json::from_str(line).unwrap()
    }

    #[test]
    fn nothing_to_report_when_no_task_was_started() {
        assert_eq!(TaskTracker::default().failure("Agent stopped unexpectedly"), None);
    }

    #[test]
    fn reports_the_live_task_as_failed() {
        let mut tracker = TaskTracker::default();
        tracker.sent(DRIVE);
        let event = failure(&tracker.failure("Agent stopped unexpectedly").unwrap());
        assert_eq!(event["dir"], "event");
        assert_eq!(event["type"], "failed");
        assert_eq!(event["task"], "t1");
        assert_eq!(event["reason"], "Agent stopped unexpectedly");
        assert_eq!(event["detail"], "something may have changed; check the app");
    }

    #[test]
    fn reports_a_failure_only_once() {
        let mut tracker = TaskTracker::default();
        tracker.sent(DRIVE);
        tracker.failure("gone");
        assert_eq!(tracker.failure("gone"), None);
    }

    #[test]
    fn a_task_begun_again_after_it_ended_is_live_again() {
        let mut tracker = TaskTracker::default();
        tracker.sent(DRIVE);
        tracker.received(r#"{"dir":"event","type":"done","task":"t1","summary":"ok","steps":1}"#);
        tracker.sent(DRIVE);
        assert!(tracker.failure("gone").is_some());
    }

    #[test]
    fn only_a_drive_begins_a_task() {
        let command = |kind: &str| format!(r#"{{"dir":"command","type":"{kind}","task":"t1","text":"x"}}"#);
        assert_eq!(started_by(&command("drive")).as_deref(), Some("t1"));
        for kind in ["start", "follow_up", "stop", "step", "finish", "answer"] {
            let mut tracker = TaskTracker::default();
            tracker.sent(&command(kind));
            assert!(!tracker.is_busy(), "{kind}");
        }
    }

    #[test]
    fn a_finished_task_is_no_longer_live() {
        for ending in ["done", "failed", "stopped"] {
            let mut tracker = TaskTracker::default();
            tracker.sent(DRIVE);
            tracker.received(&format!(r#"{{"dir":"event","type":"{ending}","task":"t1"}}"#));
            assert_eq!(tracker.failure("gone"), None, "{ending}");
        }
    }

    #[test]
    fn a_step_keeps_the_task_live() {
        let mut tracker = TaskTracker::default();
        tracker.sent(DRIVE);
        tracker.received(r#"{"dir":"event","type":"step","task":"t1","n":1,"title":"x","dry":false}"#);
        assert!(tracker.failure("gone").is_some());
    }

    #[test]
    fn an_ending_for_another_task_is_ignored() {
        let mut tracker = TaskTracker::default();
        tracker.sent(DRIVE);
        tracker.received(r#"{"dir":"event","type":"done","task":"old","summary":"","steps":0}"#);
        assert!(tracker.failure("gone").is_some());
    }

    #[test]
    fn is_busy_while_a_task_is_live() {
        let mut tracker = TaskTracker::default();
        assert!(!tracker.is_busy());
        tracker.sent(DRIVE);
        assert!(tracker.is_busy());
        tracker.received(r#"{"dir":"event","type":"stopped","task":"t1"}"#);
        assert!(!tracker.is_busy());
    }

    #[test]
    fn a_task_the_core_ended_says_why_once_and_its_late_lines_reach_nobody() {
        let mut tracker = TaskTracker::default();
        assert_eq!(tracker.end("less to see"), None);
        tracker.sent(DRIVE);
        assert!(tracker.received(r#"{"dir":"event","type":"step","task":"t1","n":1,"title":"x","dry":false}"#));
        let (stop, failed) = tracker.end("less to see").unwrap();
        assert_eq!(failure(&stop), json!({"dir": "command", "type": "stop", "task": "t1"}));
        assert_eq!((&failure(&failed)["type"], &failure(&failed)["reason"]), (&json!("failed"), &json!("less to see")));
        assert!(!tracker.is_busy());
        assert_eq!(tracker.end("a second save right after"), None);
        let stopped = r#"{"dir":"event","type":"stopped","task":"t1"}"#;
        assert!(!tracker.received(stopped));
        let picture = r#"{"dir":"reply","type":"step_result","id":"s1","outcome":"ran","content":[{"type":"image"}]}"#;
        assert!(!tracker.received(picture), "the driving agent does not get what the bar says it may not see");
        assert!(tracker.received(r#"{"dir":"event","type":"helper_ended","reason":"x"}"#));
        tracker.sent(DRIVE);
        assert!(tracker.received(picture));
        assert!(tracker.received(stopped), "begun again, it is a task like any other");
    }

    #[test]
    fn the_reason_of_a_bridge_that_ended_itself_is_used_once_also_with_no_task_to_lose() {
        let mut tracker = TaskTracker::default();
        assert!(tracker.received(r#"{"dir":"event","type":"helper_ended","reason":"why"}"#));
        assert_eq!(tracker.bridge_ended(), None);
        tracker.sent(DRIVE);
        assert_eq!(failure(&tracker.bridge_ended().unwrap())["reason"], "The agent stopped unexpectedly");
    }

    #[test]
    fn lines_that_are_not_json_are_ignored() {
        let mut tracker = TaskTracker::default();
        tracker.sent("not json");
        tracker.received("Traceback");
        assert_eq!(tracker.failure("gone"), None);
    }
}
