# Follow an active run in the supervisor dashboard

Open `clients/supervisor/index.html` in a browser with the local file picker API. Choose **Follow file** and pick the JSONL stream that a local host is appending to. The viewer reads it roughly once per second. It waits for the newline ending each event and stops at the terminal event. The file stays local. Browsers without this API retain **Open recording** for offline replay.

For a reproducible example, run this from the project root using Node 20 or newer. Select `recordings/live-example.jsonl` within the first 15 seconds.

```sh
node --input-type=module -e "
import fs from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
const rows = fs.readFileSync('docs/fixtures/room.jsonl', 'utf8').trim().split('\n');
fs.mkdirSync('recordings', {recursive:true});
const file = 'recordings/live-example.jsonl';
fs.writeFileSync(file, rows.shift() + '\n', {flag:'wx'});
await wait(15000);
for (const row of rows) { fs.appendFileSync(file, row + '\n'); await wait(2000); }
"
```

The example replays a recorded sequence at a slower pace. The viewer can also follow new v1 events from a running host. Seek or play to leave follow mode. Changes to previously displayed lines stop the watcher. The viewer reads a maximum of 4 MiB and 5,000 events. The controls affect playback only.

## Run the checks

From the repository root with Node 20 or newer, run `node --test clients/live-supervisor/index.test.mjs`. The tests use synthetic data.

## Remaining work

Connect to an authenticated room with real model workers. Exercise disconnect, catch-up, operator pause, resume and stop. Confirm that read-only viewers cannot issue commands.

## Preview

The synthetic recovery fixture after four events, with the replacement worker active.

[Desktop screenshot](follow-1400.png) · [Narrow screenshot](follow-390.png)
