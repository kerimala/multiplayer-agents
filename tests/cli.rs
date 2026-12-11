use serde_json::{Value, json};
use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::process::{Command, Stdio};

fn binary() -> Command {
    Command::new(env!("CARGO_BIN_EXE_multiplayer"))
}

fn events(out: &[u8]) -> Vec<Value> {
    out.lines()
        .map(|line| serde_json::from_str(&line.unwrap()).unwrap())
        .collect()
}

#[test]
fn demo_retries_once_and_both_audits_use_the_winning_pages() {
    let dir = std::env::temp_dir().join(format!("multiplayer-{}", std::process::id()));
    fs::create_dir(&dir).unwrap();
    let path = dir.join("site.json");
    let run = || {
        binary()
            .args(["demo", "--jsonl", "--output"])
            .arg(&path)
            .output()
            .unwrap()
    };
    let output = run();
    assert!(output.status.success());
    let stream = events(&output.stdout);
    assert_eq!(stream.last().unwrap()["outcome"], "success");
    for (i, e) in stream.iter().enumerate() {
        assert_eq!(e["seq"], i + 1);
        assert_eq!(e["v"], 1);
    }
    assert_eq!(stream.iter().filter(|e| e["event"] == "expired").count(), 1);
    assert_eq!(
        stream
            .iter()
            .filter(|e| e["reason"] == "stale_attempt")
            .count(),
        1
    );
    assert_eq!(
        stream.iter().filter(|e| e["event"] == "completed").count(),
        6
    );
    assert_eq!(
        stream
            .iter()
            .filter(|e| e["inputs"]["pages"] == "pages.v2")
            .count(),
        2
    );
    let bytes = fs::read(&path).unwrap();
    let site: Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(site["navigation"], json!(["agents", "leases", "tasks"]));
    assert_eq!(site["search"]["agents"], json!(["agents", "leases"]));
    assert_eq!(site["pages"].as_object().unwrap().len(), 3);
    assert!(!run().status.success());
    assert_eq!(fs::read(&path).unwrap(), bytes);
    fs::remove_file(path).unwrap();
    fs::remove_dir(dir).unwrap();
}

fn run_with(input: &[u8]) -> std::process::Output {
    let mut child = binary()
        .args(["run", "examples/site.json"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child.stdin.take().unwrap().write_all(input).unwrap();
    child.wait_with_output().unwrap()
}

#[test]
fn malformed_commands_fail_closed_with_no_input_echo() {
    let input = br#"{"op":"pause","unexpected":"PRIVATE"}
{"op":"stop","unexpected":true}
{"op":"resume","task":"PRIVATE"}
{"op":"complete","task":"pages","agent":"atlas","attempt":1,"result":"PRIVATE","extra":0}
{"op":"online","agent":"atlas","agent":"nova"}
{"op":"launch","command":"PRIVATE"}
not json
{"op":"stop"}
"#;
    let out = run_with(input);
    let stream = events(&out.stdout);
    assert_eq!(
        stream
            .iter()
            .filter(|e| e["reason"] == "invalid_command")
            .count(),
        7
    );
    assert_eq!(stream.last().unwrap()["outcome"], "stopped");
    assert!(!String::from_utf8_lossy(&out.stdout).contains("PRIVATE"));
    assert!(!String::from_utf8_lossy(&out.stderr).contains("PRIVATE"));
}

#[test]
fn eof_and_oversized_input_stop_unfinished_runs() {
    for input in [vec![], vec![b'x'; 8193]] {
        let out = run_with(&input);
        assert!(!out.status.success());
        assert_eq!(events(&out.stdout).last().unwrap()["outcome"], "stopped");
    }
}

#[test]
fn deadlines_wake_the_process_without_an_input_message() {
    // Keep stdin open but silent. A blocking read loop would emit no expiry.
    let mut child = binary()
        .args(["run", "examples/site.json"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let stdout = child.stdout.take().unwrap();
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        for line in BufReader::new(stdout).lines() {
            if tx
                .send(serde_json::from_str::<Value>(&line.unwrap()).unwrap())
                .is_err()
            {
                break;
            }
        }
    });
    let mut expired = 0;
    while let Ok(event) = rx.recv_timeout(std::time::Duration::from_secs(8)) {
        if event["event"] == "expired" {
            expired += 1;
        }
        if expired == 3 {
            break;
        }
    }
    drop(child.stdin.take());
    child.wait().unwrap();
    assert_eq!(expired, 3);
}

#[test]
fn trusted_host_drives_a_run_to_completion() {
    let out = run_with(include_bytes!("../examples/commands.jsonl"));
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    let stream = events(&out.stdout);
    assert!(stream.iter().all(|e| e["event"] != "rejected"));
    assert_eq!(stream.last().unwrap()["outcome"], "success");
}
