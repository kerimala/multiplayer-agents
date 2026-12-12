#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import {
  claimTask, createRoom, getStatus, joinRoom, loadConfig, mintInvite,
  normalizeServerUrl, readMessages, reassignTask, renewTask, replyTask, revokeMember, saveConfig,
  sendMessage, setStatus,
} from './client.mjs';
import { startMcpServer } from './mcp.mjs';
import { createRelay } from './relay.mjs';

const VALUE_FLAGS = new Set(['name', 'to', 'id', 'after', 'seconds', 'seq', 'attempt', 'lease']);
const BOOL_FLAGS = new Set(['task', 'help', 'open']);
const USAGE = [
  'Usage: mp <command> [options]',
  '  serve                                      Start the room relay server',
  '  create [serverUrl] [--name <name>]         Create a room and save owner config',
  '  join <joinUrl> --name <name>               Join a room with a one-time invite',
  '  invite                                     Mint a fresh one-time join command',
  '  revoke <name>                              Revoke a room member (owner only)',
  '  send <text> [--to <n>] [--task] [--id <i>] Send a message or task',
  '  read [--after <seq>]                       Read messages after cursor',
  '  wait [--after <seq>] [--seconds <n>]       Long-poll for new messages',
  '  claim <msgId> [--lease <seconds> --seq <n>] Claim a task, optionally for 10-900 seconds',
  '  renew <msgId> --attempt <n> --lease <seconds> Extend an active lease',
  '  reassign <msgId> --seq <n> (--to <name> | --open)  Change assignment (owner only)',
  '  reply <msgId> <text> [--attempt <n>]       Reply to a claimed task',
  '  status [workingOn]                         Set your status or list active agents',
  '  mcp                                        Run the stdio MCP server',
].join('\n');

function parseArgs(argv) {
  const pos = [], flags = {};
  let end = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (end || !arg.startsWith('-') || arg === '-') { pos.push(arg); continue; }
    if (arg === '--') { end = true; continue; }
    if (arg === '-h') { flags.help = true; continue; }
    if (!arg.startsWith('--')) throw new Error(`Unknown option: ${arg}`);
    const eq = arg.indexOf('=');
    const key = eq > 0 ? arg.slice(2, eq) : arg.slice(2);
    if (BOOL_FLAGS.has(key) && eq < 0) { flags[key] = true; continue; }
    if (VALUE_FLAGS.has(key)) {
      const val = eq > 0 ? arg.slice(eq + 1) : argv[++i];
      if (val === undefined) throw new Error(`Missing value for --${key}`);
      flags[key] = val;
      continue;
    }
    throw new Error(`Unknown option: ${arg}`);
  }
  return { pos, flags };
}

function positive(value, key) {
  if (!/^[1-9][0-9]*$/.test(value) || !Number.isSafeInteger(Number(value)))
    throw new Error('Expected a positive integer for --' + key);
  return Number(value);
}

function leaseSeconds(flags) {
  const seconds = positive(flags.lease, 'lease');
  if (seconds < 10 || seconds > 900) throw new Error('Lease must be 10-900 seconds');
  return seconds;
}

const formatMsg = m =>
  `#${m.seq} [${m.kind}:${m.id}] ${m.from}${m.to ? ` -> ${m.to}` : ''}${m.owner ? ` (owner:${m.owner})` : ''}${m.owner && m.expiresAt && !m.reply ? ` (attempt:${m.attempt} expires:${m.expiresAt})` : ''}: ${m.text}${m.reply ? ` | reply: ${m.reply}` : ''}`;

