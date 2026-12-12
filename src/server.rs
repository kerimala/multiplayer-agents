use crate::{
    room::{self, Result, Room, random, require},
    storage,
};
use axum::{
    Json, Router,
    body::to_bytes,
    extract::{Request, State},
    http::{StatusCode, header},
    response::{IntoResponse, Response},
};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tokio::sync::watch;

struct Server {
    dir: PathBuf,
    base: String,
    admin: Option<String>,
    hosted: bool,
    start: Instant,
    counts: HashMap<String, (u64, usize)>,
    signals: HashMap<String, watch::Sender<()>>,
}
type Shared = Arc<Mutex<Server>>;
pub fn app(dir: PathBuf, base: String, admin: String, hosted: bool) -> Router {
    let server = Server {
        dir,
        base,
        admin: (!admin.is_empty()).then(|| room::hash(&admin)),
        hosted,
        start: Instant::now(),
        counts: HashMap::new(),
        signals: HashMap::new(),
    };
    Router::new()
        .fallback(handle)
        .with_state(Arc::new(Mutex::new(server)))
}
fn error(code: u16) -> Response {
    let msg = match code {
        400 => "Invalid request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not found",
        409 => "Conflict",
        413 => "Payload too large",
        429 => "Relay limit reached",
        _ => "Storage error",
    };
    (
        StatusCode::from_u16(code).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR),
        Json(json!({"error":msg})),
    )
        .into_response()
}
async fn handle(State(state): State<Shared>, req: Request) -> Response {
    let mut response = dispatch(state, req).await.unwrap_or_else(error);
    response.headers_mut().insert(
        header::CACHE_CONTROL,
        header::HeaderValue::from_static("no-store"),
    );
    response
}

struct Call {
    method: String,
    path: String,
    body: Value,
    token: String,
    after: u64,
    deadline: Instant,
}
enum Out {
    Done(u16, Value),
    Wait(watch::Receiver<()>),
}

async fn dispatch(state: Shared, req: Request) -> Result<Response> {
    let (parts, body) = req.into_parts();
    let path = parts.uri.path().to_owned();
    let method = parts.method.to_string();
    if method == "GET" && path == "/healthz" {
        let dir = state.lock().map_err(|_| 500u16)?.dir.clone();
        std::fs::read_dir(dir).map_err(|_| 500u16)?;
        return Ok(Json(json!({"ok":true})).into_response());
    }
    state.lock().map_err(|_| 500u16)?.count("global", 600)?;
    if method == "GET"
        && path
            .strip_prefix("/rooms/")
            .is_some_and(|id| storage::room_id(id.trim_end_matches('/')))
    {
        return Ok(([(header::CONTENT_TYPE,"text/html; charset=utf-8"),(header::CONTENT_SECURITY_POLICY,"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"),(header::REFERRER_POLICY,"no-referrer"),(header::X_CONTENT_TYPE_OPTIONS,"nosniff")],include_str!("../invitation.html")).into_response());
    }
    let token = parts
        .headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .unwrap_or_default()
        .to_owned();
    let mut after = 0;
    let mut wait = 0.0f64;
    if method == "GET" && path.ends_with("/messages") {
        for (key, v) in url::form_urlencoded::parse(parts.uri.query().unwrap_or("").as_bytes()) {
            match key.as_ref() {
                "after" => after = v.parse::<u64>().map_err(|_| 400u16)?,
                "wait" => wait = v.parse::<f64>().map_err(|_| 400u16)?,
                _ => {}
            }
        }
        require(
            after <= 9_007_199_254_740_991 && wait.is_finite() && wait >= 0.0,
            400,
        )?;
    }
    let bytes = tokio::time::timeout(Duration::from_secs(10), to_bytes(body, 16384))
        .await
        .map_err(|_| 400u16)?
        .map_err(|_| 413u16)?;
    let b: Value = if bytes.is_empty() {
        json!({})
    } else {
        serde_json::from_slice(&bytes).map_err(|_| 400u16)?
    };
    require(b.is_object(), 400)?;
    let deadline = Instant::now() + Duration::from_secs_f64(wait.min(30.0));
    let call = Arc::new(Call {
        method,
        path,
        token,
        body: b,
        after,
        deadline,
    });
    loop {
        let shared = state.clone();
        let next = call.clone();
        // Never hold the writer lock while waiting for the request body or a long poll.
        let result =
            tokio::task::spawn_blocking(move || shared.lock().map_err(|_| 500u16)?.apply(&next))
                .await
                .map_err(|_| 500u16)??;
        match result {
            Out::Done(code, data) => {
                return Ok(
                    (StatusCode::from_u16(code).map_err(|_| 500u16)?, Json(data)).into_response(),
                );
            }
            Out::Wait(mut rx) => {
                let _ = tokio::time::timeout_at(deadline.into(), rx.changed()).await;
            }
        }
    }
}

