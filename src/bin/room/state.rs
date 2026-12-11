use multiplayer_agents::{Command, Event, Frame, Outcome, Plan, Room};
use serde_json::json;
use std::collections::BTreeMap;
use std::time::Duration;

/// One immutable plan and run ID per service lifetime. Only accepted reports
/// enter the broadcast trace. Rejected traffic cannot grow the history.
pub(super) struct Session {
    run: String,
    room: Room,
    history: Vec<Frame>,
    actors: Vec<String>,
    active: BTreeMap<String, usize>,
}

pub(super) enum Response {
    Send(String),
    Wait(Duration),
}

fn error(code: &str) -> Response {
    Response::Send(json!({"kind":"error","reason":code}).to_string())
}

impl Session {
    pub fn new(plan: Plan, run: String) -> Result<Self, &'static str> {
        if plan.max_attempts != 1 || plan.tasks.len() > 64 || plan.agents.len() > 32 {
            return Err("pilot requires one attempt, at most 32 agents and 64 tasks");
        }
        let actors = plan.agents.iter().map(|a| a.id.clone()).collect();
        let (room, frames) = Room::start(plan)?;
        let mut session = Self {
            run,
            room,
            actors,
            history: vec![],
            active: BTreeMap::new(),
        };
        session.record(frames);
        Ok(session)
    }

    fn record(&mut self, frames: Vec<Frame>) {
        for frame in frames {
            match &frame.event {
                Event::Assigned { ticket, .. } => {
                    self.active.insert(ticket.agent.clone(), self.history.len());
                }
                Event::Completed { ticket, .. } | Event::Expired { ticket } => {
                    self.active.remove(&ticket.agent);
                }
                Event::Finished { .. } => self.active.clear(),
                _ => {}
            }
            self.history.push(frame);
        }
    }

    pub fn len(&self) -> usize {
        self.history.len()
    }

    // The bridge obtains actor from the server's forced command for this key.
    // The peer never supplies its identity in a report.
    pub fn request(&mut self, now: Duration, actor: &str, request: &str) -> Response {
        if !self.actors.iter().any(|a| a == actor) {
            return error("unknown_agent");
        }
        if self.room.deadline().is_some_and(|deadline| now >= deadline) {
            let expired = self.room.step(now, None);
            self.record(expired);
        }
        let cmd: Vec<_> = request.split(' ').collect();
        let current = self.active.get(actor).map(|i| &self.history[*i]);
        match cmd.as_slice() {
            ["events"] => {
                let mut out = String::new();
                for frame in &self.history {
                    out.push_str(&serde_json::to_string(frame).expect("serializable frame"));
                    out.push('\n');
                }
                Response::Send(out)
            }
            ["status"] | ["next"] => {
                if request == "next"
                    && current.is_none()
                    && self.room.outcome().is_none()
                    && let Some(d) = self.room.deadline()
                {
                    return Response::Wait(d.saturating_sub(now));
                }
                Response::Send(
                    json!({"kind":"status","run":self.run,"agent":actor,
                    "assignment":current,"outcome":self.room.outcome(),"seq":self.len()})
                    .to_string(),
                )
            }
            ["complete", run, task, attempt, result] => {
                if *run != self.run {
                    return error("wrong_run");
                }
                let Some(Frame {
                    event: Event::Assigned { ticket, inputs },
                    ..
                }) = current
                else {
                    return error("no_assignment");
                };
                if ticket.task != *task || ticket.attempt.to_string() != *attempt {
                    return error("wrong_ticket");
                }
                if result.len() != 64
                    || !result
                        .bytes()
                        .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
                {
                    return error("expected_sha256");
                }
                // The pilot is a single-artifact comparison. A worker cannot
                // release dependent work by reporting a different recording.
                if inputs.values().any(|v| v != *result) {
                    return error("recording_changed");
                }
                let cmd = Command::Complete {
                    agent: actor.to_owned(),
                    task: ticket.task.clone(),
                    attempt: ticket.attempt,
                    result: result.to_string(),
                };
                let frames = self.room.step(now, Some(cmd));
                let accepted = matches!(
                    frames.first().map(|f| &f.event),
                    Some(Event::Completed { .. })
                );
                self.record(frames);
                if !accepted {
                    return error("not_accepted");
                }
                Response::Send(
                    json!({"kind":"accepted","run":self.run,"task":task,
                    "finished":self.room.outcome()==Some(Outcome::Success)})
                    .to_string(),
                )
            }
            _ => error("unsupported_request"),
        }
    }
}
