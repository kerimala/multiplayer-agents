//! A single-writer task scheduler. The embedding host supplies monotonic time.
//! One call produces an ordered batch of events before the next command runs.

mod plan;
mod protocol;

pub use plan::{Agent, Plan, Task};
pub use protocol::{Command, Event, Frame, Outcome, Ticket};
use std::collections::BTreeMap;
use std::time::Duration;

#[derive(Clone, Copy, PartialEq)]
enum Availability {
    Idle,
    Busy,
    Offline,
}

#[derive(Clone)]
enum Status {
    Pending,
    Active { worker: usize, deadline: Duration },
    Done(String),
}

pub struct Room {
    plan: Plan,
    index: BTreeMap<String, usize>,
    attempts: Vec<u32>,
    tasks: Vec<Status>,
    agents: Vec<Availability>,
    paused: bool,
    outcome: Option<Outcome>,
    now: Duration,
    seq: u64,
    batch: Vec<Frame>,
}

impl Room {
    /// Start a fresh run at time zero. Initial assignments follow the started event.
    pub fn start(plan: Plan) -> Result<(Self, Vec<Frame>), &'static str> {
        plan.validate()?;
        let mut room = Self {
            index: plan
                .tasks
                .iter()
                .enumerate()
                .map(|(i, t)| (t.id.clone(), i))
                .collect(),
            agents: vec![Availability::Idle; plan.agents.len()],
            tasks: vec![Status::Pending; plan.tasks.len()],
            attempts: vec![0; plan.tasks.len()],
            plan,
            paused: false,
            outcome: None,
            now: Duration::ZERO,
            seq: 0,
            batch: vec![],
        };
        room.emit(Event::Started {
            agents: room.plan.agents.clone(),
            tasks: room.plan.tasks.clone(),
            lease_ms: room.plan.lease_ms,
        });
        room.assign();
        let initial = std::mem::take(&mut room.batch);
        Ok((room, initial))
    }

    pub fn outcome(&self) -> Option<Outcome> {
        self.outcome
    }

    /// Absolute elapsed time of the next expiry. None means the host may block on input.
    pub fn deadline(&self) -> Option<Duration> {
        if self.outcome.is_some() {
            return None;
        }
        self.tasks
            .iter()
            .filter_map(|s| match s {
                Status::Active { deadline, .. } => Some(*deadline),
                _ => None,
            })
            .min()
    }

    /// Expiries win ties with commands. Terminal runs never issue another event.
    pub fn step(&mut self, elapsed: Duration, command: Option<Command>) -> Vec<Frame> {
        if self.outcome.is_some() {
            return vec![];
        }
        self.now = self.now.max(elapsed);
        for i in 0..self.tasks.len() {
            if let Status::Active { worker, deadline } = self.tasks[i]
                && deadline <= self.now
            {
                self.agents[worker] = Availability::Offline;
                self.tasks[i] = Status::Pending;
                let ticket = self.ticket(i, worker);
                self.emit(Event::Expired { ticket });
            }
        }
        if let Some(cmd) = command {
            self.apply(cmd);
        }
        if self.outcome.is_none() {
            if self.tasks.iter().all(|s| matches!(s, Status::Done(_))) {
                self.finish(Outcome::Success);
            } else if self.tasks.iter().enumerate().any(|(i, s)| {
                matches!(s, Status::Pending) && self.attempts[i] >= self.plan.max_attempts
            }) {
                self.finish(Outcome::Exhausted);
            } else if !self.paused {
                self.assign();
            }
        }
        std::mem::take(&mut self.batch)
    }

    fn emit(&mut self, event: Event) {
        self.seq += 1;
        self.batch.push(Frame {
            v: 1,
            seq: self.seq,
            event,
        });
    }

    fn finish(&mut self, outcome: Outcome) {
        self.outcome = Some(outcome);
        self.emit(Event::Finished { outcome });
    }

    fn ticket(&self, task: usize, worker: usize) -> Ticket {
        Ticket {
            task: self.plan.tasks[task].id.clone(),
            agent: self.plan.agents[worker].id.clone(),
            attempt: self.attempts[task],
        }
    }

    fn apply(&mut self, cmd: Command) {
        match cmd {
            Command::Stop {} => self.finish(Outcome::Stopped),
            Command::Pause {} if !self.paused => {
                self.paused = true;
                self.emit(Event::Paused);
            }
            Command::Resume {} if self.paused => {
                self.paused = false;
                self.emit(Event::Resumed);
            }
            Command::Online { agent } => {
                if let Some(i) = self.plan.agents.iter().position(|a| a.id == agent)
                    && self.agents[i] == Availability::Offline
                {
                    self.agents[i] = Availability::Idle;
                    self.emit(Event::Online { agent });
                } else {
                    self.emit(Event::Rejected {
                        reason: "not_offline",
                    });
                }
            }
            Command::Complete {
                task,
                agent,
                attempt,
                result,
            } => self.resolve(task, agent, attempt, Some(result)),
            Command::Fail {
                task,
                agent,
                attempt,
            } => self.resolve(task, agent, attempt, None),
            _ => self.emit(Event::Rejected {
                reason: "invalid_command",
            }),
        }
    }

    fn resolve(&mut self, task: String, agent: String, attempt: u32, result: Option<String>) {
        let Some(&i) = self.index.get(&task) else {
            return self.emit(Event::Rejected {
                reason: "unknown_task",
            });
        };
        let worker = match self.tasks[i] {
            Status::Active { worker, .. }
                if self.attempts[i] == attempt && self.plan.agents[worker].id == agent =>
            {
                worker
            }
            _ => {
                return self.emit(Event::Rejected {
                    reason: "stale_attempt",
                });
            }
        };
        let ticket = self.ticket(i, worker);
        if let Some(result) = result {
            if !plan::valid_id(&result) {
                return self.emit(Event::Rejected {
                    reason: "invalid_result",
                });
            }
            self.tasks[i] = Status::Done(result.clone());
            self.emit(Event::Completed { ticket, result });
        } else {
            self.tasks[i] = Status::Pending;
            self.emit(Event::Failed { ticket });
        }
        self.agents[worker] = Availability::Idle;
    }

    fn assign(&mut self) {
        let ready: Vec<_> = self
            .plan
            .tasks
            .iter()
            .enumerate()
            .filter(|(i, t)| {
                matches!(self.tasks[*i], Status::Pending)
                    && t.needs
                        .iter()
                        .all(|dep| matches!(self.tasks[self.index[dep]], Status::Done(_)))
            })
            .map(|(i, _)| i)
            .collect();
        if ready.is_empty() {
            return;
        }
        let choices: Vec<Vec<usize>> = self
            .agents
            .iter()
            .enumerate()
            .map(|(worker, state)| {
                if *state != Availability::Idle {
                    return vec![];
                }
                ready
                    .iter()
                    .copied()
                    .filter(|&task| {
                        self.plan.agents[worker]
                            .capabilities
                            .contains(&self.plan.tasks[task].requires)
                    })
                    .collect()
            })
            .collect();

        // Match the whole ready set before emitting anything. A flexible agent
        // can move to a different task to leave a specialist their only option.
        let mut owners = vec![None; self.tasks.len()];
        for worker in 0..choices.len() {
            if choices[worker].is_empty() {
                continue;
            }
            place(
                worker,
                &choices,
                &mut owners,
                &mut vec![false; choices.len()],
            );
        }

        for (i, owner) in owners.into_iter().enumerate() {
            let Some(worker) = owner else {
                continue;
            };
            let inputs = self.plan.tasks[i]
                .needs
                .iter()
                .map(|dep| {
                    let Status::Done(reference) = &self.tasks[self.index[dep]] else {
                        unreachable!()
                    };
                    (dep.clone(), reference.clone())
                })
                .collect();
            self.attempts[i] += 1;
            self.agents[worker] = Availability::Busy;
            self.tasks[i] = Status::Active {
                worker,
                deadline: self
                    .now
                    .saturating_add(Duration::from_millis(self.plan.lease_ms)),
            };
            let ticket = self.ticket(i, worker);
            self.emit(Event::Assigned { ticket, inputs });
        }
    }
}

// Augmenting paths are bounded by the validated agent count. Existing live
// assignments are excluded from choices and can never be displaced here.
fn place(
    worker: usize,
    choices: &[Vec<usize>],
    owners: &mut [Option<usize>],
    seen: &mut [bool],
) -> bool {
    if seen[worker] {
        return false;
    }
    seen[worker] = true;
    for &task in &choices[worker] {
        if owners[task].is_none() {
            owners[task] = Some(worker);
            return true;
        }
    }
    for &task in &choices[worker] {
        let previous = owners[task].expect("all choices occupied");
        if place(previous, choices, owners, seen) {
            owners[task] = Some(worker);
            return true;
        }
    }
    false
}
