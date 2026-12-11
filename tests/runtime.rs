use multiplayer_agents::{Agent, Command, Event, Frame, Outcome, Plan, Room, Task};
use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::time::Duration;

const ZERO: Duration = Duration::ZERO;

fn sample() -> Plan {
    serde_json::from_str(include_str!("../examples/site.json")).unwrap()
}

fn small() -> Plan {
    serde_json::from_str(
        r#"{
        "lease_ms":1000,
        "agents":[
            {"id":"atlas","developer":"dev-a","capabilities":["build"]},
            {"id":"nova","developer":"dev-b","capabilities":["build"]}
        ],
        "tasks":[
            {"id":"pages","requires":"build"},
            {"id":"index","requires":"build","needs":["pages"]}
        ]
    }"#,
    )
    .unwrap()
}

fn complete(task: &str, agent: &str, attempt: u32, result: &str) -> Command {
    Command::Complete {
        task: task.into(),
        agent: agent.into(),
        attempt,
        result: result.into(),
    }
}

fn assignments(frames: &[Frame]) -> BTreeMap<&str, &str> {
    frames
        .iter()
        .filter_map(|f| match &f.event {
            Event::Assigned { ticket, .. } => Some((ticket.task.as_str(), ticket.agent.as_str())),
            _ => None,
        })
        .collect()
}

#[test]
fn public_fixture_is_an_exact_replay() {
    let (mut room, mut frames) = Room::start(small()).unwrap();
    let now = Duration::from_secs(1);
    frames.extend(room.step(now, None));
    frames.extend(room.step(now, Some(complete("pages", "atlas", 1, "pages.v1"))));
    frames.extend(room.step(now, Some(complete("pages", "nova", 2, "pages.v2"))));
    frames.extend(room.step(now, Some(complete("index", "nova", 1, "index.v1"))));
    let expected: Vec<serde_json::Value> = include_str!("../docs/fixtures/events.jsonl")
        .lines()
        .map(|s| serde_json::from_str(s).unwrap())
        .collect();
    assert_eq!(
        serde_json::to_value(frames).unwrap(),
        serde_json::json!(expected)
    );
}

#[test]
fn late_wrong_duplicate_and_invalid_replies_cannot_publish() {
    let (mut room, _) = Room::start(small()).unwrap();
    for reply in [
        complete("pages", "nova", 1, "bad"),
        complete("pages", "atlas", 2, "bad"),
        complete("pages", "atlas", 1, "../file"),
        complete("index", "nova", 1, "bad"),
        complete("unknown", "atlas", 1, "bad"),
    ] {
        let batch = room.step(ZERO, Some(reply));
        assert!(matches!(
            batch.as_slice(),
            [Frame {
                event: Event::Rejected { .. },
                ..
            }]
        ));
    }
    let frames = room.step(ZERO, Some(complete("pages", "atlas", 1, "accepted")));
    assert!(matches!(&frames[1].event,Event::Assigned{inputs,..} if inputs["pages"]=="accepted"));
    let dup = room.step(ZERO, Some(complete("pages", "atlas", 1, "replacement")));
    assert!(matches!(
        dup[0].event,
        Event::Rejected {
            reason: "stale_attempt"
        }
    ));
    assert_eq!(dup.len(), 1);
}

#[test]
fn expiry_wins_at_deadline_even_without_a_timer_tick() {
    let (mut room, _) = Room::start(small()).unwrap();
    let batch = room.step(
        Duration::from_secs(1),
        Some(complete("pages", "atlas", 1, "late")),
    );
    assert!(matches!(batch[0].event, Event::Expired { .. }));
    assert!(matches!(batch[1].event, Event::Rejected { .. }));
    assert_eq!(assignments(&batch)["pages"], "nova");
}

#[test]
fn an_offline_worker_must_rejoin_and_cannot_reuse_a_ticket() {
    let mut plan = small();
    plan.agents.truncate(1);
    let (mut room, _) = Room::start(plan).unwrap();
    let now = Duration::from_secs(1);
    assert_eq!(room.step(now, None).len(), 1);
    assert_eq!(room.deadline(), None);
    let batch = room.step(
        now,
        Some(Command::Online {
            agent: "atlas".into(),
        }),
    );
    assert!(matches!(&batch[1].event,Event::Assigned{ticket,..} if ticket.attempt==2));
    let batch = room.step(now, Some(complete("pages", "atlas", 1, "old")));
    assert!(matches!(batch[0].event, Event::Rejected { .. }));
    assert_eq!(room.deadline(), Some(Duration::from_secs(2)));
}

#[test]
fn pause_drains_existing_work_and_stop_is_terminal() {
    let (mut room, _) = Room::start(small()).unwrap();
    room.step(ZERO, Some(Command::Pause {}));
    let batch = room.step(ZERO, Some(complete("pages", "atlas", 1, "ok")));
    assert!(assignments(&batch).is_empty());
    assert_eq!(room.deadline(), None);
    let batch = room.step(ZERO, Some(Command::Resume {}));
    assert_eq!(assignments(&batch)["index"], "atlas");
    room.step(ZERO, Some(Command::Stop {}));
    assert_eq!(room.outcome(), Some(Outcome::Stopped));
    assert_eq!(room.deadline(), None);
    assert!(
        room.step(ZERO, Some(complete("index", "atlas", 1, "late")))
            .is_empty()
    );
}

