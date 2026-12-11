//! Narrow transport for the shared replay pilot. The only network endpoint is sshd.
#[cfg(unix)]
#[path = "room/server.rs"]
mod server;

#[cfg(unix)]
fn main() -> std::process::ExitCode {
    match server::run() {
        Ok(()) => std::process::ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("multiplayer-room: {e}");
            std::process::ExitCode::FAILURE
        }
    }
}

#[cfg(not(unix))]
fn main() {
    eprintln!("The room host requires Unix. The Node client runs on Windows too.");
    std::process::exit(1);
}
