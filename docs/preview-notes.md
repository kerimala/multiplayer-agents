# Multiplayer Agents 0.1.0 · Developer preview

Watch five synthetic agents build a documentation site. Three builders start together. One misses its deadline. Another finishes the work, and two independent checks receive the replacement result before the site is packaged.

- Open **Supervisor.html** offline to inspect the timeline, task dependencies and retry history. Play the recording step by step or jump directly to an incident.
- Use the native CLI to validate a task graph, generate the demonstration or operate a local run over JSON Lines.
- Import a local v1 recording to investigate an incomplete task, see who held the lease and check which result downstream tasks received.

**Limits.** The CLI trusts a single local operator. The supervisor reads one file at a time, up to 4 MiB and 5,000 events. The sample uses no model providers. Remote team rooms, provider sessions and signed installers are outside this preview. Use synthetic data only.
