use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use serde::{Deserialize, Serialize};
use serde_json::{Value as V, json};
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;

pub type Result<T> = std::result::Result<T, u16>;
pub fn require(ok: bool, code: u16) -> Result<()> {
    if ok { Ok(()) } else { Err(code) }
}
pub fn random<const N: usize>() -> Result<[u8; N]> {
    let mut buf = [0; N];
    getrandom::fill(&mut buf).map_err(|_| 500u16)?;
    Ok(buf)
}
pub fn hash(s: &str) -> String {
    hex::encode(Sha256::digest(s.as_bytes()))
}
pub fn matches(digest: &str, key: &str) -> bool {
    !key.is_empty() && bool::from(digest.as_bytes().ct_eq(hash(key).as_bytes()))
}
pub fn valid(s: &str) -> bool {
    (1..=64).contains(&s.len())
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
}
fn id(v: &V) -> Result<String> {
    v.as_str().filter(|s| valid(s)).map(String::from).ok_or(400)
}
fn secret() -> Result<String> {
    Ok(URL_SAFE_NO_PAD.encode(random::<32>()?))
}
fn text(v: &V) -> Result<String> {
    v.as_str()
        .filter(|s| !s.trim().is_empty() && s.len() <= 4096)
        .map(String::from)
        .ok_or(400)
}

