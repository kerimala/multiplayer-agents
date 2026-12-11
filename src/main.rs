mod demo;

use multiplayer_agents::{Command, Frame, Outcome, Plan, Room};
use std::io::{self, BufRead, Read, Write};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::time::Instant;
use std::{env, fs, process::ExitCode, thread};

const HELP: &str = "multiplayer · local agent coordination

  multiplayer demo [--jsonl] [--output FILE]   Build and verify a sample site
  multiplayer check PLAN                       Validate a JSON task graph
  multiplayer run PLAN                         Local host over stdin/stdout (JSONL)

The demo uses local Rust workers and a simulated disconnect. No model or network access.
Run accepts commands from one trusted host. Closing stdin stops an unfinished room.";

fn load(path: &str) -> Result<Plan, String> {
    const LIMIT: u64 = 1 << 20;
    let mut bytes = vec![];
    fs::File::open(path)
        .and_then(|f| f.take(LIMIT + 1).read_to_end(&mut bytes))
        .map_err(|e| format!("cannot read plan: {e}"))?;
    if bytes.len() as u64 > LIMIT {
        return Err("plan exceeds 1 MiB".into());
    }
    let plan: Plan = serde_json::from_slice(&bytes)
        .map_err(|e| format!("invalid plan near line {}, column {}", e.line(), e.column()))?;
    plan.validate()?;
    Ok(plan)
}

fn send(frame: &Frame) -> Result<(), String> {
    let mut out = io::stdout().lock();
    serde_json::to_writer(&mut out, frame).map_err(|e| e.to_string())?;
    writeln!(out)
        .and_then(|_| out.flush())
        .map_err(|e| e.to_string())
}

fn read_commands(tx: mpsc::SyncSender<Result<Command, &'static str>>) {
    let mut input = io::stdin().lock();
    let mut buf = vec![];
    loop {
        buf.clear();
        let command = match input.by_ref().take(8193).read_until(b'\n', &mut buf) {
            Ok(0) => break,
            Ok(n) if n > 8192 => Err("command exceeds 8 KiB"),
            Ok(_) => Ok(serde_json::from_slice(&buf).unwrap_or(Command::Invalid)),
            Err(_) => Err("cannot read command"),
        };
        let failed = command.is_err();
        if tx.send(command).is_err() || failed {
            break;
        }
    }
}

fn run(plan: Plan) -> Result<(), String> {
    let (tx, rx) = mpsc::sync_channel(32);
    thread::spawn(move || read_commands(tx));
    let clock = Instant::now();
    let (mut room, mut frames) = Room::start(plan)?;
    loop {
        for frame in &frames {
            send(frame)?;
        }
        if let Some(outcome) = room.outcome() {
            return match outcome {
                Outcome::Success => Ok(()),
                Outcome::Stopped => Err("run stopped".into()),
                Outcome::Exhausted => Err("attempt limit reached".into()),
            };
        }
        let next = match room.deadline() {
            Some(deadline) => rx.recv_timeout(deadline.saturating_sub(clock.elapsed())),
            None => rx.recv().map_err(|_| RecvTimeoutError::Disconnected),
        };
        let command = match next {
            Ok(Ok(command)) => Some(command),
            Ok(Err(message)) => {
                for frame in room.step(clock.elapsed(), Some(Command::Stop {})) {
                    send(&frame)?;
                }
                return Err(message.into());
            }
            Err(RecvTimeoutError::Timeout) => None,
            Err(RecvTimeoutError::Disconnected) => Some(Command::Stop {}),
        };
        frames = room.step(clock.elapsed(), command);
    }
}

fn cli() -> Result<(), String> {
    let args: Vec<_> = env::args().skip(1).collect();
    match args.first().map(String::as_str) {
        None | Some("--help" | "-h") => {
            println!("{HELP}");
            Ok(())
        }
        Some("--version") => {
            println!("multiplayer {}", env!("CARGO_PKG_VERSION"));
            Ok(())
        }
        Some("demo") => demo::run(&args[1..]),
        Some("check") if args.len() == 2 => {
            let plan = load(&args[1])?;
            println!(
                "Valid plan · {} agents · {} tasks",
                plan.agents.len(),
                plan.tasks.len()
            );
            Ok(())
        }
        Some("run") if args.len() == 2 => run(load(&args[1])?),
        _ => Err(HELP.into()),
    }
}

fn main() -> ExitCode {
    match cli() {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            eprintln!("multiplayer: {message}");
            ExitCode::FAILURE
        }
    }
}
