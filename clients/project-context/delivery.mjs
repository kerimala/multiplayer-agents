import { X509Certificate } from 'node:crypto';
import { createServer, request } from 'node:https';
import { realpathSync } from 'node:fs';
import { snapshot, receive } from './index.mjs';

const host = '127.0.0.1';
const limit = 524288;
function identity({ cert, key, peer }) {
  const ca = new X509Certificate(peer);
  if (new X509Certificate(cert).fingerprint256 === ca.fingerprint256)
    throw new Error('Distinct device identities required');
  return { cert, key, ca: ca.toString(), minVersion: 'TLSv1.3', rejectUnauthorized: true };
}
function policy({ project, task, recipient, digest, operation }) {
  if (operation !== 'read' || !project || !task || !recipient || !/^[a-f0-9]{64}$/.test(digest))
    throw new Error('Explicit approval required');
  return Object.freeze({ project, task, recipient, digest });
}

// A single, pre-approved packet per receiver. The listener only accepts
// loopback connections (a separately approved tunnel can bridge devices).
export async function receiver(credentials, approval) {
  const approved = policy(approval);
  const options = identity(credentials);
  const pin = new X509Certificate(options.ca).fingerprint256;
  let revoked = false, accepted;
  const server = createServer({ ...options, requestCert: true, requestTimeout: 5000,
    headersTimeout: 5000, handshakeTimeout: 5000 }, (req, res) => {
    res.setHeader('Connection', 'close');
    const deny = () => res.writeHead(403).end();
    if (revoked || req.socket.getPeerCertificate().fingerprint256 !== pin ||
        req.method !== 'POST' || req.url !== '/selection' || req.headers['transfer-encoding'] ||
        !(Number(req.headers['content-length']) <= limit)) return deny();
    const chunks = [];
    req.on('error', () => res.destroy());
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      if (revoked) return deny();
      try {
        const body = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks));
        receive(body, approved);
        const status = accepted ? 200 : 201;
        accepted = body;
        res.writeHead(status).end(approved.digest);
      } catch { deny(); }
    });
  });
  server.setTimeout(5000, socket => socket.destroy());
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, host, resolve);
  });
  return Object.freeze({
    port: server.address().port,
    read: () => accepted && receive(accepted, approved),
    revoke() {
      revoked = true;
      accepted = undefined;
      server.close();
      server.closeAllConnections();
    },
  });
}

// Bind credentials, recipient and selected checkout before connecting. Re-read
// the approved Git objects on every attempt. Never upload caller-supplied bytes.
export function sender(credentials, { repo, selection, approval, port }) {
  const options = identity(credentials);
  const pin = new X509Certificate(options.ca).fingerprint256;
  const approved = policy(approval);
  const root = realpathSync(repo);
  const scope = structuredClone(selection);
  const controller = new AbortController();
  let active = false;
  async function send() {
    controller.signal.throwIfAborted();
    if (active) throw new Error('Transfer pending');
    const { body } = snapshot(root, scope);
    receive(body, approved);
    if (Buffer.byteLength(body) > limit) throw new Error('Oversized transfer');
    active = true;
    try {
      return await new Promise((resolve, reject) => {
        const req = request({ ...options, host, port, path: '/selection', method: 'POST',
          headers: { 'Content-Length': Buffer.byteLength(body) }, agent: false,
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]),
          checkServerIdentity: (_, cert) => cert.fingerprint256 === pin ? undefined : new Error('Unexpected receiver'),
        }, res => {
          let ack = '';
          res.on('error', reject);
          res.on('data', chunk => {
            if (ack.length + chunk.length > 64) return res.destroy(new Error('Invalid receipt'));
            ack += chunk.toString('utf8');
          });
          res.on('end', () => {
            if (![200, 201].includes(res.statusCode) || ack !== approved.digest)
              return reject(new Error('Selection refused'));
            resolve(res.statusCode === 201 ? 'accepted' : 'already accepted');
          });
        });
        req.on('error', reject);
        req.end(body);
      });
    } finally { active = false; }
  }
  return Object.freeze({ send, revoke: () => controller.abort() });
}
