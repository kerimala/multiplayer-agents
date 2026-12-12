mod room;
mod server;
mod storage;
use room::{Result, require};
use std::{
    env,
    io::{Read, Write},
    net::{IpAddr, TcpStream},
    path::PathBuf,
    time::Duration,
};
use tokio::net::TcpListener;

fn check_health(port: u16) -> Result<()> {
    let mut stream =
        TcpStream::connect_timeout(&([127, 0, 0, 1], port).into(), Duration::from_secs(2))
            .map_err(|_| 500u16)?;
    stream
        .set_read_timeout(Some(Duration::from_secs(3)))
        .map_err(|_| 500u16)?;
    stream
        .write_all(b"GET /healthz HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n")
        .map_err(|_| 500u16)?;
    let mut response = String::new();
    stream.read_to_string(&mut response).map_err(|_| 500u16)?;
    require(response.starts_with("HTTP/1.1 200 "), 500)
}
fn config(base: &str, admin: &str, hosted: bool, ip: IpAddr) -> Result<()> {
    require(hosted || ip.is_loopback(), 400)?;
    if hosted {
        let url = url::Url::parse(base).map_err(|_| 400u16)?;
        require(
            url.scheme() == "https" && url.origin().ascii_serialization() == base,
            400,
        )?;
        require(
            (32..=128).contains(&admin.len())
                && admin
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_')),
            400,
        )?;
    } else {
        require(base.is_empty(), 400)?;
    }
    Ok(())
}

#[tokio::main(worker_threads = 2)]
async fn main() {
    if run().await.is_err() {
        eprintln!(
            "Relay operation failed. Check host settings, binary arguments, the private data directory, active writer and snapshot integrity."
        );
        std::process::exit(1)
    }
}
async fn run() -> Result<()> {
    let cmd = env::args().nth(1).unwrap_or_else(|| "serve".into());
    if cmd == "--version" {
        println!("{}", env!("CARGO_PKG_VERSION"));
        return Ok(());
    }
    let port = env::var("PORT")
        .unwrap_or_else(|_| "8787".into())
        .parse()
        .map_err(|_| 400u16)?;
    if cmd == "health" {
        return check_health(port);
    }
    let hosted = match env::var("MP_SELF_HOSTED").as_deref() {
        Ok("1") => true,
        Err(_) => false,
        _ => return Err(400),
    };
    let dir = match env::var("DATA_DIR") {
        Ok(s) if !s.is_empty() => PathBuf::from(s),
        _ if !hosted => env::home_dir()
            .ok_or(400u16)?
            .join(".multiplayer-agents/rooms-v2"),
        _ => return Err(400),
    };
    if cmd == "verify" {
        return storage::snapshot(&cmd, &dir);
    }
    if cmd == "backup" || cmd == "restore" {
        let _lock = storage::lock(&dir)?;
        return storage::snapshot(&cmd, &dir);
    }
    require(cmd == "serve", 400)?;
    let ip = env::var("HOST")
        .unwrap_or_else(|_| "127.0.0.1".into())
        .parse::<IpAddr>()
        .map_err(|_| 400u16)?;
    let mut base = env::var("BASE_URL").unwrap_or_default();
    let admin = env::var("MP_ADMIN_KEY").unwrap_or_default();
    config(&base, &admin, hosted, ip)?;
    let _lock = storage::lock(&dir)?;
    let socket = TcpListener::bind((ip, port)).await.map_err(|_| 500u16)?;
    let addr = socket.local_addr().map_err(|_| 500u16)?;
    if base.is_empty() {
        base = format!("http://{addr}");
    }
    let app = server::app(dir, base, admin, hosted);
    println!("Relay listening on {addr}");
    axum::serve(socket, app).await.map_err(|_| 500)
}

#[test]
fn private_host_contract() {
    let public = "0.0.0.0".parse().unwrap();
    let key = "x".repeat(48);
    let base = "https://rooms.example.org";
    assert!(config(base, &key, true, public).is_ok());
    assert!(config(base, "", true, public).is_err());
    assert!(config("", "", false, public).is_err());
    for wrong in [
        "",
        "http://example.org",
        "https://example.org/room",
        "https://who@rooms.example.org",
        "https://example.org?x=1",
    ] {
        assert!(config(wrong, &key, true, public).is_err());
    }
}
