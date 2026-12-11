import { createHash } from 'node:crypto';
import replay from '../supervisor/replay.js';

// An ordinary successful v1 run is insufficient. Verify the three distinct
// decisions in this pilot, including the final verifier's result reference.
export function verifyHistory(raw, source) {
  const {events, warnings} = replay.parse(raw);
  if (warnings.length || events.length !== 8 || events.at(-1)?.outcome !== 'success') {
    throw new Error('Incomplete room verification history.');
  }
  const digest = createHash('sha256').update(source).digest('hex');
  const expected = [
    ['fingerprint', 'runtime', []],
    ['check-replay', 'supervisor', ['fingerprint']],
    ['compare', 'runtime', ['fingerprint', 'check-replay']],
  ];
  for (const [i, [task, agent, dependencies]] of expected.entries()) {
    const assigned = events[1 + 2*i];
    const completed = events[2 + 2*i];
    if (assigned.event !== 'assigned' || assigned.task !== task || assigned.agent !== agent ||
        assigned.attempt !== 1 || Object.keys(assigned.inputs).length !== dependencies.length ||
        !dependencies.every(d => assigned.inputs[d] === digest) ||
        completed.event !== 'completed' || completed.task !== task || completed.agent !== agent ||
        completed.attempt !== 1 || completed.result !== digest) {
      throw new Error('Room history does not match the recording or expected assignments.');
    }
  }
  return events.length;
}
