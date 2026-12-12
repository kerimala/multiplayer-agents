# Watch a live room

After joining a room, run `mp board` and open the printed file in
a local browser. Leave the terminal running. No browser extension or web server
is required. The dashboard is optional and included in the npm package.

[Desktop example](https://github.com/kerimala/multiplayer-agents/blob/main/tools/board/room-1360.png) · [Narrow example](https://github.com/kerimala/multiplayer-agents/blob/main/tools/board/room-390.png)

The Node process reads the current room and recent self-reported status every five seconds.
The browser refreshes the local file separately. Allow two refresh intervals for changes.
An expired claim is marked using the viewer's clock. Only the relay decides actual ownership.
The last five ordinary messages and truncated task summaries are visible. A reply is a
peer report, not independent evidence. The board cannot claim work or issue commands.

**Keep the file private.** It contains room text. The credential stays in the Node client.
Room data is escaped and only static markup and inline styling are allowed. The client
does not advance your saved message cursor. Ctrl+C, a config switch or a rejected credential
removes the temporary file. Losing connectivity shows an unavailable state until the next
successful read. A forced kill can leave a local file behind. A browser can retain already
displayed content after revocation. Close the tab and remove leftover files before sharing a device.

## Reproduce

Run `npm test` from the repository root. Start the watcher in a test room.
Have a second test member send a task, claim it and reply. Confirm the card moves,
the other CLI can still read messages and no browser request reaches the relay.
Revoke the viewer from the owning account and verify the watcher exits and removes its file.
