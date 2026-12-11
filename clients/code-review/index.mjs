import { createHash, randomUUID } from 'node:crypto';

function check(value, size) {
  if (typeof value !== 'string' || Buffer.byteLength(value) > size || value.includes('\0'))
    throw new Error('Invalid or oversized text');
  return value;
}
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

// The trusted host keeps the owner function and passes distinct capabilities
// to the writer and reviewer. The file label is never used as a path.
export function reviewSession({ author, reviewer, file, original }) {
  for (const label of [author, reviewer, file]) {
    if (!check(label, 256).trim()) throw new Error('Missing local identity or file');
  }
  if (author === reviewer) throw new Error('Separate reviewer required');
  check(original, 65536);
  // Revision numbers restart at one. Give each session its own ID so delayed
  // reviews from another run cannot match even when the file is unchanged.
  const sessionId = randomUUID();
  let current, feedback, revision = 0;
  function expect(id) {
    if (!current || id !== current.id) throw new Error('Stale proposal');
  }
  function propose(replacement) {
    if (check(replacement, 65536) === original) throw new Error('No change');
    const id = digest([sessionId, author, reviewer, file, original, replacement, ++revision]);
    feedback = undefined;
    current = Object.freeze({ id, revision, author, reviewer, file, original, replacement });
    return current;
  }
  function review(id, verdict, note) {
    expect(id);
    if (feedback || !['request-edits', 'recommend'].includes(verdict) || !check(note, 4096).trim())
      throw new Error('Invalid or repeated review');
    feedback = Object.freeze({ id, reviewer, verdict, note });
    return feedback;
  }
  function accept(id, latestText) {
    expect(id);
    if (latestText !== original) throw new Error('Base changed');
    if (feedback?.verdict !== 'recommend') throw new Error('Independent review required');
    const accepted = Object.freeze({ proposal: current, review: feedback });
    current = undefined;
    return accepted;
  }
  return Object.freeze({ propose, review, accept });
}
