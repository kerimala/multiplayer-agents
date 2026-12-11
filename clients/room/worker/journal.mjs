import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { digest } from './adapter.mjs';

// One journal per pinned enrollment, including across project copies. The
// separate SQLite lock is released by the OS even on an unclean exit.
export class Journal {
  constructor(dir) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.dir = dir;
    this.lock = new DatabaseSync(join(dir, 'listener.sqlite'));
    this.db = new DatabaseSync(join(dir, 'work.sqlite'));
    this.db.exec(`
      PRAGMA busy_timeout=2000;
      PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS session (
        id INTEGER PRIMARY KEY CHECK (id=1), grant_json TEXT, mode TEXT, spent INTEGER
      );
      CREATE TABLE IF NOT EXISTS work (
        id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, session TEXT NOT NULL,
        phase TEXT NOT NULL, reply TEXT, proposal TEXT
      );
    `);
  }

  acquire() {
    this.lock.exec('BEGIN IMMEDIATE');
  }

  listening() {
    if (this.lock.isTransaction) return true;
    try {
      this.acquire();
      this.lock.exec('ROLLBACK');
      return false;
    } catch (error) {
      if (error.errcode === 5) return true; // SQLITE_BUSY
      throw error;
    }
  }

  close() {
    this.db.close();
    this.lock.close();
  }

  start(grant) {
    this.db.prepare('INSERT OR REPLACE INTO session VALUES(1, ?, ?, 0)')
      .run(JSON.stringify(grant), grant.actor ? 'active' : 'connecting');
  }

  activate(grant) {
    // A stop or revoke during the first SSH call must win.
    return this.db.prepare("UPDATE session SET grant_json=?, mode='active' WHERE mode='connecting'")
      .run(JSON.stringify(grant)).changes === 1;
  }

  session() {
    const row = this.db.prepare('SELECT * FROM session').get();
    return { grant: row && JSON.parse(row.grant_json), mode: row?.mode, spent: row?.spent };
  }

  control(action) {
    const updates = {
      pause: "mode='paused' WHERE mode='active'",
      resume: "mode='active' WHERE mode='paused'",
      stop: "mode='stopped' WHERE grant_json IS NOT NULL",
      run: "mode='active' WHERE mode='stopped'",
      revoke: "grant_json=NULL, mode='revoked'",
    };
    if (!Object.hasOwn(updates, action)) throw new Error('Unknown control.');
    return this.db.prepare('UPDATE session SET ' + updates[action]).run().changes;
  }

  find(id) {
    return this.db.prepare('SELECT fingerprint, session, phase, reply FROM work WHERE id=?').get(id);
  }

  pending(session) {
    return this.db.prepare("SELECT id FROM work WHERE session=? AND phase<>'done'").get(session)?.id;
  }

  reserve(id, fingerprint, session) {
    this.db.prepare("INSERT INTO work(id,fingerprint,session,phase) VALUES(?,?,?,'claiming')")
      .run(id, fingerprint, session);
  }

  // Write the execution fence and debit together, before spawning anything.
  begin(id, limit) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const debit = this.db.prepare("UPDATE session SET spent=spent+1 WHERE mode='active' AND spent<?").run(limit);
      if (!debit.changes) return false;
      const job = this.db.prepare("UPDATE work SET phase='running' WHERE id=? AND phase='claiming'").run(id);
      if (!job.changes) throw new Error('Job already started.');
      this.db.exec('COMMIT');
      return true;
    } finally {
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
    }
  }

  ready(id, { reply, proposal = null }) {
    this.db.prepare("UPDATE work SET phase='ready', reply=?, proposal=? WHERE id=? AND phase='running'")
      .run(reply, proposal, id);
  }

  finish(id) {
    this.db.prepare("UPDATE work SET phase='done' WHERE id=?").run(id);
  }

  summary() {
    const { grant, mode, spent } = this.session();
    const jobs = this.db.prepare('SELECT id, phase, reply, proposal IS NOT NULL AS review FROM work WHERE session=?')
      .all(grant?.id ?? null);
    const listening = this.listening();
    let status = mode ?? 'unbound';
    if (grant && Date.now() >= grant.expires) status = 'expired';
    else if (grant && spent >= grant.jobs && !this.pending(grant.id)) status = 'exhausted';
    else if (!listening && (mode === 'active' || mode === 'connecting')) status = 'offline';
    return { listening, mode: status, spent, limit: grant?.jobs,
      expires: grant && new Date(grant.expires).toISOString(), jobs };
  }

  export(id) {
    const proposal = this.db.prepare('SELECT proposal FROM work WHERE id=?').get(id)?.proposal;
    if (!proposal) throw new Error('No local proposal.');
    const path = join(this.dir, digest(proposal) + '.txt');
    writeFileSync(path, proposal, { flag: 'wx', mode: 0o600 });
    return path;
  }
}
