import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { accessSync, constants, readdirSync, unlinkSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const token = () => randomBytes(32).toString('base64url');
const hash = value => createHash('sha256').update(value).digest('hex');
const matches = (digest, secret) => digest && typeof secret === 'string' &&
  timingSafeEqual(Buffer.from(digest, 'hex'), Buffer.from(hash(secret), 'hex'));
const valid = name => typeof name === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(name);
const check = (ok, status = 400) => { if (!ok) throw status; };
const text = value => typeof value === 'string' && value.trim() && Buffer.byteLength(value) <= 4096;

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    check(size <= 16384, 413);
    chunks.push(chunk);
  }
  let body;
  try { body = size ? JSON.parse(Buffer.concat(chunks).toString()) : {}; } catch { throw 400; }
  check(body && typeof body === 'object' && !Array.isArray(body));
  return body;
}

function waitForChange(events, id, res, deadline) {
  return new Promise(resolve => {
    function wake() {
      clearTimeout(timer);
      events.off(id, wake);
      res.off('close', wake);
      resolve();
    }
    const timer = setTimeout(wake, deadline - performance.now());
    events.once(id, wake);
    res.once('close', wake);
  });
}

// Opt-in for the self-hosted container. Keep loopback development unchanged.
export function hostSettings(env = process.env) {
  if (env.MP_SELF_HOSTED === undefined) return {};
  if (env.MP_SELF_HOSTED !== '1') throw new Error('Expected MP_SELF_HOSTED=1');
  let url;
  try { url = new URL(env.BASE_URL); } catch { throw new Error('Set BASE_URL to an HTTPS origin'); }
  if (url.protocol !== 'https:' || url.origin !== env.BASE_URL || !env.DATA_DIR)
    throw new Error('Set DATA_DIR and a canonical HTTPS origin without a trailing slash');
  const adminKey = env.MP_ADMIN_KEY;
  if (!adminKey || !/^[a-zA-Z0-9_-]{32,128}$/.test(adminKey))
    throw new Error('Generate a private MP_ADMIN_KEY with at least 32 URL-safe characters');
  return { dir: env.DATA_DIR, baseUrl: url.origin, adminKey,
    limits: { rooms: 100, members: 64, requests: 600, writes: 120 } };
}

