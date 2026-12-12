import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repo = 'kerimala/multiplayer-agents';
// These are the protected check names, even though the current workflow runs Node tests.
const required = ['ubuntu-latest', 'macos-latest', 'windows-latest'].map(os => 'Rust (' + os + ')');
const query = `query($number:Int!) {
  repository(owner:"kerimala",name:"multiplayer-agents") {
    pullRequest(number:$number) {
      number state isDraft author { login } baseRefName headRefOid headRepository { nameWithOwner }
      mergeStateStatus reviewDecision
      latestReviews(first:100) {
        pageInfo { hasNextPage }
        nodes { author { login } state commit { oid } }
      }
      reviewThreads(first:100) { pageInfo { hasNextPage } nodes { isResolved } }
      commits(last:1) { nodes { commit { oid statusCheckRollup {
        state contexts(first:100) {
          pageInfo { hasNextPage }
          nodes { ... on CheckRun { name status conclusion checkSuite { app { slug } } } }
        }
      } } } }
    }
  }
}`;

export function inspect(pr, { number, head, reviewer }) {
  if (!Number.isSafeInteger(number) || number < 1 || !/^[a-f0-9]{40}$/.test(head) ||
      !/^[a-zA-Z0-9-]{1,39}$/.test(reviewer) || !reviewer || pr?.number !== number)
    throw new Error('Review target missing');
  const reasons = [];
  const fail = (when, message) => { if (when) reasons.push(message); };
  const last = pr.commits.nodes[0]?.commit;
  const rollup = last?.statusCheckRollup;
  const contexts = rollup?.contexts;
  fail(pr.state !== 'OPEN' || pr.isDraft, 'Requires an open, non-draft PR');
  fail(pr.baseRefName !== 'main' || pr.headRepository?.nameWithOwner !== repo, 'Unexpected repository or base');
  fail(pr.headRefOid !== head || last?.oid !== head, 'Head changed');
  fail(pr.mergeStateStatus !== 'CLEAN', 'GitHub merge state is not clean');
  fail(rollup?.state !== 'SUCCESS' || contexts?.pageInfo?.hasNextPage !== false, 'Incomplete or unsuccessful CI');
  for (const name of required) {
    const matches = contexts?.nodes?.filter(check => check?.name === name) ?? [];
    const result = matches[0];
    fail(matches.length !== 1 || result?.status !== 'COMPLETED' || result?.conclusion !== 'SUCCESS' ||
      result?.checkSuite?.app?.slug !== 'github-actions', 'Missing or ambiguous pass for ' + name);
  }
  fail(pr.reviewThreads.pageInfo.hasNextPage !== false || pr.reviewThreads.nodes.some(t => t?.isResolved !== true),
    'Unresolved or incomplete review threads');
  const reviews = pr.latestReviews;
  fail(reviews.pageInfo.hasNextPage !== false || reviews.nodes.some(r => r?.state === 'CHANGES_REQUESTED') ||
    (pr.reviewDecision != null && pr.reviewDecision !== 'APPROVED'), 'Outstanding review decision');
  const reviewerId = reviewer.toLowerCase();
  fail(!pr.author?.login || pr.author.login.toLowerCase() === reviewerId ||
    !reviews.nodes.some(r => r?.author?.login.toLowerCase() === reviewerId &&
      r.state === 'APPROVED' && r.commit?.oid === head), 'Need independent approval on this exact commit');
  return { repo, number, head, reviewer, ready: !reasons.length, reasons };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const [id, head, reviewer] = process.argv.slice(2);
    const number = Number(id);
    if (!Number.isSafeInteger(number) || number <= 0) throw new Error();
    const response = JSON.parse(execFileSync('gh', ['api', '--hostname', 'github.com', 'graphql',
      '-f', 'query=' + query, '-F', 'number=' + number],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 20000 }));
    if (response.errors) throw new Error();
    const report = inspect(response.data.repository.pullRequest, { number, head, reviewer });
    console.log(JSON.stringify(report, null, 2));
    if (!report.ready) process.exitCode = 2;
  } catch {
    console.error('Cannot verify. Check the PR number, full commit, reviewer and GitHub read access.');
    process.exitCode = 1;
  }
}
