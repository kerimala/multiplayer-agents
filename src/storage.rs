use crate::room::{Result, Room, random, require, valid};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs::{self, File, OpenOptions};
use std::io::{BufRead, Write};
use std::path::Path;

pub fn room_id(id: &str) -> bool {
    id.len() == 32
        && id
            .bytes()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
}
pub fn lock(dir: &Path) -> Result<File> {
    let mut builder = fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.recursive(true).create(dir).map_err(|_| 500u16)?;
    let file = OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(dir.join(".relay.lock"))
        .map_err(|_| 500u16)?;
    file.try_lock().map_err(|_| 500u16)?;
    Ok(file)
}
pub fn list(dir: &Path) -> Result<Vec<String>> {
    let mut files = vec![];
    for result in fs::read_dir(dir).map_err(|_| 500u16)? {
        let e = result.map_err(|_| 500u16)?;
        let name = e.file_name().into_string().map_err(|_| 500u16)?;
        if name == ".relay.lock" || (name.starts_with(".write-") && room_id(&name[7..])) {
            continue;
        }
        require(
            e.file_type().is_ok_and(|t| t.is_file())
                && name.strip_suffix(".json").is_some_and(room_id),
            500,
        )?;
        files.push(name);
    }
    files.sort();
    Ok(files)
}
pub fn load(path: &Path) -> Result<Room> {
    let data = fs::read(path).map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            404u16
        } else {
            500
        }
    })?;
    serde_json::from_slice(&data).map_err(|_| 500)
}
pub fn save(path: &Path, room: &Room) -> Result<()> {
    let dir = path.parent().ok_or(500u16)?;
    let tmp = dir.join(format!(".write-{}", hex::encode(random::<16>()?)));
    let mut opts = OpenOptions::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut file = opts
        .create_new(true)
        .write(true)
        .open(&tmp)
        .map_err(|_| 500u16)?;
    let write = || -> std::io::Result<()> {
        serde_json::to_writer(&file, room)?;
        file.flush()?;
        file.sync_all()?;
        drop(file);
        fs::rename(&tmp, path)?;
        #[cfg(unix)]
        File::open(dir)?.sync_all()?;
        Ok(())
    };
    write().map_err(|_| {
        let _ = fs::remove_file(tmp);
        500
    })
}

pub fn snapshot(action: &str, dir: &Path) -> Result<()> {
    let mut hash = Sha256::new();
    if action == "backup" {
        let names = list(dir)?;
        let mut out = std::io::stdout().lock();
        for file in &names {
            let room = load(&dir.join(file))?;
            let line = format!("{}\n", json!({"file":file,"room":room}));
            hash.update(&line);
            out.write_all(line.as_bytes()).map_err(|_| 500u16)?;
        }
        writeln!(
            out,
            "{}",
            json!({"format":"mp-rooms-1","count":names.len(),"sha256":hex::encode(hash.finalize())})
        )
        .map_err(|_| 500u16)?;
        return Ok(());
    }
    require(action == "verify" || action == "restore", 400)?;
    if action == "restore" {
        require(list(dir)?.is_empty(), 409)?;
    }
    let mut names = HashSet::new();
    let mut footer = None;
    for line in std::io::stdin().lock().lines() {
        require(footer.is_none(), 400)?;
        let line = line.map_err(|_| 400u16)?;
        let v: Value = serde_json::from_str(&line).map_err(|_| 400u16)?;
        if v.get("format").is_some() {
            footer = Some(v);
            continue;
        }
        let file = v["file"].as_str().ok_or(400u16)?;
        require(
            file.strip_suffix(".json").is_some_and(room_id) && names.insert(file.to_owned()),
            400,
        )?;
        let room: Room = serde_json::from_value(v["room"].clone()).map_err(|_| 400u16)?;
        require(
            valid(&room.owner)
                && room
                    .members
                    .iter()
                    .any(|m| m.name == room.owner && m.key.is_some()),
            400,
        )?;
        hash.update(line.as_bytes());
        hash.update(b"\n");
        if action == "restore" {
            save(&dir.join(file), &room)?;
        }
    }
    let f = footer.ok_or(400u16)?;
    require(
        f["format"] == "mp-rooms-1"
            && f["count"] == names.len()
            && f["sha256"] == hex::encode(hash.finalize()),
        400,
    )?;
    eprintln!("Checked {} room files.", names.len());
    Ok(())
}