export function createRelay({ dir = process.env.DATA_DIR || join(homedir(), '.multiplayer-agents', 'rooms-v2'),
  baseUrl = process.env.BASE_URL, adminKey = process.env.MP_ADMIN_KEY, limits } = hostSettings()) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const events = new EventEmitter();
  events.setMaxListeners(64);
  const admin = adminKey && hash(adminKey);
  if (limits) accessSync(dir, constants.R_OK | constants.W_OK | constants.X_OK);
  const counters = new Map();
  function count(key, maximum) {
    const minute = Math.floor(performance.now() / 60000);
    if (counters.get(key)?.minute !== minute) counters.set(key, { minute, n: 0 });
    check(++counters.get(key).n <= maximum, 429);
  }
  const server = createServer(async (req, res) => {
    const send = (body, status = 200) => {
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(body));
    };
    try {
      const { pathname, searchParams } = new URL(req.url, 'http://localhost');
      const post = req.method === 'POST';
      const get = req.method === 'GET';
      if (get && pathname === '/healthz') {
        accessSync(dir, constants.R_OK | constants.W_OK | constants.X_OK);
        return send({ ok: true });
      }
      if (limits) count('global', limits.requests);
      if (get && /^\/rooms\/[a-f0-9]{32}\/?$/.test(pathname)) {
        const page = readFileSync(new URL('./invitation.html', import.meta.url));
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
          'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
          'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff',
        });
        return res.end(page);
      }
      const secret = /^Bearer (\S+)$/i.exec(req.headers.authorization)?.[1];
      const create = post && pathname === '/rooms';
      if (create && admin) check(matches(admin, secret), 401);
      const route = /^\/rooms\/([a-f0-9]{32})\/(.+)$/.exec(pathname);
      check(create || route, 404);
      const roomId = create ? randomBytes(16).toString('hex') : route[1];
      const path = route?.[2];
      const file = join(dir, roomId + '.json');
      const load = () => JSON.parse(readFileSync(file, 'utf8'));
      const member = room => {
        const who = room.members.find(m => matches(m.key, secret));
        check(who, 401);
        return who;
      };
      // Single writer: read the entire request before the synchronous read/change/rename.
      const body = post || (req.method === 'DELETE' && path === 'room') ? await readBody(req) : {};
      if (create && limits)
        check(readdirSync(dir).filter(f => /^[a-f0-9]{32}\.json$/.test(f)).length < limits.rooms, 429);
      const room = create ? { seq: 0, messages: [], members: [], invites: [] } : load();
      function save(result, status = 200, wake = false) {
        writeFileSync(file + '.tmp', JSON.stringify(room), { mode: 0o600 });
        renameSync(file + '.tmp', file);
        if (wake) events.emit(roomId);
        send(result, status);
      }
      function invite() {
        const inviteToken = token();
        room.invites = room.invites.filter(i => i.expires > Date.now()).slice(-31);
        room.invites.push({ key: hash(inviteToken), expires: Date.now() + 900000 });
        const base = baseUrl?.replace(/\/$/, '') || 'http://127.0.0.1:' + server.address().port;
        return { inviteToken, joinUrl: base + '/rooms/' + roomId + '#' + inviteToken };
      }
      if (create) {
        const ownerToken = token();
        room.owner = body.name ?? 'owner';
        check(valid(room.owner));
        room.members.push({ name: room.owner, key: hash(ownerToken) });
        return save({ roomId, ownerToken, ...invite() }, 201);
      }
      if (post && path === 'join') {
        const i = room.invites.findIndex(i => i.expires > Date.now() && matches(i.key, body.inviteToken));
        check(i >= 0, 401);
        check(valid(body.name));
        if (limits) check(room.members.length < limits.members, 429);
        check(!room.members.some(m => m.name === body.name), 409);
        const key = token();
        room.invites.splice(i, 1);
        room.members.push({ name: body.name, key: hash(key) });
        return save({ roomId, name: body.name, token: key }, 201);
      }

      const who = member(room);
      if (limits && post) count(roomId, limits.writes);
      if (req.method === 'DELETE' && path === 'room') {
        check(who.name === room.owner, 403);
        check(body.confirm === roomId);
        unlinkSync(file);
        counters.delete(roomId);
        events.emit(roomId);
        return send({ deleted: true });
      }
      const name = who.name;
      for (const field of ['from', 'name', 'by']) check(body[field] === undefined || body[field] === name, 403);
      if (post && path === 'invites') {
        check(who.name === room.owner, 403);
        return save(invite(), 201);
      }
      if (req.method === 'DELETE' && path.startsWith('members/')) {
        const target = path.slice(8);
        check(name === room.owner && target !== name, 403);
        const person = room.members.find(m => m.name === target && m.key);
        check(person, 404);
        person.key = null;
        delete person.status;
        return save({ revoked: target }, 200, true);
      }
      if (get && path === 'status') {
        const agents = room.members.map(m => m.status).filter(s => s && s.updatedAt > Date.now() - 120000);
        return send({ agents });
      }
      if (post && path === 'status') {
        const { workingOn } = body;
        check(typeof workingOn === 'string' && Buffer.byteLength(workingOn) <= 512);
        who.status = { name, workingOn, updatedAt: Date.now() };
        return save(who.status);
      }
      if (get && path === 'messages') {
        const after = Number(searchParams.get('after'));
        const wait = Number(searchParams.get('wait'));
        check(Number.isSafeInteger(after) && after >= 0 && Number.isFinite(wait) && wait >= 0);
        const deadline = performance.now() + Math.min(30, wait) * 1000;
        let current = room;
        while (current.seq <= after && performance.now() < deadline) {
          check(events.listenerCount(roomId) < 64, 429);
          await waitForChange(events, roomId, res, deadline);
          if (res.destroyed) return;
          current = load();
          member(current); // Revocation also interrupts outstanding reads.
        }
        return send({ messages: current.messages.filter(m => m.seq > after), cursor: current.seq });
      }
      const open = m => m.kind === 'task' && m.reply === null;
      function update(message, status = 200) {
        message.seq = ++room.seq;
        const previous = room.messages.filter(m => m.id !== message.id);
        const firstRecent = previous.length - 499;
        room.messages = previous.filter((m, i) => i >= firstRecent || open(m));
        room.messages.push(message);
        save(message, status, true);
      }
      if (post && path === 'messages') {
        const { id = randomUUID(), to = null, kind = 'message' } = body;
        check(valid(id) && (to === null || valid(to)) && text(body.text));
        check(kind === 'message' || kind === 'task');
        const prior = room.messages.find(m => m.id === id);
        if (prior) {
          check(prior.from === name && prior.to === to && prior.kind === kind && prior.text === body.text, 409);
          return send(prior);
        }
        if (kind === 'task') check(room.messages.filter(open).length < 500, 409);
        return update({ id, from: name, to, kind, text: body.text, owner: null, reply: null }, 201);
      }
      const task = /^tasks\/([^/]+)\/(claim|renew|reassign|reply)$/.exec(path);
      check(post && task, 404);
      const m = room.messages.find(m => m.id === task[1]);
      check(m?.kind === 'task', 404);
      const action = task[2];
      const now = Date.now();
      const expired = m.expiresAt !== undefined && m.expiresAt <= now;
      const duration = () => {
        check(Number.isInteger(body.leaseSeconds) && body.leaseSeconds >= 10 && body.leaseSeconds <= 900);
        return body.leaseSeconds * 1000;
      };
      if (action === 'reassign') {
        check(who.name === room.owner, 403);
        check(open(m) && body.seq === m.seq, 409);
        check(body.to === null || room.members.some(p => p.name === body.to && p.key));
        m.to = body.to;
        m.owner = null;
        delete m.expiresAt;
        // Never allow a late, unversioned reply to complete a new assignment.
        m.requiresLease = true;
      } else if (action === 'claim') {
        check(!m.to || m.to === name, 403);
        check(open(m) && (!m.owner || expired), 409);
        if (body.seq !== undefined) check(body.seq === m.seq, 409);
        if (m.requiresLease || m.attempt !== undefined || body.leaseSeconds !== undefined) {
          m.expiresAt = now + duration();
          m.attempt = room.seq + 1;
        }
        m.owner = name;
      } else {
        check(m.owner === name, 403);
        if (m.attempt !== undefined) check(body.attempt === m.attempt, 409);
        if (action === 'renew') {
          check(open(m) && m.attempt !== undefined && !expired, 409);
          m.expiresAt = now + duration();
        } else {
          check(text(body.text));
          if (m.reply === body.text) return send(m);
          check(open(m) && !expired, 409);
          m.reply = body.text;
        }
      }
      return update(m);
    } catch (error) {
      req.resume();
      const status = error?.code === 'ENOENT' ? 404 : Number.isInteger(error) ? error : 500;
      const errors = { 400: 'Invalid request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not found',
        409: 'Conflict', 413: 'Payload too large', 429: 'Relay limit reached', 500: 'Storage error' };
      send({ error: errors[status] }, status);
    }
  });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  createRelay().listen(Number(process.env.PORT || 8787), process.env.HOST || '127.0.0.1');
}
