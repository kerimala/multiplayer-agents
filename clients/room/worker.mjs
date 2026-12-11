import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { enrollment } from './ssh.mjs';
import { bindCode, project } from './worker/adapter.mjs';
import { isId } from './worker/validate.mjs';
import { Journal } from './worker/journal.mjs';
import { listen, snapshot } from './worker/listen.mjs';

const usage = `node clients/room/worker.mjs start PEER [--ideas] [--jobs 4] [--minutes 30]
    [--file project/module.mjs --cases EXAMPLES_JSON --python MLX_PYTHON --model MODEL_DIR
     [--codex ABSOLUTE_CLI_PATH]]
node clients/room/worker.mjs status|pause|resume|stop|run|revoke
node clients/room/worker.mjs export ID`;

function number(value, max) {
  if (!/^\d+$/.test(value) || +value < 1 || +value > max) throw new Error('Invalid budget.');
  return +value;
}

function permission(args) {
  const { positionals, values } = parseArgs({ args, allowPositionals: true, options: {
    ideas: { type: 'boolean', default: false },
    jobs: { type: 'string', default: '4' }, minutes: { type: 'string', default: '30' },
    file: { type: 'string' }, cases: { type: 'string' },
    python: { type: 'string' }, model: { type: 'string' }, codex: { type: 'string' },
  } });
  if (positionals.length !== 1 || !isId(positionals[0])) throw new Error('Invalid peer.');
  return { id: randomUUID(), project, peer: positionals[0], ideas: values.ideas, code: bindCode(values),
    jobs: number(values.jobs, 32), expires: Date.now() + number(values.minutes, 480) * 60000 };
}

async function start(action, args, device, journal) {
  journal.acquire();
  const tmp = mkdtempSync(join(tmpdir(), 'mp-listener-'));
  const stop = new AbortController();
  const cancel = () => stop.abort();
  process.once('SIGINT', cancel);
  process.once('SIGTERM', cancel);
  try {
    const query = device.connect(tmp);
    let grant;
    if (action === 'start') {
      grant = permission(args);
      journal.start(grant);
      const data = await query({ op: 'list' }, stop.signal);
      grant.actor = snapshot(data, data.actor).actor;
      if (!device.current() || !journal.activate(grant)) throw new Error('Enrollment or grant changed.');
    } else {
      grant = journal.session().grant;
      if (!grant?.actor || grant.project !== project || grant.expires <= Date.now()) throw new Error('No current grant.');
      journal.control('run');
    }
    const report = (event, id) => console.log(JSON.stringify({ event, id }));
    report('listening');
    await listen({ journal, grant, query, current: device.current, signal: stop.signal, report });
    report('stopped');
  } finally {
    process.off('SIGINT', cancel);
    process.off('SIGTERM', cancel);
    rmSync(tmp, { recursive: true, force: true });
  }
}

async function main([action, ...args]) {
  if (!action || action === '--help') return console.log(usage);
  if (action !== 'start' && args.length !== (action === 'export' ? 1 : 0)) throw new Error('Unexpected options.');
  const device = enrollment();
  const journal = new Journal(join(homedir(), '.multiplayer-agents', 'worker', device.scope));
  try {
    if (action === 'start' || action === 'run') return await start(action, args, device, journal);
    if (action === 'export') return console.log(journal.export(args[0]));
    if (action !== 'status' && !journal.control(action)) throw new Error('No matching session.');
    console.log(JSON.stringify(journal.summary()));
  } finally {
    journal.close();
  }
}

try {
  process.umask(0o077);
  await main(process.argv.slice(2));
} catch {
  // Child errors can contain arguments, connection details and model output.
  console.error('Worker unavailable. Check enrollment, local grant, budgets and other listeners. See --help.');
  process.exitCode = 1;
}
