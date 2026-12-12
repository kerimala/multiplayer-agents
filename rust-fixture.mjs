// Test process adapter only. No room logic or credentials in the npm package.
import { spawn } from 'node:child_process';
import { channel } from 'node:diagnostics_channel';
import { EventEmitter, once } from 'node:events';
import { resolve } from 'node:path';

export const binary = resolve(process.env.CARGO_TARGET_DIR || 'target', 'debug',
  process.platform === 'win32' ? 'mp-relay.exe' : 'mp-relay');

export function createRelay({ dir, adminKey = '', hosted = false }) {
  const events = new EventEmitter();
  let child, port;
  const requests = channel('undici:request:create');
  const observe = ({ request }) => {
    if (request.origin === 'http://127.0.0.1:' + port) events.emit('request', { url: request.path });
  };
  events.listen = () => {
    const env = { ...process.env, HOST: '127.0.0.1', PORT: '0', DATA_DIR: dir,
      MP_ADMIN_KEY: adminKey, BASE_URL: hosted ? 'https://rooms.example.org' : '' };
    delete env.MP_SELF_HOSTED;
    if (hosted) env.MP_SELF_HOSTED = '1';
    child = spawn(binary, [], { env, stdio: ['ignore', 'pipe', 'inherit'] });
    child.on('error', err => events.emit('error', err));
    child.once('close', () => {
      requests.unsubscribe(observe);
      if (!port) events.emit('error', new Error('Rust relay failed to start'));
    });
    child.stdout.once('data', data => {
      port = Number(data.toString().match(/127\.0\.0\.1:(\d+)/)[1]);
      requests.subscribe(observe);
      events.emit('listening');
    });
    return events;
  };
  events.address = () => ({ port });
  events.close = async callback => {
    if (child.exitCode === null && !child.signalCode) {
      const closed = once(child, 'close');
      child.kill();
      await closed;
    }
    callback?.();
  };
  return events;
}
