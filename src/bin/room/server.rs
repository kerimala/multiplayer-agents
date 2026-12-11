#[path = "state.rs"]
mod state;

use multiplayer_agents::Plan;
use state::{Response, Session};
use std::env;
use std::fs::{self, File, Permissions};
use std::io::{self, BufRead, BufReader, Read, Write};
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::Path;
use std::sync::{Arc, Condvar, Mutex, mpsc};
use std::time::{Duration, Instant};

const SOCKET: &str = "/run/multiplayer-room/control.sock";
const WAIT: Duration = Duration::from_secs(30);
const MAX_REQUEST: usize = 384;
const MAX_CONNECTIONS: usize = 24;
type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

pub fn run() -> Result<()> {
    let args: Vec<_> = env::args().skip(1).collect();
    match args.as_slice() {
        [op, agent] if op == "-c" => bridge(agent, &env::var("SSH_ORIGINAL_COMMAND")?, SOCKET),
        [op, plan, path] if op == "serve" => serve(plan, path),
        _ => Err("expected serve PLAN SOCKET or an SSH forced command".into()),
    }
}

fn wire_safe(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|b| b.is_ascii_graphic() || b == b' ')
}

// This executable is the login shell. It never evaluates command text.
// The first field on the private socket always comes from authorized_keys.
fn bridge(actor: &str, request: &str, socket: &str) -> Result<()> {
    if !wire_safe(actor)
        || actor.contains(' ')
        || !wire_safe(request)
        || actor.len() + request.len() + 2 > MAX_REQUEST
    {
        return Err("invalid request".into());
    }
    let mut stream = UnixStream::connect(socket)?;
    stream.set_read_timeout(Some(WAIT + Duration::from_secs(5)))?;
    stream.set_write_timeout(Some(Duration::from_secs(3)))?;
    writeln!(stream, "{actor} {request}")?;
    stream.shutdown(std::net::Shutdown::Write)?;
    let mut reply = Vec::new();
    stream.take(2_097_153).read_to_end(&mut reply)?;
    if reply.len() > 2_097_152 || reply.last() != Some(&b'\n') {
        return Err("incomplete reply".into());
    }
    io::stdout().write_all(&reply)?;
    Ok(())
}

struct Broker {
    started: Instant,
    session: Mutex<Session>,
    changes: Condvar,
}

impl Broker {
    fn respond(&self, actor: &str, request: &str) -> String {
        let start = Instant::now();
        let mut state = self.session.lock().expect("room lock");
        loop {
            let before = state.len();
            let response = state.request(self.started.elapsed(), actor, request);
            if state.len() != before {
                self.changes.notify_all();
            }
            match response {
                Response::Send(msg) => return msg,
                Response::Wait(lease) => {
                    let wait = WAIT.saturating_sub(start.elapsed()).min(lease);
                    if wait.is_zero() {
                        return r#"{"kind":"idle"}"#.to_owned();
                    }
                    state = self.changes.wait_timeout(state, wait).expect("room lock").0;
                }
            }
        }
    }

    fn handle(&self, mut stream: UnixStream) -> Result<()> {
        stream.set_read_timeout(Some(Duration::from_secs(3)))?;
        stream.set_write_timeout(Some(Duration::from_secs(3)))?;
        let mut line = String::new();
        BufReader::new((&stream).take(MAX_REQUEST as u64)).read_line(&mut line)?;
        let line = line.strip_suffix('\n').ok_or("incomplete request")?;
        if !wire_safe(line) {
            return Err("invalid request".into());
        }
        let (actor, request) = line.split_once(' ').ok_or("missing request")?;
        let reply = self.respond(actor, request);
        writeln!(stream, "{}", reply.trim_end())?;
        Ok(())
    }
}

fn serve(plan: &str, socket: &str) -> Result<()> {
    if fs::metadata(plan)?.len() > 1_048_576 {
        return Err("plan too large".into());
    }
    let plan: Plan = serde_json::from_slice(&fs::read(plan)?)?;
    let mut nonce = [0u8; 16];
    File::open("/dev/urandom")?.read_exact(&mut nonce)?;
    let session = Session::new(plan, format!("{:032x}", u128::from_be_bytes(nonce)))?;
    let listener = UnixListener::bind(Path::new(socket))?;
    fs::set_permissions(socket, Permissions::from_mode(0o660))?;
    let broker = Arc::new(Broker {
        started: Instant::now(),
        session: Mutex::new(session),
        changes: Condvar::new(),
    });
    // A permit lives for the full request, including blocked reads and writes.
    let (release, permits) = mpsc::sync_channel(MAX_CONNECTIONS);
    for _ in 0..MAX_CONNECTIONS {
        release.send(())?;
    }
    for stream in listener.incoming() {
        let stream = stream?;
        if permits.try_recv().is_err() {
            continue;
        }
        let broker = broker.clone();
        let release = release.clone();
        std::thread::Builder::new().spawn(move || {
            let _ = broker.handle(stream);
            let _ = release.send(());
        })?;
    }
    Ok(())
}

#[cfg(test)]
#[path = "tests.rs"]
mod tests;
