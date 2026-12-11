// One trusted host owns one CLI process. Only this file writes to its stdin.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { isAbsolute } from 'node:path';
import replay from '../supervisor/replay.js';

export function createRun({binary, plan, worker}) {
  if (!isAbsolute(binary) || !isAbsolute(plan) || typeof worker !== 'function')
    throw new TypeError('Expected absolute binary and plan paths and a trusted worker.');

  const rows = [], pending = new Map();
  let child, bytes = 0, state = 'ready', deadline, killTimer;
  const terminal = () => ['success', 'stopped', 'exhausted', 'error'].includes(state);

  function cancel(task) {
    pending.get(task)?.abort();
    pending.delete(task);
  }
  function finish(outcome) {
    state = outcome;
    clearTimeout(deadline);
    for (const task of pending.keys()) cancel(task);
    if (outcome === 'error') child?.kill();
  }

  function send(command) {
    if (child.stdin.writable) child.stdin.write(JSON.stringify(command) + '\n');
    else finish('error');
  }

  async function assign(event) {
    const {agent, task, attempt} = event;
    const controller = new AbortController();
    pending.set(task, controller);
    const {signal} = controller;
    let result;
    try {
      result = await worker(Object.freeze({...event, inputs: Object.freeze({...event.inputs})}), signal);
    } catch {
      // Neither provider diagnostics nor model output belong in the event stream.
    }
    if (signal.aborted) return;
    if (typeof result === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(result))
      send({op: 'complete', task, agent, attempt, result});
    else send({op: 'fail', task, agent, attempt});
  }

  function accept(line) {
    if (terminal()) return;
    try {
      bytes += Buffer.byteLength(line) + 1;
      if (bytes > replay.maxBytes || rows.length >= 5000) return finish('error');
      const event = JSON.parse(line);
      if (event.v !== 1 || event.seq !== rows.length + 1) return finish('error');
      rows.push(line);
      if (event.event === 'finished') return finish(event.outcome);
      if (state === 'stopping') return;
      switch (event.event) {
        case 'started': state = 'running'; break;
        case 'paused': state = 'paused'; break;
        case 'resumed': state = 'running'; break;
        case 'assigned': void assign(event); break;
        case 'completed': case 'expired': case 'failed': cancel(event.task); break;
      }
    } catch {
      finish('error');
    }
  }

  function start() {
    state = 'starting';
    child = spawn(binary, ['run', plan], {env: {}, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true});
    child.once('error', () => finish('error'));
    child.stdin.on('error', () => { if (!terminal() && state !== 'stopping') finish('error'); });
    const output = createInterface({input: child.stdout, crlfDelay: Infinity});
    output.on('line', accept);
    output.on('error', () => finish('error'));
    child.once('close', () => {
      clearTimeout(killTimer);
      if (!terminal()) finish('error');
    });
    deadline = setTimeout(() => control('stop'), 30 * 60 * 1000);
  }

  function control(op) {
    if (op === 'start' && state === 'ready') start();
    else if (op === 'pause' && state === 'running') {
      state = 'pausing';
      send({op});
    } else if (op === 'resume' && state === 'paused') {
      state = 'resuming';
      send({op});
    } else if (op === 'stop' && child && !terminal() && state !== 'stopping') {
      state = 'stopping';
      for (const task of pending.keys()) cancel(task);
      killTimer = setTimeout(() => child.kill(), 2000);
      send({op});
    } else return false;
    return true;
  }

  return {
    control,
    snapshot(after) {
      if (!Number.isSafeInteger(after) || after < 0 || after > rows.length) return null;
      return {state, count: rows.length, rows: rows.slice(after)};
    },
    close() { control('stop'); },
  };
}
