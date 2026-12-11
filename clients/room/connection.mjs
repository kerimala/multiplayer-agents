import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import replay from '../supervisor/replay.js';

export class Disconnected extends Error {}

// Establish identity before enabling retries. An initial configuration error
// must go directly to the operator. All operations share one recovery budget.
export function roomConnection(ssh, {agent, run}, deadline) {
  const backoff = [250, 500, 1000];
  const room = command => JSON.parse(ssh('mpjoin', command).toString('utf8'));
  function check(status) {
    if (status.kind !== 'status' || status.agent !== agent || status.run !== run) {
      throw new Error('Room changed. Rejoin to inspect the new run.');
    }
    return status;
  }

  async function reconnect(error) {
    for (;;) {
      if (!(error instanceof Disconnected)) throw error;
      const wait = backoff.shift();
      if (wait === undefined || Date.now() + wait >= deadline) {
        throw new Error('Connection interrupted. Rejoin to check room status.');
      }
      console.log('Connection interrupted. Checking the same room…');
      await delay(wait);
      try {
        const status = check(room('status'));
        console.log('Reconnected as ' + agent + '.');
        return status;
      } catch (problem) { error = problem; }
    }
  }

  async function read(command) {
    for (;;) {
      try {
        if (command === 'replay') return ssh('mpviewer', 'replay');
        if (command === 'events') return ssh('mpjoin', 'events').toString('utf8');
        if (command !== 'next' && command !== 'status') throw new Error('Unknown room read.');
        const reply = room(command);
        return command === 'next' && reply.kind === 'idle' ? {kind: 'idle'} : check(reply);
      } catch (error) {
        const status = await reconnect(error);
        if (command === 'next' || command === 'status') return status;
      }
    }
  }

  async function complete(ticket, digest) {
    const report = ['complete', run, ticket.task, ticket.attempt, digest].join(' ');
    for (;;) {
      try {
        const ack = room(report);
        if (ack.kind !== 'accepted' || ack.run !== run || ack.task !== ticket.task) {
          throw new Error('Result rejected. Check room status.');
        }
        return;
      } catch (error) {
        const status = await reconnect(error);
        // Retry only the saved digest and only for the exact outstanding ticket.
        if (status.outcome === null && isDeepStrictEqual(status.assignment, ticket)) continue;

        // A lost response can mean the server already advanced to another task.
        // Match our ticket and result in the validated prefix, then confirm the
        // run again because the event stream itself carries no run identifier.
        const {events} = replay.parse(await read('events'));
        await read('status');
        const result = events[ticket.seq];
        if (!isDeepStrictEqual(events[ticket.seq - 1], ticket) ||
            result?.event !== 'completed' || result.result !== digest) {
          throw new Error('Could not confirm the submitted result. No report retried.');
        }
        return;
      }
    }
  }

  return {read, complete};
}
