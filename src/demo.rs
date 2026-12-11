//! The scheduler never executes a plan. This separate, closed set of sample
//! handlers uses only built-in data and returns immutable in-memory artifacts.

use multiplayer_agents::{Command, Event, Frame, Outcome, Plan, Room, Ticket};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};
use std::{fs, io::Write, sync::mpsc, thread, time::Duration};

const DOCS: [(&str, &str); 3] = [
    ("agents", "Agents advertise capabilities and accept work."),
    ("leases", "Leases expire when agents stop responding."),
    ("tasks", "Tasks wait for results from their dependencies."),
];

type Pages = BTreeMap<String, String>;
type Index = BTreeMap<String, BTreeSet<String>>;
type Store = BTreeMap<String, Artifact>;

#[derive(Clone, Debug)]
enum Artifact {
    Pages(Pages),
    Navigation(Vec<String>),
    Search(Index),
    Links(Pages, Vec<String>),
    Coverage(Pages, Index),
    Package(Site),
}

#[derive(Clone, Debug, Serialize)]
struct Site {
    pages: Pages,
    navigation: Vec<String>,
    search: Index,
}

fn work(task: &str, inputs: Store) -> Result<Artifact, &'static str> {
    use Artifact::*;
    match task {
        "pages" => Ok(Pages(
            DOCS.iter()
                .map(|(slug, body)| (slug.to_string(), body.to_string()))
                .collect(),
        )),
        "navigation" => Ok(Navigation(
            DOCS.iter().map(|(slug, _)| slug.to_string()).collect(),
        )),
        "search" => {
            let mut index = Index::new();
            for (slug, body) in DOCS {
                for word in body.split_ascii_whitespace() {
                    let term = word.trim_end_matches('.').to_ascii_lowercase();
                    index.entry(term).or_default().insert(slug.to_string());
                }
            }
            Ok(Search(index))
        }
        "links" => {
            let (Some(Pages(pages)), Some(Navigation(nav))) =
                (inputs.get("pages"), inputs.get("navigation"))
            else {
                return Err("missing navigation inputs");
            };
            if !pages.keys().eq(nav.iter()) {
                return Err("missing or dangling link");
            }
            Ok(Links(pages.clone(), nav.clone()))
        }
        "coverage" => {
            let (Some(Pages(pages)), Some(Search(index))) =
                (inputs.get("pages"), inputs.get("search"))
            else {
                return Err("missing search inputs");
            };
            let covered: BTreeSet<_> = index.values().flatten().collect();
            if !pages.keys().eq(covered) {
                return Err("incomplete search coverage");
            }
            Ok(Coverage(pages.clone(), index.clone()))
        }
        "package" => {
            let (Some(Links(pages, nav)), Some(Coverage(checked, index))) =
                (inputs.get("links"), inputs.get("coverage"))
            else {
                return Err("missing audit results");
            };
            if pages != checked {
                return Err("different page revisions");
            }
            Ok(Package(Site {
                pages: pages.clone(),
                navigation: nav.clone(),
                search: index.clone(),
            }))
        }
        _ => Err("unknown demo task"),
    }
}

fn display(frame: &Frame) {
    use Event::*;
    let text = match &frame.event {
        Started { agents, tasks, .. } => {
            let developers: BTreeSet<_> = agents.iter().map(|a| &a.developer).collect();
            format!(
                "{} developers · {} agents · {} tasks · simulated disconnect",
                developers.len(),
                agents.len(),
                tasks.len()
            )
        }
        Assigned { ticket: t, .. } => {
            format!("{:<10} → {}  (attempt {})", t.agent, t.task, t.attempt)
        }
        Completed { ticket: t, .. } => format!("{:<10} ✓ {}", t.agent, t.task),
        Expired { ticket: t } => format!("{:<10} × {} lease expired", t.agent, t.task),
        Rejected { reason } => format!("discarded late reply · {reason}"),
        Finished { outcome } => format!("Finished · {outcome:?}"),
        _ => format!("{:?}", frame.event),
    };
    println!("{:02}  {text}", frame.seq);
}

fn complete(t: Ticket, result: String) -> Command {
    Command::Complete {
        agent: t.agent,
        task: t.task,
        attempt: t.attempt,
        result,
    }
}

pub fn run(args: &[String]) -> Result<(), String> {
    let (mut jsonl, mut output) = (false, None);
    let mut flags = args.iter();
    while let Some(flag) = flags.next() {
        match flag.as_str() {
            "--jsonl" => jsonl = true,
            "--output" => output = Some(flags.next().ok_or("missing output file")?),
            _ => return Err(super::HELP.into()),
        }
    }

    let plan: Plan =
        serde_json::from_str(include_str!("../examples/site.json")).map_err(|e| e.to_string())?;
    let (mut room, mut frames) = Room::start(plan)?;
    let (tx, rx) = mpsc::channel();
    let mut pending = 0;
    let mut delayed = None;
    let mut store = Store::new();
    let mut now = Duration::ZERO;

    loop {
        for frame in frames {
            if jsonl {
                super::send(&frame)?;
            } else {
                display(&frame);
            }
            if let Event::Assigned { ticket, inputs } = frame.event {
                let artifacts = inputs
                    .into_iter()
                    .map(|(task, key)| (task, store[&key].clone()))
                    .collect();
                let tx = tx.clone();
                pending += 1;
                thread::spawn(move || {
                    let result = work(&ticket.task, artifacts);
                    let _ = tx.send((ticket, result));
                });
            }
        }
        if room.outcome().is_some() {
            break;
        }
        // Hold one real reply past a virtual deadline. No sleeps, network or
        // scheduling assumptions about the order in which the threads finish.
        if pending == 0 {
            let late = delayed.take().ok_or("demo stalled")?;
            now = room.deadline().ok_or("missing deadline")?;
            frames = room.step(now, None);
            frames.extend(room.step(now, Some(late)));
            continue;
        }
        let (ticket, result) = rx
            .recv_timeout(Duration::from_secs(5))
            .map_err(|_| "worker timeout")?;
        pending -= 1;
        let artifact = result?;
        let key = format!("{}.v{}", ticket.task, ticket.attempt);
        if ticket.task == "pages" && ticket.attempt == 1 {
            delayed = Some(complete(ticket, key));
            frames = vec![];
            continue;
        }
        frames = room.step(now, Some(complete(ticket, key.clone())));
        if frames
            .iter()
            .any(|frame| matches!(frame.event, Event::Completed { .. }))
        {
            store.insert(key, artifact);
        }
    }
    if room.outcome() != Some(Outcome::Success) {
        return Err("site build failed".into());
    }
    let Some(Artifact::Package(site)) = store.get("package.v1") else {
        return Err("missing package".into());
    };
    if let Some(path) = output {
        let mut file =
            fs::File::create_new(path).map_err(|e| format!("cannot create output: {e}"))?;
        serde_json::to_writer_pretty(&mut file, site).map_err(|e| e.to_string())?;
        writeln!(file).map_err(|e| e.to_string())?;
    }
    Ok(())
}
