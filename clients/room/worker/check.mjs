// The proposal runs only in a WebAssembly guest. No module loader, callbacks,
// host objects, test expectations or capabilities are given to the guest.
import variant from '@jitl/quickjs-wasmfile-release-sync';
import { newQuickJSWASMModuleFromVariant } from 'quickjs-emscripten-core';
import { readFileSync } from 'node:fs';

const { proposal, cases } = JSON.parse(readFileSync(0, 'utf8'));
const engine = await newQuickJSWASMModuleFromVariant(variant);
const deadline = Date.now() + 1000;
for (const { fn, args, expect } of cases) {
  const guest = engine.newContext();
  guest.runtime.setMemoryLimit(8 * 1024 * 1024);
  guest.runtime.setMaxStackSize(256 * 1024);
  guest.runtime.setInterruptHandler(() => Date.now() > deadline);
  const namespace = guest.unwrapResult(guest.evalCode(proposal, 'proposal.mjs', { type: 'module' }));
  const target = guest.getProp(namespace, fn);
  const inputs = args.map(value => guest.unwrapResult(guest.evalCode(JSON.stringify(value))));
  const answer = guest.unwrapResult(guest.callFunction(target, guest.undefined, inputs));
  if (guest.typeof(answer) !== typeof expect || guest.dump(answer) !== expect) process.exit(1);
  for (const handle of [answer, ...inputs, target, namespace, guest]) handle.dispose();
}
process.stdout.write('checked');
