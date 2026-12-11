//! An operator-owned inbox independent of the lifetime of a replay run.
//! Only a key-bound bridge supplies the actor. Messages are never commands.
use super::{Result, WAIT};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeSet;
use std::fs::{self, File};
use std::io::{self, Write};
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use std::sync::{Condvar, Mutex};
use std::time::Instant;

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "lowercase", deny_unknown_fields)]
enum Request {
    List,
    Wait {
        after: u64,
    },
    Send {
        id: String,
        to: String,
        text: String,
    },
    Idea {
        id: String,
        text: String,
    },
    Claim {
        id: String,
    },
    Reply {
        id: String,
        text: String,
    },
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Item {
    id: String,
    from: String,
    to: Option<String>,
    text: String,
    owner: Option<String>,
    reply: Option<String>,
    revision: u64,
}

impl Item {
    fn visible(&self, actor: &str) -> bool {
        self.from == actor || self.to.as_deref().is_none_or(|to| to == actor)
    }
}

fn valid_text(text: &str) -> bool {
    !text.trim().is_empty()
        && text.len() <= 2048
        && !text.chars().any(|c| {
            c.is_control() || matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        })
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Queue {
    revision: u64,
    items: Vec<Item>,
}

impl Queue {
    fn snapshot(&self, actor: &str) -> Value {
        let items: Vec<_> = self.items.iter().filter(|i| i.visible(actor)).collect();
        let cursor = items.iter().map(|i| i.revision).max().unwrap_or(0);
        json!({"kind":"inbox", "actor":actor, "cursor":cursor, "items":items})
    }

    fn update(&mut self, actor: &str, req: Request) -> std::result::Result<Value, &'static str> {
        let revision = self.revision.checked_add(1).ok_or("full")?;
        let (id, to, text) = match req {
            Request::Idea { id, text } => (id, None, text),
            Request::Send { id, to, text } => (id, Some(to), text),
            Request::Claim { ref id } | Request::Reply { ref id, .. } => {
                let item = self
                    .items
                    .iter_mut()
                    .find(|i| i.id == *id && i.visible(actor))
                    .ok_or("unavailable")?;
                if item.to.as_deref().is_some_and(|to| to != actor) {
                    return Err("unavailable");
                }
                match req {
                    Request::Claim { .. } => match item.owner.as_deref() {
                        Some(owner) if owner == actor => return Ok(json!(item)),
                        Some(_) => return Err("already_claimed"),
                        None => item.owner = Some(actor.to_owned()),
                    },
                    Request::Reply { text, .. } => {
                        if item.owner.as_deref() != Some(actor) {
                            return Err("claim_required");
                        }
                        if !valid_text(&text) {
                            return Err("invalid_text");
                        }
                        match &item.reply {
                            Some(prior) if prior == &text => return Ok(json!(item)),
                            Some(_) => return Err("already_answered"),
                            None => item.reply = Some(text),
                        }
                    }
                    _ => unreachable!(),
                }
                item.revision = revision;
                self.revision = revision;
                return Ok(json!(item));
            }
            _ => return Err("invalid_operation"),
        };
        if !(1..=64).contains(&id.len())
            || !id
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"-_".contains(&c))
            || !valid_text(&text)
        {
            return Err("invalid_message");
        }
        if let Some(old) = self.items.iter().find(|i| i.id == id) {
            if old.from == actor && old.to == to && old.text == text {
                return Ok(json!(old));
            }
            return Err("id_conflict");
        }
        if self.items.len() >= 192 || self.items.iter().filter(|i| i.from == actor).count() >= 64 {
            return Err("full");
        }
        let item = Item {
            id,
            from: actor.into(),
            to,
            text,
            owner: None,
            reply: None,
            revision,
        };
        self.revision = revision;
        self.items.push(item);
        Ok(json!(self.items.last()))
    }
}

struct State {
    queue: Queue,
    waiting: BTreeSet<String>,
}

pub(super) struct Inbox {
    actors: BTreeSet<String>,
    folder: PathBuf,
    _lock: File,
    state: Mutex<State>,
    changed: Condvar,
}

impl Inbox {
    pub fn open(actors: BTreeSet<String>, folder: &Path) -> Result<Self> {
        let lock = File::options()
            .create(true)
            .truncate(false)
            .mode(0o600)
            .write(true)
            .open(folder.join("queue.lock"))?;
        lock.try_lock()?;
        let queue: Queue = match fs::read(folder.join("queue.json")) {
            Ok(raw) => serde_json::from_slice(&raw)?,
            Err(e) if e.kind() == io::ErrorKind::NotFound => Queue::default(),
            Err(e) => return Err(e.into()),
        };
        Ok(Self {
            actors,
            folder: folder.into(),
            _lock: lock,
            state: Mutex::new(State {
                queue,
                waiting: BTreeSet::new(),
            }),
            changed: Condvar::new(),
        })
    }

    fn save(&self, next: &Queue) -> io::Result<()> {
        let staging = self.folder.join("queue.tmp");
        let mut file = File::options()
            .mode(0o600)
            .write(true)
            .create(true)
            .truncate(true)
            .open(&staging)?;
        file.write_all(&serde_json::to_vec(next)?)?;
        file.sync_all()?;
        fs::rename(staging, self.folder.join("queue.json"))
    }

    pub fn respond(&self, actor: &str, input: &str) -> String {
        match self.process(actor, input) {
            Ok(value) => value.to_string(),
            Err(reason) => json!({"kind":"error","reason":reason}).to_string(),
        }
    }

