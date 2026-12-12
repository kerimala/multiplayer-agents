import test from 'node:test';
import assert from 'node:assert/strict';
import { inspect } from './check.mjs';

const head = 'a'.repeat(40);
const target = { number: 7, head, reviewer: 'ben' };
const page = nodes => ({ nodes, pageInfo: { hasNextPage: false } });
function sample() {
  const checks = ['ubuntu', 'macos', 'windows'].map(os => ({
    name: 'Rust (' + os + '-latest)', status: 'COMPLETED', conclusion: 'SUCCESS',
    checkSuite: { app: { slug: 'github-actions' } },
  }));
  return {
    number: 7, state: 'OPEN', isDraft: false, baseRefName: 'main', headRefOid: head,
    headRepository: { nameWithOwner: 'kerimala/multiplayer-agents' }, author: { login: 'amy' },
    mergeStateStatus: 'CLEAN', reviewDecision: null, reviewThreads: page([]),
    latestReviews: page([{ author: { login: 'ben' }, state: 'APPROVED', commit: { oid: head } }]),
    commits: { nodes: [{ commit: { oid: head, statusCheckRollup: { state: 'SUCCESS', contexts: page(checks) } } }] },
  };
}

test('complete evidence requires the named independent reviewer on the current head', () => {
  assert.equal(inspect(sample(), target).ready, true);
  for (const change of [
    p => p.author.login = 'Ben', p => p.isDraft = true, p => p.state = 'CLOSED',
    p => p.baseRefName = 'other', p => p.headRefOid = 'b'.repeat(40), p => p.headRepository = null,
    p => p.mergeStateStatus = 'BEHIND', p => p.latestReviews.nodes[0].commit.oid = 'old',
    p => p.reviewThreads.nodes.push({ isResolved: false }), p => p.latestReviews.pageInfo.hasNextPage = true,
    p => p.latestReviews.nodes.push({ state: 'CHANGES_REQUESTED' }), p => p.reviewDecision = 'REVIEW_REQUIRED',
  ]) {
    const pr = sample(); change(pr);
    assert.equal(inspect(pr, target).ready, false);
  }
});
test('wrong provider, failed, missing, duplicated and truncated results block readiness', () => {
  for (const change of [
    c => c.nodes.pop(), c => c.nodes.push(c.nodes[0]), c => c.nodes[0].checkSuite.app.slug = 'other',
    c => c.nodes[1].conclusion = 'FAILURE', c => c.pageInfo.hasNextPage = true,
  ]) {
    const pr = sample();
    change(pr.commits.nodes[0].commit.statusCheckRollup.contexts);
    assert.equal(inspect(pr, target).ready, false);
  }
});