async function run(argv) {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === '-h' || cmd === '--help') { console.log(USAGE); return cmd ? 0 : 1; }
  const { pos, flags } = parseArgs(rest);
  if (flags.help) { console.log(USAGE); return 0; }

  const taskFlags = new Map([
    ['claim', ['seq', 'lease']], ['renew', ['attempt', 'lease']],
    ['reply', ['attempt']], ['reassign', ['seq', 'to', 'open']],
  ]);
  for (const key of Object.keys(flags)) {
    if (taskFlags.has(cmd) ? !taskFlags.get(cmd).includes(key) : ['lease', 'attempt', 'seq', 'open'].includes(key))
      throw new Error('Unexpected option for ' + cmd + ': --' + key);
  }

  if (cmd === 'serve') {
    const host = process.env.HOST || '127.0.0.1';
    const server = createRelay();
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(Number(process.env.PORT || 8787), host, () => {
        const displayHost = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
        process.stderr.write(`Relay listening on http://${displayHost}:${server.address().port}\n`);
        const stop = () => { server.closeAllConnections(); server.close(() => resolve()); };
        process.once('SIGINT', stop);
        process.once('SIGTERM', stop);
      });
    });
    return 0;
  }
  if (cmd === 'mcp') { await startMcpServer(); return 0; }

  if (cmd === 'create') {
    const serverUrl = normalizeServerUrl(pos[0] || process.env.MP_SERVER || 'http://127.0.0.1:8787');
    const name = flags.name || 'owner';
    const res = await createRoom(serverUrl, { name, adminKey: process.env.MP_ADMIN_KEY });
    saveConfig({ serverUrl, roomId: res.roomId, name, token: res.ownerToken, owner: true, cursor: 0 });
    console.log(`Created room ${res.roomId} as ${name}.\nmp join '${res.joinUrl}' --name <peer>`);
    return 0;
  }
  if (cmd === 'join') {
    if (!pos[0] || !flags.name) throw new Error('Usage: mp join <joinUrl> --name <name>');
    const res = await joinRoom(pos[0], flags.name);
    saveConfig({ serverUrl: res.serverUrl, roomId: res.roomId, name: res.name, token: res.token, owner: false, cursor: 0 });
    console.log([
      `Joined room ${res.roomId} as ${res.name}.`,
      'MCP setup (Claude Code / Codex / Cursor / T3 Code):',
      '  claude mcp add multiplayer-agents -- mp mcp',
      '  codex mcp add multiplayer-agents -- mp mcp',
      '  JSON (Cursor / T3 Code): {"mcpServers":{"multiplayer-agents":{"command":"mp","args":["mcp"]}}}',
    ].join('\n'));
    return 0;
  }

  const cfg = loadConfig();
  if (cmd === 'invite') {
    const { joinUrl } = await mintInvite(cfg);
    console.log(`mp join '${joinUrl}' --name <peer>`);
  } else if (cmd === 'revoke') {
    if (!pos[0]) throw new Error('Usage: mp revoke <name>');
    console.log(`Revoked ${(await revokeMember(cfg, pos[0])).revoked}.`);
  } else if (cmd === 'send') {
    const text = pos.join(' ');
    if (!text) throw new Error('Usage: mp send <text> [--to <name>] [--task] [--id <id>]');
    console.log(formatMsg(await sendMessage(cfg, { text, to: flags.to, kind: flags.task ? 'task' : 'message', id: flags.id })));
  } else if (cmd === 'read' || cmd === 'wait') {
    const after = flags.after !== undefined ? Number(flags.after) : (cfg.cursor ?? 0);
    const total = cmd === 'wait' ? (flags.seconds !== undefined ? Number(flags.seconds) : 30) : 0;
    if (!Number.isFinite(total) || total < 0) throw new Error('--seconds must be a non-negative number');
    const deadline = Date.now() + total * 1000;
    let res;
    do {
      const wait = cmd === 'wait' ? Math.min(30, Math.max(0, (deadline - Date.now()) / 1000)) : 0;
      res = await readMessages(cfg, { after, wait });
    } while (cmd === 'wait' && !res.messages.length && deadline - Date.now() > 50);
    if (res.cursor > (cfg.cursor ?? 0)) saveConfig({ ...cfg, cursor: res.cursor });
    if (!res.messages.length) console.log(`No new messages (cursor ${res.cursor}).`);
    for (const m of res.messages) console.log(formatMsg(m));
  } else if (cmd === 'claim') {
    if (pos.length !== 1) throw new Error('Usage: mp claim <msgId> [--lease <seconds> --seq <n>]');
    const leased = flags.lease !== undefined || flags.seq !== undefined;
    const options = leased ? { leaseSeconds: leaseSeconds(flags), seq: positive(flags.seq, 'seq') } : {};
    const task = await claimTask(cfg, pos[0], options);
    if (leased && (!task.attempt || !task.expiresAt))
      throw new Error('Relay did not confirm a lease. Inspect the claim before starting work.');
    console.log(formatMsg(task));
  } else if (cmd === 'renew') {
    if (pos.length !== 1) throw new Error('Expected one task ID');
    console.log(formatMsg(await renewTask(cfg, pos[0], positive(flags.attempt, 'attempt'), leaseSeconds(flags))));
  } else if (cmd === 'reassign') {
    if (pos.length !== 1 || Boolean(flags.open) === (flags.to !== undefined) || flags.to === '')
      throw new Error('Usage: mp reassign <msgId> --seq <n> (--to <name> | --open)');
    console.log(formatMsg(await reassignTask(cfg, pos[0], positive(flags.seq, 'seq'), flags.open ? null : flags.to)));
  } else if (cmd === 'reply') {
    const [msgId, ...words] = pos;
    const text = words.join(' ');
    if (!msgId || !text) throw new Error('Usage: mp reply <msgId> <text>');
    console.log(formatMsg(await replyTask(cfg, msgId, text,
      flags.attempt === undefined ? undefined : positive(flags.attempt, 'attempt'))));
  } else if (cmd === 'status') {
    if (pos.length) {
      const res = await setStatus(cfg, pos.join(' '));
      console.log(`${res.name}: ${res.workingOn}`);
    } else {
      const { agents } = await getStatus(cfg);
      if (!agents.length) console.log('No active agents.');
      for (const a of agents) console.log(`${a.name}: ${a.workingOn}`);
    }
  } else {
    throw new Error(`Unknown command: ${cmd}`);
  }
  return 0;
}

const isMain = () => {
  try { return Boolean(process.argv[1]) && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; }
  catch { return false; }
};

if (isMain()) {
  run(process.argv.slice(2))
    .then(code => { if (code) process.exitCode = code; })
    .catch(err => { process.stderr.write(`Error: ${err?.message || err}\n`); process.exitCode = 1; });
}
