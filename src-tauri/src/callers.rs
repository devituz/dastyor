//! Which agent a task is tied to: the one that asked for it over the remote door. The task ends when that agent's
//! connection closes, or when that agent says that it gave the task up.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use serde_json::json;

use crate::live_task::LiveTask;
use crate::remote::{RemoteAction, Reply};

/// What the bar shows once the task ended for that.
pub const LEFT: &str = "The agent that asked for this task left or gave it up, so it was ended.";

/// One connection of another agent, and whether that agent left or gave its task up.
#[derive(Clone, Default)]
pub struct Caller(Arc<AtomicBool>);

struct Tied {
    task: String,
    caller: Caller,
}

#[derive(Default)]
pub struct Callers {
    tied: Option<Tied>,
}

impl Callers {
    /// The task this agent asked for has begun.
    pub fn began(&mut self, task: &str, caller: Caller) {
        self.tied = Some(Tied { task: task.into(), caller });
    }

    /// The command that ends the task whose agent left, if it still runs. Send it before the lock on this is let go: a
    /// later command then comes after it.
    pub fn ending(&mut self, live: &mut LiveTask, now_ms: u64) -> Option<String> {
        let left = self.tied.take_if(|tied| tied.caller.0.load(Ordering::SeqCst))?;
        let stop = json!({ "dir": "command", "type": "stop", "task": left.task, "reason": LEFT }).to_string();
        (live.runs_task(&left.task) && live.sent(&stop, now_ms)).then_some(stop)
    }
}

/// Notes that an agent left, which calls `left`, and gives back every other request.
pub fn note_leaving(action: RemoteAction, reply: &Reply, left: impl FnOnce()) -> Option<RemoteAction> {
    if action != RemoteAction::Leave {
        if action.starts_task() {
            reply.caller.0.store(false, Ordering::SeqCst); // it is here, whatever it gave up before
        }
        return Some(action);
    }
    reply.caller.0.store(true, Ordering::SeqCst);
    left();
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn command(kind: &str, task: &str) -> String {
        json!({ "dir": "command", "type": kind, "task": task, "text": "Mail it", "mode": "act" }).to_string()
    }

    /// The task `t1` runs, asked for by the returned agent.
    fn running() -> (Callers, LiveTask, Caller) {
        let (mut callers, mut live, agent) = (Callers::default(), LiveTask::default(), Caller::default());
        live.sent(&command("drive", "t1"), 0);
        callers.began("t1", agent.clone());
        (callers, live, agent)
    }

    fn leaves(agent: &Caller) {
        agent.0.store(true, Ordering::SeqCst);
    }

    #[test]
    fn a_task_whose_agent_left_is_ended_once_with_the_reason() {
        let (mut callers, mut live, agent) = running();
        assert_eq!(callers.ending(&mut live, 0), None, "its agent is there");
        leaves(&agent);
        let line = callers.ending(&mut live, 0).unwrap();
        let expected = json!({ "dir": "command", "type": "stop", "task": "t1", "reason": LEFT });
        assert_eq!(serde_json::from_str::<serde_json::Value>(&line).unwrap(), expected);
        assert!(!live.runs_task("t1"), "a second stop would reach the bridge");
        assert_eq!(callers.ending(&mut live, 0), None);
    }

    #[test]
    fn no_other_task_is_ended_for_one_that_is_over() {
        for next in [None, Some("anothers")] {
            let (mut callers, mut live, agent) = running();
            live.received(r#"{"dir":"event","type":"done","task":"t1","summary":"Sent","steps":1}"#);
            if let Some(next) = next {
                live.sent(&command("drive", next), 0);
            }
            leaves(&agent);
            assert_eq!(callers.ending(&mut live, 0), None);
            assert_eq!(live.runs_task("anothers"), next.is_some());
        }
    }
}
