// Loopback only. No arbitrary routes, model credentials, room secrets or cookies.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { createRun } from './run.mjs';

const read = name => readFileSync(new URL(name, import.meta.url), 'utf8');
const supervisor = name => read('../supervisor/' + name);
const page = supervisor('index.html')
  .replace("default-src 'none'", "default-src 'none'; connect-src 'self'")
  .replace('</head>', '<link rel="stylesheet" href="live.css"><script defer src="live.js"></script></head>')
  .replace('Local replay', 'Local run')
  .replace('<main>', '<main>' + read('controls.html') + '<div id="run" hidden>')
  .replace('</main>', '</div></main>');
const assets = new Map([
  ['/', ['text/html', page]],
  ['/style.css', ['text/css', supervisor('style.css')]],
  ['/live.css', ['text/css', read('live.css')]],
  ['/view.js', ['text/javascript', supervisor('view.js')]],
  ['/replay.js', ['text/javascript', supervisor('replay.js')]],
  ['/live.js', ['text/javascript', read('live.js')]],
]);

export const demoPlan = fileURLToPath(new URL('plan.json', import.meta.url));

export async function serveRun(options) {
  return serveSession(createRun(options));
}

export async function serveSession(run) {
  const viewer = randomBytes(32).toString('base64url');
  const operator = randomBytes(32).toString('base64url');
  let origin;
  const server = createServer({requestTimeout: 5000, headersTimeout: 5000}, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Referrer-Policy', 'no-referrer');
    function reply(status, data = null, type = 'application/json') {
      res.writeHead(status, {'Content-Type': type + '; charset=utf-8'});
      res.end(type === 'application/json' ? JSON.stringify(data) : data);
    }
    if ('http://' + req.headers.host !== origin || (req.headers.origin && req.headers.origin !== origin))
      return reply(403);
    if (req.method === 'GET') {
      const file = assets.get(req.url);
      return file ? reply(200, file[1], file[0]) : reply(404);
    }
    if (req.method !== 'POST' || req.headers.origin !== origin) return reply(403);
    if (req.headers['transfer-encoding'] || req.headers['content-length'] !== '0') return reply(400);
    const incoming = Buffer.from(req.headers.authorization || '');
    const matches = token => {
      const expected = Buffer.from('Bearer ' + token);
      return incoming.length === expected.length && timingSafeEqual(incoming, expected);
    };
    const role = matches(operator) ? 'operator' : matches(viewer) ? 'viewer' : null;
    if (!role) return reply(401);
    if (req.url === '/snapshot') {
      const after = req.headers['x-after-event'] ?? '0';
      if (!/^\d{1,4}$/.test(after)) return reply(400);
      let snapshot;
      try { snapshot = run.snapshot(Number(after)); }
      catch { return reply(503); }
      return snapshot ? reply(200, {role, ...snapshot}) : reply(409);
    }
    if (role !== 'operator') return reply(403);
    if (!['/start', '/pause', '/resume', '/stop'].includes(req.url)) return reply(404);
    try { return reply(run.control(req.url.slice(1)) ? 202 : 409); }
    catch { return reply(503); }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  origin = 'http://127.0.0.1:' + server.address().port;
  return {origin, viewer, operator, close() {
    run.close();
    server.close();
    server.closeAllConnections();
  }};
}
