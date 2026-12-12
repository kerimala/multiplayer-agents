import { randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const ROOM_RE = /^(.*?)\/rooms\/([a-f0-9]{32})\/?$/;

export const configPath = () => process.env.MP_CONFIG || join(homedir(), '.multiplayer-agents', 'room.json');

function parseSafeUrl(raw, label) {
  let url;
  try { url = new URL(raw); } catch { throw new Error(`Invalid ${label}`); }
  const host = url.hostname.toLowerCase();
  if (url.protocol === 'http:' && !LOOPBACK.has(host)) {
    throw new Error(`Refusing insecure http:// ${label} for non-loopback host "${host}"; use https://`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error(`Unsupported protocol "${url.protocol}" in ${label}; use https:// (or http:// on loopback)`);
  }
  if (url.username || url.password || url.search) {
    throw new Error(`${label} must not contain credentials or query parameters`);
  }
  return url;
}

export function normalizeServerUrl(raw) {
  const url = parseSafeUrl(raw, 'server URL');
  if (url.hash) throw new Error('Server URL must not contain a fragment');
  return url.origin + url.pathname.replace(/\/+$/, '');
}

export function parseJoinUrl(raw) {
  const url = parseSafeUrl(raw, 'join URL');
  const match = ROOM_RE.exec(url.pathname);
  const inviteToken = url.hash.slice(1);
  if (!match || !inviteToken || /\s/.test(inviteToken)) {
    throw new Error('Join URL must look like <origin>/rooms/<32-hex-roomId>#<inviteToken>');
  }
  return { serverUrl: url.origin + match[1], roomId: match[2], inviteToken };
}

export function loadConfig(file = configPath()) {
  let raw;
  try { raw = readFileSync(file, 'utf8'); } catch (err) {
    if (err?.code === 'ENOENT') throw new Error(`No room config at ${file}. Run "mp create" or "mp join" first.`);
    throw err;
  }
  const cfg = JSON.parse(raw);
  if (!cfg?.serverUrl || !cfg?.roomId || !cfg?.token) {
    throw new Error(`Invalid room config at ${file}. Re-run "mp create" or "mp join".`);
  }
  normalizeServerUrl(cfg.serverUrl);
  return cfg;
}

export function saveConfig(cfg, file = configPath()) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  writeFileSync(tmp, JSON.stringify(cfg, null, 2) + '\n', { mode: 0o600 });
  try { chmodSync(tmp, 0o600); } catch { /* Windows ignores POSIX mode bits */ }
  renameSync(tmp, file);
  return file;
}

function assertId(value, label) {
  if (typeof value !== 'string' || !ID_RE.test(value)) {
    throw new Error(`Invalid ${label}: expected 1-64 ASCII letters, digits, underscores, or hyphens`);
  }
}

async function request(baseUrl, path, { method = 'GET', token, body, timeoutMs = 15000 } = {}) {
  const base = normalizeServerUrl(baseUrl);
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${base}${path}`, {
    method, headers, redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const raw = await res.text();
  let data;
  try { data = raw ? JSON.parse(raw) : {}; } catch { data = { error: raw.slice(0, 200) }; }
  if (!res.ok) {
    const err = new Error(data?.error ? `HTTP ${res.status}: ${data.error}` : `HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

function roomBase(cfg) {
  if (!/^[a-f0-9]{32}$/.test(cfg.roomId)) throw new Error('Invalid roomId');
  return `/rooms/${cfg.roomId}`;
}

export async function createRoom(serverUrl, { name, adminKey } = {}) {
  if (name !== undefined) assertId(name, 'name');
  return request(serverUrl, '/rooms', {
    method: 'POST', token: adminKey || undefined, body: name !== undefined ? { name } : {},
  });
}

export async function joinRoom(joinUrl, nameOrOpts) {
  const name = typeof nameOrOpts === 'string' ? nameOrOpts : nameOrOpts?.name;
  assertId(name, 'name');
  const { serverUrl, roomId, inviteToken } = parseJoinUrl(joinUrl);
  const res = await request(serverUrl, `/rooms/${roomId}/join`, { method: 'POST', body: { name, inviteToken } });
  return { ...res, serverUrl };
}

export async function mintInvite(cfg) {
  return request(cfg.serverUrl, `${roomBase(cfg)}/invites`, { method: 'POST', token: cfg.token, body: {} });
}

export async function revokeMember(cfg, name) {
  assertId(name, 'member name');
  return request(cfg.serverUrl, `${roomBase(cfg)}/members/${name}`, { method: 'DELETE', token: cfg.token });
}

export async function sendMessage(cfg, { text, to, kind, id }) {
  const body = { text };
  if (to !== undefined && to !== null) { assertId(to, 'recipient'); body.to = to; }
  if (kind !== undefined) body.kind = kind;
  if (id !== undefined) { assertId(id, 'message id'); body.id = id; }
  return request(cfg.serverUrl, `${roomBase(cfg)}/messages`, { method: 'POST', token: cfg.token, body });
}

export async function readMessages(cfg, { after = 0, wait = 0 } = {}) {
  const a = Number(after), w = Number(wait);
  if (!Number.isSafeInteger(a) || a < 0) throw new Error('after must be a non-negative integer');
  if (!Number.isFinite(w) || w < 0) throw new Error('wait must be a non-negative number');
  return request(cfg.serverUrl, `${roomBase(cfg)}/messages?after=${a}&wait=${w}`, {
    token: cfg.token, timeoutMs: (Math.min(30, w) + 15) * 1000,
  });
}

export async function claimTask(cfg, msgId, { leaseSeconds, seq } = {}) {
  assertId(msgId, 'message id');
  return request(cfg.serverUrl, `${roomBase(cfg)}/tasks/${msgId}/claim`, {
    method: 'POST', token: cfg.token, body: { leaseSeconds, seq },
  });
}

export async function renewTask(cfg, msgId, attempt, leaseSeconds) {
  assertId(msgId, 'message id');
  return request(cfg.serverUrl, `${roomBase(cfg)}/tasks/${msgId}/renew`, {
    method: 'POST', token: cfg.token, body: { attempt, leaseSeconds },
  });
}

export async function reassignTask(cfg, msgId, seq, to) {
  assertId(msgId, 'message id');
  return request(cfg.serverUrl, `${roomBase(cfg)}/tasks/${msgId}/reassign`, {
    method: 'POST', token: cfg.token, body: { seq, to },
  });
}

export async function replyTask(cfg, msgId, text, attempt) {
  assertId(msgId, 'message id');
  return request(cfg.serverUrl, `${roomBase(cfg)}/tasks/${msgId}/reply`, { method: 'POST', token: cfg.token, body: { text, attempt } });
}

export async function setStatus(cfg, workingOn) {
  return request(cfg.serverUrl, `${roomBase(cfg)}/status`, { method: 'POST', token: cfg.token, body: { workingOn } });
}

export async function getStatus(cfg) {
  return request(cfg.serverUrl, `${roomBase(cfg)}/status`, { token: cfg.token });
}
