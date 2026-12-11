// Fixed synthetic fixture only. Do not execute arbitrary model output.
import { workflow } from './pipeline.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export function exerciseHost(run, original, getName) {
  return workflow({ file: 'math.mjs', original, author: 'atlas', reviewer: 'nova',
    async generate(source, signal) {
      const name = getName();
      if (!['add', 'sum'].includes(name)) throw new Error('Unknown fixture');
      const answer = await run('author', 'Fix subtraction to addition. Return a single JavaScript line, no markdown. The exported function must be called ' + name + '. Original: ' + source, signal);
      const code = answer.output.trim().replace(/^```(?:js|javascript)?\s*([\s\S]*?)\s*```$/, '$1');
      const expected = 'export function ' + name + '(a, b) { return a + b; }';
      if (code.replace(/\s/g, '') !== expected.replace(/\s/g, '')) throw new Error('Unexpected output');
      // Only the canonical host-authored template can enter the test checkout.
      return expected;
    },
    async evaluate(change, signal) {
      const answer = await run('reviewer', 'Check if this Javascript function named ' + getName() +
        ' adds two arguments. Reply only PASS or FAIL. Code: ' + change.replacement, signal);
      const ok = answer.output.trim() === 'PASS';
      return { verdict: ok ? 'recommend' : 'request-edits', note: ok ? 'Addition confirmed' : 'Check implementation' };
    },
  });
}

export async function exercise(run) {
  const cwd = mkdtempSync(join(tmpdir(), 'mp-review-'));
  const original = 'export function add(a, b) { return a - b; }';
  const file = join(cwd, 'math.mjs');
  const signal = AbortSignal.timeout(120000);
  let name, previous;
  try {
    execFileSync('git', ['init', '-q'], { cwd });
    writeFileSync(file, original);
    const host = exerciseHost(run, readFileSync(file, 'utf8'), () => name);
    for (name of ['add', 'sum']) {
      const id = await host.worker({ task: 'draft', agent: 'atlas', inputs: {} }, signal);
      if (previous) assert.throws(() => host.approve(previous, original), /Stale/);
      assert.throws(() => host.approve(id, original), /Independent/);
      const verdict = await host.worker({ task: 'review', agent: 'nova', inputs: { draft: id } }, signal);
      assert.equal(verdict, 'recommend');
      const path = join(cwd, 'candidate.mjs');
      writeFileSync(path, host.inspect().change.replacement);
      const check = "import { " + name + " as add } from './candidate.mjs';" +
        "for(const [a,b] of [[0,0],[1,2],[-1,3],[2,-3]]) if(add(a,b)!==a+b) process.exit(1);";
      execFileSync(process.execPath, ['--input-type=module', '-e', check], { cwd, env: {}, timeout: 5000 });
      assert.equal(readFileSync(file, 'utf8'), original);
      previous = id;
    }
  } finally { rmSync(cwd, { force: true, recursive: true }); }
}