impl Server {
    fn count(&mut self, key: &str, max: usize) -> Result<()> {
        if !self.hosted {
            return Ok(());
        }
        let minute = self.start.elapsed().as_secs() / 60;
        let counter = self.counts.entry(key.into()).or_default();
        if counter.0 != minute {
            *counter = (minute, 0)
        }
        require(counter.1 < max, 429)?;
        counter.1 += 1;
        Ok(())
    }
    fn notify(&self, id: &str) {
        if let Some(tx) = self.signals.get(id) {
            let _ = tx.send(());
        }
    }
    fn apply(&mut self, c: &Call) -> Result<Out> {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|_| 500u16)?
            .as_millis() as u64;
        let b = &c.body;
        let method = c.method.as_str();
        if method == "POST" && c.path == "/rooms" {
            require(
                self.admin
                    .as_ref()
                    .is_none_or(|a| room::matches(a, &c.token)),
                401,
            )?;
            if self.hosted {
                require(storage::list(&self.dir)?.len() < 100, 429)?;
            }
            let id = hex::encode(random::<16>()?);
            let (mut room, key) = Room::create(b)?;
            let mut data = room.invite(now, &self.base, &id)?;
            data["roomId"] = json!(id);
            data["ownerToken"] = json!(key);
            let file = self.dir.join(format!("{id}.json"));
            require(!file.exists(), 409)?;
            storage::save(&file, &room)?;
            return Ok(Out::Done(201, data));
        }
        let (id, route) = c
            .path
            .strip_prefix("/rooms/")
            .and_then(|p| p.split_once('/'))
            .ok_or(404u16)?;
        require(storage::room_id(id), 404)?;
        let file = self.dir.join(format!("{id}.json"));
        let mut room = storage::load(&file)?;
        if method == "POST" && route == "join" {
            let data = room.join(b, now, if self.hosted { 64 } else { usize::MAX }, id)?;
            storage::save(&file, &room)?;
            return Ok(Out::Done(201, data));
        }
        let index = room.auth(&c.token)?;
        let actor = room.members[index].name.clone();
        if method == "POST" {
            self.count(id, 120)?;
        }
        require(
            ["from", "name", "by"].iter().all(|k| b.get(k).is_none()),
            403,
        )?;
        let before = room.seq;
        let segments = route.split('/').collect::<Vec<_>>();
        let (status, data) = match (method, segments.as_slice()) {
            ("DELETE", ["room"]) => {
                require(actor == room.owner, 403)?;
                require(b["confirm"] == id, 400)?;
                std::fs::remove_file(file).map_err(|_| 500u16)?;
                self.counts.remove(id);
                self.signals.remove(id);
                return Ok(Out::Done(200, json!({"deleted":true})));
            }
            ("DELETE", ["members", name]) => {
                room.revoke(&actor, name)?;
                (200, json!({"revoked":name}))
            }
            ("POST", ["invites"]) => {
                require(actor == room.owner, 403)?;
                (201, room.invite(now, &self.base, id)?)
            }
            ("GET", ["status"]) => return Ok(Out::Done(200, room.agents(now))),
            ("POST", ["status"]) => {
                let work = b["workingOn"]
                    .as_str()
                    .filter(|v| v.len() <= 512)
                    .ok_or(400u16)?;
                let status = json!({"name":actor,"workingOn":work,"updatedAt":now});
                room.members[index].status = Some(status.clone());
                (200, status)
            }
            ("GET", ["messages"]) => {
                if room.seq <= c.after && Instant::now() < c.deadline {
                    let signal = self
                        .signals
                        .entry(id.into())
                        .or_insert_with(|| watch::channel(()).0);
                    require(signal.receiver_count() < 64, 429)?;
                    return Ok(Out::Wait(signal.subscribe()));
                }
                let messages = room
                    .messages
                    .iter()
                    .filter(|m| m.seq > c.after)
                    .collect::<Vec<_>>();
                return Ok(Out::Done(
                    200,
                    json!({"messages":messages,"cursor":room.seq}),
                ));
            }
            ("POST", ["messages"]) => room.post(&actor, b)?,
            ("POST", ["tasks", task, action]) => (200, room.task(&actor, task, action, b, now)?),
            _ => return Err(404),
        };
        storage::save(&file, &room)?;
        if room.seq != before || method == "DELETE" {
            self.notify(id);
        }
        Ok(Out::Done(status, data))
    }
}
