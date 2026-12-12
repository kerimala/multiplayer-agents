#!/usr/bin/env node
import { execFileSync, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { existsSync, realpathSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  claimTask, configPath, createRoom, getStatus, joinRoom, loadConfig, mintInvite,
  normalizeServerUrl, readMessages, replyTask, revokeMember, saveConfig,
  sendMessage, setStatus,
} from './client.mjs';
import { startMcpServer, VERSION } from './mcp.mjs';

const VALUE_FLAGS = new Set(['name', 'to', 'id', 'after', 'seconds']);
const BOOL_FLAGS = new Set(['task', 'help']);
const USAGE = [
  'Usage: mp <command> [options]',
  '  serve                                      Start the room relay server',
  '  create [serverUrl] [--name <name>]         Create a room and save owner config',
  '  connect --name <name> [codex|claude]       Paste an invite privately and optionally register MCP',
  '  doctor                                     Verify room connectivity without sending a message',
  '  board                                      Watch this room in a local browser',
  '  setup codex|claude                         Register this installation in a local coding client',
  '  join <joinUrl> --name <name>               Join a room with a one-time invite',
  '  invite                                     Mint a fresh one-time join command',
  '  revoke <name>                              Revoke a room member (owner only)',
  '  send <text> [--to <n>] [--task] [--id <i>] Send a message or task',
  '  read [--after <seq>]                       Read messages after cursor',
  '  wait [--after <seq>] [--seconds <n>]       Long-poll for new messages',
  '  claim <msgId>                              Claim a task',
  '  reply <msgId> <text>                       Reply to a claimed task',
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

const formatMsg = m =>
  `#${m.seq} [${m.kind}:${m.id}] ${m.from}${m.to ? ` -> ${m.to}` : ''}${m.owner ? ` (owner:${m.owner})` : ''}: ${m.text}${m.reply ? ` | reply: ${m.reply}` : ''}`;

async function promptInvite() {
  const sink = new Writable({ write(_chunk, _enc, done) { done(); } });
  const reader = createInterface({ input: process.stdin, output: sink, terminal: Boolean(process.stdin.isTTY) });
  if (process.stdin.isTTY) process.stderr.write('Paste the full private invitation (hidden), then press Enter: ');
  try {
    for await (const line of reader) return line.trim();
    throw new Error('No invitation received');
  } finally {
    reader.close();
    if (process.stdin.isTTY) process.stderr.write('\n');
  }
}

function setupAgent(agent) {
  if (!['codex', 'claude'].includes(agent)) throw new Error('Usage: mp setup codex|claude');
  if (process.env.MP_CONFIG) throw new Error('Custom configuration. Register mp mcp manually with the same MP_CONFIG.');
  loadConfig();
  const name = 'multiplayer-agents';
  try {
    execFileSync(agent, ['mcp', 'add', name, '--', process.execPath, fileURLToPath(import.meta.url), 'mcp'],
      { stdio: 'ignore', timeout: 20000 });
  } catch {
    throw new Error('Automatic setup failed. Check the client installation or register mp mcp manually. Membership is saved.');
  }
  console.log('Registered ' + name + '. Reopen your agent and check room_status.');
}

async function run(argv) {
  const [cmd, ...rest] = argv;
  if (cmd === '--version') { console.log(VERSION); return 0; }
  if (!cmd || cmd === '-h' || cmd === '--help') { console.log(USAGE); return cmd ? 0 : 1; }
  const { pos, flags } = parseArgs(rest);
  if (flags.help) { console.log(USAGE); return 0; }

  if (cmd === 'serve') {
    return new Promise((resolve, reject) => {
      const child = spawn(process.env.MP_RELAY_BIN || 'mp-relay', ['serve'], { stdio: 'inherit' });
      const stop = () => child.kill();
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
      child.once('error', () => reject(new Error('Install the Rust mp-relay binary or set MP_RELAY_BIN.')));
      child.once('close', (code, signal) => resolve(signal ? 1 : code));
    });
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
  if (cmd === 'doctor') {
    const cfg = loadConfig();
    try {
      const { agents } = await getStatus(cfg);
      if (!Array.isArray(agents)) throw new Error();
    } catch (error) {
      if (error.status === 401 || error.status === 403)
        throw new Error('Membership was rejected. Ask the owner to check access.');
      if (error.status === 404) throw new Error('Room unavailable. Check your selected host and room.');
      throw new Error('Could not verify the relay. Check network, HTTPS and host settings.');
    }
    console.log('Room access verified. Run room_status in your coding client to check MCP.');
    return 0;
  }
  if (cmd === 'board') {
    await import('./tools/board/watch.mjs');
    return 0;
  }
  if (cmd === 'setup') {
    if (pos.length !== 1) throw new Error('Usage: mp setup codex|claude');
    setupAgent(pos[0]);
    return 0;
  }
  if (cmd === 'connect') {
    if (!flags.name || pos.length > 1 || (pos.length && !['codex', 'claude'].includes(pos[0])))
      throw new Error('Usage: mp connect --name <name> [codex|claude]');
    if (existsSync(configPath()))
      throw new Error('Room configuration already exists. Choose a new MP_CONFIG path to keep both memberships.');
    if (pos.length && process.env.MP_CONFIG)
      throw new Error('Custom configuration. Omit the client name and register mp mcp manually with the same MP_CONFIG.');
    const invitation = await promptInvite();
    let cfg;
    try { cfg = await joinRoom(invitation, flags.name); }
    catch { throw new Error('Could not join. Check the name, server and invitation expiry. Request a fresh link if needed.'); }
    saveConfig({ ...cfg, owner: false, cursor: 0 });
    console.log('Joined. Run mp doctor to check room access.');
    if (pos.length) setupAgent(pos[0]);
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
    if (!pos[0]) throw new Error('Usage: mp claim <msgId>');
    console.log(formatMsg(await claimTask(cfg, pos[0])));
  } else if (cmd === 'reply') {
    const [msgId, ...words] = pos;
    const text = words.join(' ');
    if (!msgId || !text) throw new Error('Usage: mp reply <msgId> <text>');
    console.log(formatMsg(await replyTask(cfg, msgId, text)));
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
