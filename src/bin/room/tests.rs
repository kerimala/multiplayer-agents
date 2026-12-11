use super::*;
use serde_json::Value;

fn create() -> Broker {
    let plan = serde_json::from_str(include_str!("../../../examples/room.json")).unwrap();
    Broker {
        session: Mutex::new(Session::new(plan, "r1".into()).unwrap()),
        started: Instant::now(),
        changes: Condvar::new(),
    }
}
fn ask(b: &Broker, who: &str, text: &str) -> Value {
    serde_json::from_str(&b.respond(who, text)).unwrap()
}

#[test]
fn actor_is_bound_to_the_key_and_cannot_control_other_agents() {
    let b = create();
    let digest = "a".repeat(64);
    let valid = format!("complete r1 fingerprint 1 {digest}");
    assert_eq!(ask(&b, "guest", "events")["reason"], "unknown_agent");
    assert_eq!(ask(&b, "supervisor", &valid)["reason"], "no_assignment");
    for invalid in [
        "stop",
        "pause",
        "online runtime",
        "id",
        "next agent",
        "complete",
        "complete r1 fingerprint 1 xyz",
    ] {
        assert_eq!(ask(&b, "runtime", invalid)["kind"], "error");
    }
    assert_eq!(
        ask(&b, "runtime", &valid.replace("r1", "old"))["reason"],
        "wrong_run"
    );
    assert_eq!(
        ask(&b, "runtime", &valid.replace(" 1 ", " 2 "))["reason"],
        "wrong_ticket"
    );
    assert_eq!(b.respond("runtime", "events").lines().count(), 2);
    assert_eq!(ask(&b, "runtime", &valid)["kind"], "accepted");
    assert_eq!(ask(&b, "runtime", &valid)["kind"], "error");
    assert_eq!(
        ask(
            &b,
            "supervisor",
            &format!("complete r1 check-replay 1 {}", "b".repeat(64))
        )["reason"],
        "recording_changed"
    );
    assert_eq!(
        ask(&b, "supervisor", "status")["assignment"]["task"],
        "check-replay"
    );
}

#[test]
fn simultaneous_reports_commit_once_and_wake_a_waiting_peer() {
    let b = Arc::new(create());
    let digest = "a".repeat(64);
    let wait = b.clone();
    let waiter = std::thread::spawn(move || ask(&wait, "supervisor", "next"));
    let handles: Vec<_> = (0..8)
        .map(|_| {
            let b = b.clone();
            let reply = format!("complete r1 fingerprint 1 {digest}");
            std::thread::spawn(move || ask(&b, "runtime", &reply))
        })
        .collect();
    let accepted = handles
        .into_iter()
        .map(|h| h.join().unwrap())
        .filter(|v| v["kind"] == "accepted")
        .count();
    assert_eq!(accepted, 1);
    let ticket = waiter.join().unwrap();
    assert_eq!(ticket["assignment"]["inputs"]["fingerprint"], digest);
    assert_eq!(
        ask(
            &b,
            "supervisor",
            &format!("complete r1 check-replay 1 {digest}")
        )["kind"],
        "accepted"
    );
    assert_eq!(ask(&b, "runtime", "next")["assignment"]["task"], "compare");
    assert_eq!(
        ask(&b, "runtime", &format!("complete r1 compare 1 {digest}"))["finished"],
        true
    );
    assert_eq!(ask(&b, "supervisor", "next")["outcome"], "success");
    let history = b.respond("runtime", "events");
    assert_eq!(history.lines().count(), 8);
    assert_eq!(history, b.respond("supervisor", "events"));
}

#[test]
fn expiry_is_terminal_and_does_not_replay() {
    let b = create();
    let mut state = b.session.lock().unwrap();
    let reply = state.request(Duration::from_secs(86400), "runtime", "next");
    let Response::Send(msg) = reply else {
        panic!("expected a terminal event")
    };
    let status: Value = serde_json::from_str(&msg).unwrap();
    assert_eq!(status["outcome"], "exhausted");
    assert!(status["assignment"].is_null());
}

#[test]
fn bridge_refuses_multiline_and_oversize_requests_before_connecting() {
    for (actor, request) in [
        ("runtime supervisor", "status"),
        ("runtime", "status\nsupervisor next"),
        ("runtime", ""),
        ("runtime", &"a".repeat(385)),
    ] {
        assert_eq!(
            bridge(actor, request, "missing").unwrap_err().to_string(),
            "invalid request"
        );
    }
}

#[test]
fn socket_roundtrip_keeps_one_request_per_connection() {
    let b = create();
    let (mut client, server) = UnixStream::pair().unwrap();
    client
        .write_all(b"runtime status\nsupervisor next\n")
        .unwrap();
    b.handle(server).unwrap();
    // The broker has already closed. Its buffered reply must still be read.
    let status: Value = serde_json::from_slice(&read_reply(client).unwrap()).unwrap();
    assert_eq!(status["agent"], "runtime");
    assert_eq!(status["assignment"]["task"], "fingerprint");
}

#[test]
fn bridge_requires_a_complete_bounded_reply() {
    assert!(read_reply(&b""[..]).is_err());
    assert!(read_reply(&b"truncated"[..]).is_err());
    let mut oversized = vec![b'x'; MAX_REPLY];
    oversized.push(b'\n');
    assert!(read_reply(&oversized[..]).is_err());
    assert_eq!(read_reply(&oversized[1..]).unwrap().len(), MAX_REPLY);
}