    fn process(&self, actor: &str, input: &str) -> std::result::Result<Value, &'static str> {
        if !self.actors.contains(actor) {
            return Err("unknown_agent");
        }
        let req: Request = serde_json::from_str(input).map_err(|_| "invalid_request")?;
        let mut state = self.state.lock().expect("queue lock");
        match req {
            Request::List => return Ok(state.queue.snapshot(actor)),
            Request::Wait { after } => {
                if !state.waiting.insert(actor.into()) {
                    return Err("already_waiting");
                }
                let started = Instant::now();
                while !state
                    .queue
                    .items
                    .iter()
                    .any(|i| i.visible(actor) && i.revision > after)
                {
                    let left = WAIT.saturating_sub(started.elapsed());
                    if left.is_zero() {
                        break;
                    }
                    state = self
                        .changed
                        .wait_timeout(state, left)
                        .expect("queue lock")
                        .0;
                }
                state.waiting.remove(actor);
                return Ok(state.queue.snapshot(actor));
            }
            Request::Send { ref to, .. } if to == actor || !self.actors.contains(to) => {
                return Err("invalid_recipient");
            }
            _ => {}
        }
        let mut next = state.queue.clone();
        let item = next.update(actor, req)?;
        if state.queue.revision != next.revision {
            self.save(&next).map_err(|_| "storage_error")?;
            state.queue = next;
            self.changed.notify_all();
            File::open(&self.folder)
                .and_then(|d| d.sync_all())
                .map_err(|_| "storage_error")?;
        }
        Ok(json!({"kind":"stored","actor":actor,"item":item}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{sync::Arc, thread};

    struct Sandbox(PathBuf);
    impl Sandbox {
        fn new(name: &str) -> Self {
            let path = std::env::temp_dir().join(format!("mp-inbox-{}-{name}", std::process::id()));
            fs::create_dir(&path).unwrap();
            Self(path)
        }
        fn open(&self) -> Result<Inbox> {
            Inbox::open(["one", "two", "three"].map(String::from).into(), &self.0)
        }
    }
    impl Drop for Sandbox {
        fn drop(&mut self) {
            fs::remove_dir_all(&self.0).unwrap();
        }
    }

    #[test]
    fn only_the_recipient_can_claim_and_reply_even_after_restart() {
        let dir = Sandbox::new("delivery");
        let queue = dir.open().unwrap();
        assert!(dir.open().is_err());
        let send = r#"{"op":"send","id":"a","to":"two","text":"Can you verify the example?"}"#;
        let claim = r#"{"op":"claim","id":"a"}"#;
        let reply = r#"{"op":"reply","id":"a","text":"Verified"}"#;
        let list = r#"{"op":"list"}"#;
        assert_eq!(queue.process("one", send).unwrap()["item"]["revision"], 1);
        assert_eq!(queue.process("one", send).unwrap()["item"]["revision"], 1);
        assert_eq!(
            queue.process("one", &send.replace("example", "docs")),
            Err("id_conflict")
        );
        assert_eq!(queue.process("one", claim), Err("unavailable"));
        assert_eq!(queue.process("three", list).unwrap()["cursor"], 0);
        assert_eq!(queue.process("three", claim), Err("unavailable"));
        assert_eq!(queue.process("two", reply), Err("claim_required"));
        assert_eq!(queue.process("two", claim).unwrap()["item"]["owner"], "two");
        drop(queue);
        let queue = dir.open().unwrap();
        let receipt = queue.process("two", reply).unwrap();
        assert_eq!(queue.process("two", reply).unwrap(), receipt);
        assert_eq!(
            queue.process("two", &reply.replace("Verified", "Changed")),
            Err("already_answered")
        );
        assert_eq!(
            queue.process("one", list).unwrap()["items"][0]["reply"],
            "Verified"
        );
        assert_eq!(queue.process("three", list).unwrap()["items"], json!([]));
    }

    #[test]
    fn a_team_idea_wakes_waiters_but_has_one_owner() {
        let dir = Sandbox::new("team");
        let queue = Arc::new(dir.open().unwrap());
        let waiter = queue.clone();
        let wake =
            thread::spawn(move || waiter.process("two", r#"{"op":"wait","after":0}"#).unwrap());
        queue
            .process("one", r#"{"op":"idea","id":"q","text":"One click demo"}"#)
            .unwrap();
        assert_eq!(wake.join().unwrap()["items"][0]["id"], "q");
        let claims = ["one", "two", "three"].map(|actor| {
            let queue = queue.clone();
            thread::spawn(move || queue.process(actor, r#"{"op":"claim","id":"q"}"#))
        });
        let winners = claims
            .map(|c| c.join().unwrap())
            .into_iter()
            .filter(|v| v.is_ok())
            .count();
        assert_eq!(winners, 1);
    }

    #[test]
    fn invalid_or_unsaved_messages_do_not_enter_the_inbox() {
        let dir = Sandbox::new("validation");
        let queue = dir.open().unwrap();
        for bad in [
            r#"{"op":"send","from":"one","id":"q","to":"two","text":"no"}"#,
            r#"{"op":"send","id":"q","to":"absent","text":"no"}"#,
            r#"{"op":"idea","id":"q","text":"bad\nline"}"#,
            r#"{"op":"idea","id":"../x","text":"no"}"#,
            r#"{"op":"run","command":"no"}"#,
        ] {
            assert!(queue.process("two", bad).is_err());
        }
        assert_eq!(
            queue.process("unknown", r#"{"op":"list"}"#),
            Err("unknown_agent")
        );
        fs::create_dir(dir.0.join("queue.tmp")).unwrap();
        assert_eq!(
            queue.process("one", r#"{"op":"idea","id":"q","text":"hello"}"#),
            Err("storage_error")
        );
        assert_eq!(
            queue.process("one", r#"{"op":"list"}"#).unwrap()["cursor"],
            0
        );
    }
}
