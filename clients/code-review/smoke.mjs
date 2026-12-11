import { exercise } from './exercise.mjs';
import { bindProviders } from '../providers/index.mjs';
import { apple, ollama } from '../providers/local.mjs';

const [binary, model, digest, port] = process.argv.slice(2);
const run = bindProviders([
  ['author', ollama({ model, digest, port: Number(port || 11434) })],
  ['reviewer', apple({ binary })],
], { calls: 4, timeoutMs: 30000 });
await exercise(run);
console.log('Two revisions independently reviewed and tested. Original untouched. Owner decision pending.');
