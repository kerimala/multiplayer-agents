use crate::{Agent, Task};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Debug, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
pub enum Command {
    Complete {
        task: String,
        agent: String,
        attempt: u32,
        result: String,
    },
    Fail {
        task: String,
        agent: String,
        attempt: u32,
    },
    Online {
        agent: String,
    },
    Pause {},
    Resume {},
    Stop {},
    #[serde(skip)]
    Invalid,
}

#[derive(Clone, Debug, Serialize)]
pub struct Ticket {
    pub task: String,
    pub agent: String,
    pub attempt: u32,
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Outcome {
    Success,
    Stopped,
    Exhausted,
}

#[derive(Debug, Serialize)]
pub struct Frame {
    pub v: u8,
    pub seq: u64,
    #[serde(flatten)]
    pub event: Event,
}

#[derive(Debug, Serialize)]
#[serde(tag = "event", rename_all = "snake_case")]
pub enum Event {
    Started {
        agents: Vec<Agent>,
        tasks: Vec<Task>,
        lease_ms: u64,
    },
    Assigned {
        #[serde(flatten)]
        ticket: Ticket,
        inputs: BTreeMap<String, String>,
    },
    Completed {
        #[serde(flatten)]
        ticket: Ticket,
        result: String,
    },
    Failed {
        #[serde(flatten)]
        ticket: Ticket,
    },
    Expired {
        #[serde(flatten)]
        ticket: Ticket,
    },
    Rejected {
        reason: &'static str,
    },
    Online {
        agent: String,
    },
    Paused,
    Resumed,
    Finished {
        outcome: Outcome,
    },
}
