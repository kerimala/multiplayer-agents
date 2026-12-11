//! One trusted writer drives the actual CLI. Workers only receive typed local
//! jobs through channels. No worker gets a process handle, command or path.
use serde_json::{Value, json};
use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{self, Receiver, Sender};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

const LIMIT: Duration = Duration::from_secs(12);
const MAX_JOBS: usize = 2;

struct Job {
    release: Sender<()>,
    handle: JoinHandle<Option<Value>>,
}

// This mapping is local policy. An assignment alone cannot authorize an action.
fn route(frame: &Value) -> Result<Value, &'static str> {
    let (agent, task, attempt) = (
        frame["agent"].as_str(),
        frame["task"].as_str(),
        frame["attempt"].as_u64(),
    );
    if frame["event"] != "assigned" || frame["v"] != 1 {
        return Err("unexpected frame");
    }
    let result = match (agent, task, attempt) {
        (Some("atlas"), Some("pages"), Some(1)) if frame["inputs"] == json!({}) => "pages.v1",
        (Some("nova"), Some("pages"), Some(2)) if frame["inputs"] == json!({}) => "pages.v2",
        (Some("iris"), Some("index"), Some(1))
            if frame["inputs"] == json!({"pages":"pages.v2"}) =>
        {
            "index.v1"
        }
        _ => return Err("worker, task, input or attempt outside policy"),
    };
    Ok(json!({"op":"complete","task":task,"agent":agent,"attempt":attempt,"result":result}))
}

struct Host {
    child: Child,
    input: Option<ChildStdin>,
    frames: Receiver<String>,
    reader: Option<JoinHandle<()>>,
    jobs: Vec<Job>,
    until: Instant,
    trace: String,
}

impl Host {
    fn new() -> Self {
        let mut child = Command::new(env!("CARGO_BIN_EXE_multiplayer"))
            .args(["run", "examples/handoff.json"])
            .env_clear()
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let input = child.stdin.take();
        let stdout = child.stdout.take().unwrap();
        let (tx, frames) = mpsc::channel();
        let reader = thread::spawn(move || {
            for line in BufReader::new(stdout).lines() {
                if tx.send(line.unwrap()).is_err() {
                    break;
                }
            }
        });
        let mut host = Self {
            child,
            input,
            frames,
            reader: Some(reader),
            jobs: vec![],
            until: Instant::now() + LIMIT,
            trace: String::new(),
        };
        let start = host.frame("started");
        assert_eq!(start["agents"].as_array().unwrap().len(), 3);
        host
    }

    fn remaining(&self) -> Duration {
        self.until.saturating_duration_since(Instant::now())
    }

    fn frame(&mut self, expected: &str) -> Value {
        let line = self
            .frames
            .recv_timeout(self.remaining())
            .expect("bounded host wait");
        let value: Value = serde_json::from_str(&line).unwrap();
        assert_eq!(value["event"], expected);
        self.trace.push_str(&line);
        self.trace.push('\n');
        value
    }

    fn start_job(&mut self) {
        assert!(self.input.is_some() && self.jobs.len() < MAX_JOBS);
        let reply = route(&self.frame("assigned")).unwrap();
        let (release, start) = mpsc::channel();
        let timeout = self.remaining();
        let handle = thread::spawn(move || start.recv_timeout(timeout).ok().map(|()| reply));
        self.jobs.push(Job { release, handle });
    }

    fn deliver(&mut self, i: usize) {
        let job = self.jobs.remove(i);
        job.release.send(()).unwrap();
        let reply = job.handle.join().unwrap().unwrap();
        writeln!(self.input.as_mut().expect("writer closed"), "{reply}").unwrap();
    }

    fn cancel(&mut self) {
        for Job { release, handle } in self.jobs.drain(..) {
            drop(release);
            assert!(handle.join().unwrap().is_none());
        }
    }

    fn stop(&mut self) {
        let mut writer = self.input.take().unwrap();
        writeln!(writer, "{}", json!({"op":"stop"})).unwrap();
        drop(writer);
        self.cancel();
    }

    fn finish(&mut self, outcome: &str) {
        assert_eq!(self.frame("finished")["outcome"], outcome);
        self.input.take();
        assert!(self.jobs.is_empty());
        assert!(matches!(
            self.frames.recv_timeout(self.remaining()),
            Err(mpsc::RecvTimeoutError::Disconnected)
        ));
        self.reader.take().unwrap().join().unwrap();
        loop {
            if let Some(status) = self.child.try_wait().unwrap() {
                assert_eq!(status.success(), outcome == "success");
                break;
            }
            assert!(!self.remaining().is_zero(), "host did not exit");
            thread::sleep(Duration::from_millis(5));
        }
    }

    fn record(&self, name: &str) {
        let output = std::path::Path::new("target/handoff");
        std::fs::create_dir_all(output).unwrap();
        std::fs::write(output.join(name), &self.trace).unwrap();
    }
}

impl Drop for Host {
    fn drop(&mut self) {
        self.input.take();
        self.cancel();
        let _ = self.child.kill();
        let _ = self.child.wait();
        if let Some(reader) = self.reader.take() {
            let _ = reader.join();
        }
    }
}

#[test]
fn replacement_wins_before_late_reply_and_only_its_reference_flows_downstream() {
    let mut host = Host::new();
    host.start_job();
    assert_eq!(host.frame("expired")["agent"], "atlas");
    host.start_job();
    host.deliver(1);
    assert_eq!(host.frame("completed")["result"], "pages.v2");
    host.start_job();
    host.deliver(0);
    assert_eq!(host.frame("rejected")["reason"], "stale_attempt");
    host.deliver(0);
    assert_eq!(host.frame("completed")["result"], "index.v1");
    host.finish("success");
    host.record("recovery.jsonl");
}

#[test]
fn stop_releases_pending_work_and_closes_the_only_writer() {
    let mut host = Host::new();
    host.start_job();
    host.stop();
    assert!(host.input.is_none() && host.jobs.is_empty());
    host.finish("stopped");
    host.record("stop.jsonl");
}

#[test]
fn all_qualified_workers_offline_ends_with_a_bounded_wait() {
    let mut host = Host::new();
    for agent in ["atlas", "nova"] {
        host.start_job();
        assert_eq!(host.frame("expired")["agent"], agent);
    }
    assert!(matches!(
        host.frames.recv_timeout(Duration::from_millis(100)),
        Err(mpsc::RecvTimeoutError::Timeout)
    ));
    host.stop();
    host.finish("stopped");
}

#[test]
fn unknown_workers_wrong_capabilities_and_stale_inputs_never_run() {
    let good = json!({"event":"assigned","v":1,"agent":"iris","task":"index","attempt":1,"inputs":{"pages":"pages.v2"}});
    assert!(route(&good).is_ok());
    for (field, val) in [
        ("agent", json!("unknown")),
        ("task", json!("pages")),
        ("attempt", json!(2)),
        ("inputs", json!({"pages":"pages.v1"})),
    ] {
        let mut invalid = good.clone();
        invalid[field] = val;
        assert!(route(&invalid).is_err());
    }
}
