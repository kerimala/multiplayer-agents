import { reviewSession } from './index.mjs';

// One trusted host, one file, one active revision. Never route on a remote
// prompt, path or provider name. Keep the owner capability out of the worker.
export function workflow({ file, original, author, reviewer, generate, evaluate }) {
  if (typeof generate !== 'function' || typeof evaluate !== 'function' || generate === evaluate)
    throw new Error('Separate model bindings required');
  const session = reviewSession({ file, original, author, reviewer });
  let busy = false, change, decision;
  async function worker({ task, agent, inputs }, signal) {
    signal.throwIfAborted();
    if (busy) throw new Error('Busy');
    busy = true;
    try {
      if (task === 'draft' && agent === author && !Object.keys(inputs).length) {
        const replacement = await generate(original, signal);
        signal.throwIfAborted();
        change = session.propose(replacement);
        decision = undefined;
        return change.id;
      }
      if (task !== 'review' || agent !== reviewer || !change || decision ||
          Object.keys(inputs).length !== 1 || inputs.draft !== change.id)
        throw new Error('Unexpected assignment or stale input');
      const verdict = await evaluate(change, signal);
      signal.throwIfAborted();
      decision = session.review(change.id, verdict.verdict, verdict.note);
      return decision.verdict;
    } finally { busy = false; }
  }
  function inspect() { return Object.freeze({ change, decision }); }
  function approve(id, currentText) {
    if (busy) throw new Error('Busy');
    const receipt = session.accept(id, currentText);
    change = decision = undefined;
    return receipt;
  }
  return Object.freeze({ worker, inspect, approve });
}
