// Display counts only. The session, selected file, prompts, peer IDs, proposals
// and replies stay on the worker device. One launch controls just one grant.
export function workerSession({ journal, current, project }) {
  const grant = journal.session().grant;
  if (!grant?.actor || grant.project !== project || !current()) throw new Error('Start a local worker first.');
  function inspect(operation) {
    // The listener can replace a grant between requests. Check and act in a
    // single transaction so an old browser cannot pause the next operator.
    journal.db.exec(operation ? 'BEGIN IMMEDIATE' : 'BEGIN');
    try {
      if (!current() || journal.session().grant?.id !== grant.id) {
        return operation ? false : { state: 'detached', count: 0, rows: [] };
      }
      const { mode, listening, spent, limit, jobs } = journal.summary();
      const state = mode === 'active' ? 'running' : mode;
      if (operation) {
        const allowed = state === 'running' ? ['pause', 'stop'] :
          state === 'paused' ? ['resume', 'stop'] : [];
        return allowed.includes(operation) && !!journal.control(operation);
      }
      const done = jobs.filter(job => job.phase === 'done').length;
      return { state, count: 0, rows: [], worker: {
        spent, limit, listening, done, pending: jobs.length - done,
        review: jobs.filter(job => job.review).length,
      } };
    } catch (error) {
      journal.db.exec('ROLLBACK');
      throw error;
    } finally {
      if (journal.db.isTransaction) journal.db.exec('COMMIT');
    }
  }
  return {
    snapshot: after => after === 0 ? inspect() : null,
    control: op => ['pause', 'resume', 'stop'].includes(op) && inspect(op),
    close: () => journal.close(),
  };
}
