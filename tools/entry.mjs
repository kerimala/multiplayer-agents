import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// Node resolves the module's path but argv may still contain symlinks.
export function isEntry(url) {
  if (!process.argv[1]) return false;
  try { return pathToFileURL(realpathSync(process.argv[1])).href === url; }
  catch { return false; }
}
