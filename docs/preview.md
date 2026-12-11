# Review a developer preview

The CI run for a pull request or main commit produces one artifact for each runner. Select the matching operating system and CPU, extract the CI artifact, then verify the inner ZIP before opening it. The CLI runs local synthetic tasks. The standalone supervisor works in a browser even without the CLI.

On macOS or Linux run `shasum -a 256 -c *.zip.sha256` in the extracted artifact folder. In Windows PowerShell compare `Get-FileHash *.zip` with `Get-Content *.zip.sha256`. Each hash accompanies its build. A checksum catches file damage. Verify the source commit separately. Preview binaries have no distribution signature.

## First run

1. Extract the inner ZIP. Open **Supervisor.html** from the extracted folder with the network disconnected. Expect five agents, six finished tasks and the final result `package.v1`.
2. Jump to the first incident. Inspect **pages**, then the next incident. Confirm the stale reply leaves attempt 2 in control. Inspect **links** and **coverage** at the end. Both should have `pages.v2`.
3. Follow [START-HERE](START-HERE.txt) to generate another recording. Load it via **Open recording**. A closed browser tab ends the viewer. The CLI exits when the example finishes.
4. For a compatibility check, open `docs/fixtures/events.jsonl`. Its two agents finish two tasks. Choose **Load sample** to restore the five-agent demo.

## Build locally

Start at the repository root with stable Rust, Python 3.10+ and Node 20+. Run these commands on the operating system you want to test. Append `.exe` to the binary path on Windows.

```sh
cargo build --release --locked
python3 scripts/package.py --binary target/release/multiplayer
```

The builder generates a fresh demo, runs the Node replay tests, bundles a fixed list of files including dependency notices, extracts the archive and reruns the CLI and tests. The browser file contains the demo and embedded assets with content hashes. Two runs may differ because independent tasks can finish in either order. The builder reads no operator recordings, user SSH configuration or credentials.

## Maintainer release checks

- Review the merged source revision and check the matching CI run on all three platforms. Pull-request artifacts are for review only. Use a freshly built, approved revision for publication.
- Check artifact names against the actual host CPUs, run the first-run steps on each target, and verify any signatures and checksums after final packaging.
- Ship one standalone HTML file and its matching checksum alongside the native ZIPs and their checksums. Review the [draft notes](preview-notes.md) against what passed.
- CI has read-only repository permissions and retains test assets for seven days. It does not create tags, publish releases or post announcements.