#[test]
fn deadlines_still_apply_during_pause() {
    let (mut room, _) = Room::start(small()).unwrap();
    room.step(ZERO, Some(Command::Pause {}));
    let batch = room.step(Duration::from_secs(1), None);
    assert!(matches!(
        batch.as_slice(),
        [Frame {
            event: Event::Expired { .. },
            ..
        }]
    ));
    let batch = room.step(Duration::from_secs(1), Some(Command::Resume {}));
    assert_eq!(assignments(&batch)["pages"], "nova");
}

#[test]
fn exhaustion_ends_the_entire_run() {
    let mut plan = sample();
    plan.max_attempts = 2;
    let (mut room, _) = Room::start(plan).unwrap();
    for attempt in 1..=2 {
        room.step(
            ZERO,
            Some(Command::Fail {
                task: "pages".into(),
                agent: "atlas".into(),
                attempt,
            }),
        );
    }
    assert_eq!(room.outcome(), Some(Outcome::Exhausted));
    assert!(
        room.step(ZERO, Some(complete("navigation", "nova", 1, "late")))
            .is_empty()
    );
}

#[test]
fn rejects_broken_graphs_before_any_assignment() {
    let invalid: [fn(&mut Plan); 10] = [
        |p| p.tasks[0].needs.push("index".into()),
        |p| p.tasks[0].needs.push("absent".into()),
        |p| p.tasks[1].needs.push("pages".into()),
        |p| p.tasks[1].id = "pages".into(),
        |p| p.agents[1].id = "atlas".into(),
        |p| p.agents[0].developer = "bad\nname".into(),
        |p| p.agents[0].capabilities.push("build".into()),
        |p| p.tasks[0].requires = "absent".into(),
        |p| p.lease_ms = 0,
        |p| p.max_attempts = 0,
    ];
    for change in invalid {
        let mut plan = small();
        change(&mut plan);
        assert!(Room::start(plan).is_err());
    }
    let mut reversed = small();
    reversed.tasks.reverse();
    let (_, batch) = Room::start(reversed).unwrap();
    assert_eq!(assignments(&batch)["pages"], "atlas");
}

#[test]
fn all_three_by_three_capability_graphs_match_the_brute_force_optimum() {
    // All 512 possible graphs, with a harmless unused skill for isolated agents.
    for mask in 0..512_u32 {
        let edge = |agent: usize, task: usize| mask & (1_u32 << (agent * 3 + task)) != 0;
        let mut plan = small();
        plan.agents = (0..3)
            .map(|a| Agent {
                id: format!("a{a}"),
                developer: format!("d{a}"),
                capabilities: (0..3)
                    .filter(|&t| edge(a, t))
                    .map(|t| format!("c{t}"))
                    .chain(std::iter::once("other".to_string()))
                    .collect(),
            })
            .collect();
        plan.tasks = (0..3)
            .map(|t| Task {
                id: format!("t{t}"),
                requires: format!("c{t}"),
                needs: vec![],
            })
            .collect();
        if (0..3).any(|t| !(0..3).any(|a| edge(a, t))) {
            assert!(Room::start(plan).is_err());
            continue;
        }
        let (_, batch) = Room::start(plan).unwrap();
        let actual = assignments(&batch);
        // All permutations of three distinct tasks. Ignore unmatched edges.
        let optimum = [
            [0, 1, 2],
            [0, 2, 1],
            [1, 0, 2],
            [1, 2, 0],
            [2, 0, 1],
            [2, 1, 0],
        ]
        .into_iter()
        .map(|p| p.iter().enumerate().filter(|&(a, &t)| edge(a, t)).count())
        .max()
        .unwrap();
        assert_eq!(actual.len(), optimum, "mask {mask}");
        assert_eq!(actual.values().collect::<BTreeSet<_>>().len(), optimum);
        for (t, a) in actual {
            assert!(edge(a[1..].parse().unwrap(), t[1..].parse().unwrap()));
        }
    }
}

#[test]
fn full_room_completes_without_duplicate_ownership_or_missed_wakeups() {
    let mut plan = small();
    plan.agents = (0..256)
        .map(|i| Agent {
            id: format!("agent{i}"),
            developer: format!("dev{}", i % 128),
            capabilities: vec!["build".into()],
        })
        .collect();
    plan.tasks = (0..1024)
        .map(|i| Task {
            id: format!("task{i}"),
            requires: "build".into(),
            needs: if i < 256 {
                vec![]
            } else {
                vec![format!("task{}", i - 256)]
            },
        })
        .collect();
    let (mut room, frames) = Room::start(plan).unwrap();
    assert_eq!(assignments(&frames).len(), 256);
    let mut queue = VecDeque::from(frames);
    let mut active = BTreeSet::new();
    let mut done = BTreeSet::new();
    let mut seq = 0;
    while let Some(frame) = queue.pop_front() {
        seq += 1;
        assert_eq!(frame.seq, seq);
        match frame.event {
            Event::Assigned { ticket, inputs } => {
                assert!(active.insert(ticket.agent.clone()));
                assert!(inputs.keys().all(|dep| done.contains(dep)));
                queue.extend(room.step(
                    ZERO,
                    Some(complete(
                        &ticket.task,
                        &ticket.agent,
                        ticket.attempt,
                        &ticket.task,
                    )),
                ));
            }
            Event::Completed { ticket, .. } => {
                assert!(active.remove(&ticket.agent));
                assert!(done.insert(ticket.task));
            }
            _ => {}
        }
    }
    assert_eq!(room.outcome(), Some(Outcome::Success));
    assert_eq!(done.len(), 1024);
    assert!(active.is_empty());
}