#[derive(Serialize, Deserialize)]
pub struct Member {
    pub name: String,
    pub key: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<V>,
}
#[derive(Serialize, Deserialize)]
struct Invite {
    key: String,
    expires: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Message {
    pub seq: u64,
    id: String,
    from: String,
    to: Option<String>,
    kind: String,
    text: String,
    owner: Option<String>,
    reply: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    attempt: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    expires_at: Option<u64>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    requires_lease: bool,
}
impl Message {
    fn open(&self) -> bool {
        self.kind == "task" && self.reply.is_none()
    }
}

#[derive(Serialize, Deserialize, Default)]
pub struct Room {
    pub owner: String,
    pub seq: u64,
    pub messages: Vec<Message>,
    pub members: Vec<Member>,
    invites: Vec<Invite>,
}
impl Room {
    pub fn create(body: &V) -> Result<(Room, String)> {
        let owner = match body.get("name") {
            None => "owner".into(),
            Some(v) => id(v)?,
        };
        let key = secret()?;
        let member = Member {
            name: owner.clone(),
            key: Some(hash(&key)),
            status: None,
        };
        Ok((
            Room {
                owner,
                members: vec![member],
                ..Default::default()
            },
            key,
        ))
    }
    pub fn auth(&self, token: &str) -> Result<usize> {
        let digest = hash(token);
        self.members
            .iter()
            .position(|m| {
                m.key.as_ref().is_some_and(|k| {
                    !token.is_empty() && bool::from(k.as_bytes().ct_eq(digest.as_bytes()))
                })
            })
            .ok_or(401)
    }
    pub fn invite(&mut self, now: u64, base: &str, room: &str) -> Result<V> {
        let key = secret()?;
        self.invites.retain(|i| i.expires > now);
        self.invites.push(Invite {
            key: hash(&key),
            expires: now + 900_000,
        });
        self.invites.drain(..self.invites.len().saturating_sub(32));
        Ok(json!({"inviteToken":key,"joinUrl":format!("{base}/rooms/{room}#{key}")}))
    }
    pub fn join(&mut self, b: &V, now: u64, limit: usize, room: &str) -> Result<V> {
        let token = b["inviteToken"].as_str().ok_or(401u16)?;
        let i = self
            .invites
            .iter()
            .position(|inv| inv.expires > now && matches(&inv.key, token))
            .ok_or(401u16)?;
        let name = id(&b["name"])?;
        require(self.members.len() < limit, 429)?;
        require(!self.members.iter().any(|m| m.name == name), 409)?;
        let key = secret()?;
        self.invites.remove(i);
        self.members.push(Member {
            name: name.clone(),
            key: Some(hash(&key)),
            status: None,
        });
        Ok(json!({"roomId":room,"name":name,"token":key}))
    }
    pub fn revoke(&mut self, actor: &str, target: &str) -> Result<()> {
        require(actor == self.owner && actor != target, 403)?;
        let m = self
            .members
            .iter_mut()
            .find(|m| m.name == target && m.key.is_some())
            .ok_or(404u16)?;
        m.key = None;
        m.status = None;
        Ok(())
    }
    pub fn agents(&self, now: u64) -> V {
        let agents: Vec<_> = self
            .members
            .iter()
            .filter_map(|m| m.status.as_ref())
            .filter(|s| {
                s["updatedAt"]
                    .as_u64()
                    .is_some_and(|t| t.saturating_add(120_000) > now)
            })
            .collect();
        json!({"agents":agents})
    }
    fn update(&mut self, mut m: Message) -> Result<V> {
        self.seq = self.seq.checked_add(1).ok_or(500u16)?;
        m.seq = self.seq;
        self.messages.retain(|old| old.id != m.id);
        let older = self.messages.len().saturating_sub(499);
        let mut i = 0;
        self.messages.retain(|item| {
            i += 1;
            i > older || item.open()
        });
        let reply = json!(m);
        self.messages.push(m);
        Ok(reply)
    }
    fn recipient(value: &V) -> Result<Option<String>> {
        if value.is_null() {
            Ok(None)
        } else {
            Ok(Some(id(value)?))
        }
    }
    pub fn post(&mut self, actor: &str, b: &V) -> Result<(u16, V)> {
        let id = match b.get("id") {
            Some(v) => id(v)?,
            None => hex::encode(random::<16>()?),
        };
        let to = Self::recipient(&b["to"])?;
        let text = text(&b["text"])?;
        let kind = match b.get("kind") {
            None => "message",
            Some(v) => v.as_str().ok_or(400u16)?,
        };
        require(matches!(kind, "message" | "task"), 400)?;
        if let Some(m) = self.messages.iter().find(|m| m.id == id) {
            require(
                m.from == actor && m.to == to && m.kind == kind && m.text == text,
                409,
            )?;
            return Ok((200, json!(m)));
        }
        require(
            kind != "task" || self.messages.iter().filter(|m| m.open()).count() < 500,
            409,
        )?;
        let m = Message {
            seq: 0,
            id,
            from: actor.into(),
            to,
            kind: kind.into(),
            text,
            owner: None,
            reply: None,
            attempt: None,
            expires_at: None,
            requires_lease: false,
        };
        Ok((201, self.update(m)?))
    }
    pub fn task(&mut self, actor: &str, id: &str, action: &str, b: &V, now: u64) -> Result<V> {
        let mut m = self
            .messages
            .iter()
            .find(|m| m.id == id && m.kind == "task")
            .cloned()
            .ok_or(404u16)?;
        let expired = m.expires_at.is_some_and(|e| e <= now);
        let expiry = || {
            b["leaseSeconds"]
                .as_u64()
                .filter(|n| (10..=900).contains(n))
                .map(|n| now + n * 1000)
                .ok_or(400u16)
        };
        match action {
            "reassign" => {
                require(actor == self.owner, 403)?;
                require(m.open() && b["seq"] == m.seq, 409)?;
                m.to = Self::recipient(b.get("to").ok_or(400u16)?)?;
                if let Some(to) = &m.to {
                    require(
                        self.members
                            .iter()
                            .any(|p| p.name == *to && p.key.is_some()),
                        400,
                    )?;
                }
                m.owner = None;
                m.expires_at = None;
                m.requires_lease = true;
            }
            "claim" => {
                require(m.to.as_deref().is_none_or(|to| to == actor), 403)?;
                require(m.open() && (m.owner.is_none() || expired), 409)?;
                require(b.get("seq").is_none_or(|seq| *seq == m.seq), 409)?;
                if m.requires_lease || m.attempt.is_some() || b.get("leaseSeconds").is_some() {
                    m.expires_at = Some(expiry()?);
                    m.attempt = Some(self.seq.checked_add(1).ok_or(500u16)?);
                }
                m.owner = Some(actor.into());
            }
            "renew" | "reply" => {
                require(m.owner.as_deref() == Some(actor), 403)?;
                require(m.attempt.is_none_or(|a| b["attempt"] == a), 409)?;
                if action == "renew" {
                    require(m.open() && m.attempt.is_some() && !expired, 409)?;
                    m.expires_at = Some(expiry()?);
                } else {
                    let reply = text(&b["text"])?;
                    if m.reply.as_ref() == Some(&reply) {
                        return Ok(json!(m));
                    }
                    require(m.open() && !expired, 409)?;
                    m.reply = Some(reply);
                }
            }
            _ => return Err(404),
        }
        self.update(m)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn presence_and_invites_expire_on_the_boundary() {
        let (mut room, _) = Room::create(&json!({})).unwrap();
        room.members[0].status = Some(json!({"name":"owner","updatedAt":1}));
        let invite = room.invite(1, "https://rooms.example.org", "room").unwrap();
        assert_eq!(room.agents(120_000)["agents"].as_array().unwrap().len(), 1);
        assert_eq!(room.agents(120_001), json!({"agents":[]}));
        let join = json!({"name":"late","inviteToken":invite["inviteToken"]});
        assert_eq!(room.join(&join, 900_001, 64, "room"), Err(401));
    }
    #[test]
    fn renew_expire_reclaim_and_retry_final_receipt() {
        let (mut room, _) = Room::create(&json!({})).unwrap();
        room.post("owner", &json!({"id":"build","kind":"task","text":"Build"}))
            .unwrap();
        let mut call = |action, body, now| room.task("owner", "build", action, &body, now);
        assert_eq!(call("claim", json!({"leaseSeconds":1}), 0), Err(400));
        let first = call("claim", json!({"leaseSeconds":10,"seq":1}), 0).unwrap();
        let renew = json!({"attempt":first["attempt"],"leaseSeconds":10});
        assert!(call("renew", renew.clone(), 9000).is_ok());
        let claim = json!({"leaseSeconds":10});
        assert_eq!(call("claim", claim.clone(), 10_000), Err(409));
        let stale = json!({"attempt":first["attempt"],"text":"late"});
        assert_eq!(call("reply", stale.clone(), 19_000), Err(409));
        assert_eq!(call("renew", renew, 19_000), Err(409));
        assert_eq!(
            call("claim", json!({"seq":1,"leaseSeconds":10}), 19_000),
            Err(409)
        );
        let second = call("claim", claim.clone(), 19_000).unwrap();
        assert_ne!(second["attempt"], first["attempt"]);
        assert_eq!(call("reply", stale, 19_000), Err(409));
        let reply = json!({"attempt":second["attempt"],"text":"done"});
        let done = call("reply", reply.clone(), 19_000).unwrap();
        assert_eq!(call("reply", reply, 39_000).unwrap(), done);
        assert_eq!(call("claim", claim, 39_000), Err(409));
    }
}
