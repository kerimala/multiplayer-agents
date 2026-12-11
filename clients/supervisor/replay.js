// Local protocol v1. Keep file parsing and state transitions independent of the UI.
"use strict";
const Replay = (() => {
  const maxBytes = 4 * 1024 * 1024;
  const text = x => typeof x === "string" && x.length > 0;
  const number = x => Number.isSafeInteger(x) && x > 0;
  const object = x => x !== null && typeof x === "object" && !Array.isArray(x);
  function check(condition, message) {
    if (!condition) throw new Error(message);
  }

  function plan(items, limit, valid) {
    check(Array.isArray(items) && items.length > 0 && items.length <= limit, "Invalid plan size.");
    const map = new Map();
    for (const item of items) {
      check(object(item) && text(item.id) && valid(item) && !map.has(item.id), "Invalid or duplicate plan entry.");
      map.set(item.id, {...item});
    }
    return map;
  }

  function advance(run, e) {
    check(!run.outcome, "Event after finished.");
    if (!run.tasks) {
      check(e.event === "started" && number(e.lease_ms), "Expected a started event and a positive lease.");
      const agents = plan(e.agents, 256, a => text(a.developer) && Array.isArray(a.capabilities) && a.capabilities.every(text));
      const tasks = plan(e.tasks, 1024, t => text(t.requires) && Array.isArray(t.needs) && t.needs.every(text));
      for (const t of tasks.values()) {
        check(t.needs.every(id => tasks.has(id)), "Unknown dependency.");
        // Assign every mutable field here, ignoring recording-supplied state.
        Object.assign(t, {attempt: 0, current: null, winner: null, history: []});
      }
      for (const agent of agents.values()) Object.assign(agent, {active: null, offline: false, history: []});
      Object.assign(run, {agents, tasks, lease: e.lease_ms});
      return;
    }
    const task = run.tasks.get(e.task);
    const agent = run.agents.get(e.agent);
    switch (e.event) {
      case "started": throw new Error("Recording contains more than one run.");
      case "assigned": {
        check(agent && task && agent.capabilities.includes(task.requires) && !run.paused && !agent.offline && !agent.active &&
          !task.winner && !task.current && number(e.attempt) && e.attempt > task.attempt,
          "Invalid assignment or reused attempt.");
        check(object(e.inputs) && Object.keys(e.inputs).length === task.needs.length &&
          task.needs.every(id => Object.hasOwn(e.inputs, id) && run.tasks.get(id).winner?.result === e.inputs[id]),
          "Dependency inputs do not match accepted results.");
        const attempt = {task: e.task, agent: e.agent, attempt: e.attempt, start: e.seq, status: "active"};
        task.attempt = e.attempt;
        task.current = agent.active = attempt;
        agent.history.push(attempt);
        task.history.push(attempt);
        break;
      }
      case "completed":
      case "expired":
      case "failed": {
        const attempt = task?.current;
        check(attempt && attempt === agent?.active && attempt.attempt === e.attempt, "No matching live attempt.");
        if (e.event === "completed") {
          check(text(e.result), "Missing result reference.");
          attempt.result = e.result;
          task.winner = attempt;
        }
        attempt.status = e.event;
        attempt.end = e.seq;
        agent.offline = e.event === "expired";
        task.current = agent.active = null;
        break;
      }
      case "online":
        check(agent, "Unknown agent.");
        agent.offline = false;
        break;
      case "paused": run.paused = true; break;
      case "resumed": run.paused = false; break;
      case "rejected":
        check(text(e.reason), "Missing rejection reason.");
        break;
      case "finished":
        check(["success", "stopped", "exhausted"].includes(e.outcome), "Unknown outcome.");
        check(e.outcome !== "success" || [...run.tasks.values()].every(t => t.winner),
          "Success reported with incomplete tasks.");
        run.outcome = e.outcome;
        for (const t of run.tasks.values()) {
          if (!t.current) continue;
          Object.assign(t.current, {status: "stopped", end: e.seq});
          run.agents.get(t.current.agent).active = null;
          t.current = null;
        }
        break;
      default: return "Unknown event ignored";
    }
  }

  function parse(raw) {
    check(raw.length <= maxBytes, "Recording too large.");
    const events = [], warnings = [], seen = new Map(), run = {};
    let line = 0, duplicates = 0;
    for (const row of raw.split(/\r?\n/)) {
      line++;
      if (!row.trim()) continue;
      try {
        const e = JSON.parse(row);
        check(object(e) && e.v === 1, "Unsupported protocol version. Expected v1.");
        check(number(e.seq) && text(e.event), "Invalid sequence or event name.");
        if (seen.has(e.seq)) {
          check(seen.get(e.seq) === row.trim(), "Conflicting duplicate sequence " + e.seq + ".");
          duplicates++;
          continue;
        }
        check(e.seq === events.length + 1, "Sequence gap. Expected " + (events.length + 1) + ".");
        check(events.length < 5000, "Replay limited to 5,000 events.");
        const warning = advance(run, e);
        if (warning) warnings.push("Line " + line + ": " + warning + ".");
        events.push(e);
        seen.set(e.seq, row.trim());
      } catch (error) {
        const reason = error instanceof SyntaxError ? "Malformed or truncated JSON." : error.message;
        check(events.length, "Line " + line + ": " + reason);
        warnings.push("Replay stopped at line " + line + ". " + reason);
        break;
      }
    }
    check(events.length, "The recording is empty.");
    if (!run.outcome) warnings.push("Incomplete recording. No terminal event.");
    if (duplicates) warnings.push("Exact duplicates skipped: " + duplicates + ".");
    return {events, warnings};
  }

  function at(events, position) {
    check(number(position) && position <= events.length, "Invalid replay position.");
    const run = {};
    for (let i = 0; i < position; i++) advance(run, events[i]);
    return run;
  }
  // Explain the current snapshot only. A free agent does not guarantee a future assignment.
  function explain(run, task) {
    if (task.winner) return {state: "completed", reason: "Accepted " + task.winner.result + " at event " + task.winner.end + "."};
    if (run.outcome) return {state: "stopped", reason: "The run ended without an accepted result for this task."};
    if (task.current) return {state: "active", reason: task.current.agent + " holds attempt #" + task.current.attempt + "."};
    const missing = task.needs.filter(id => !run.tasks.get(id).winner);
    if (missing.length) return {state: "waiting", reason: "Waiting for accepted results from " + missing.join(", ") + "."};
    if (run.paused) return {state: "paused", reason: "New assignments are paused."};
    const capable = [...run.agents.values()].filter(a => a.capabilities.includes(task.requires));
    const online = capable.filter(a => !a.offline);
    const free = online.filter(a => !a.active);
    if (!capable.length) return {state: "waiting", reason: "No agent has the required capability."};
    if (!online.length) return {state: "waiting", reason: "All qualified agents are offline."};
    if (!free.length) return {state: "waiting", reason: "All online qualified agents are busy."};
    return {state: "ready", reason: "Available now: " + free.map(a => a.id).join(", ") + "."};
  }

  function compareDigest(actual, supplied) {
    const expected = supplied.trim().toLowerCase();
    if (!expected) return "";
    if (!/^[a-f0-9]{64}$/.test(expected)) return "Enter the full 64-character SHA-256.";
    return actual === expected ? "Match · identical file bytes." : "Mismatch · check which recording was shared.";
  }

  // Inspect complete, newline-terminated records only. Decode after finding the
  // last LF so an in-progress multi-byte character cannot interrupt a run.
  function follow(previous, bytes) {
    check(bytes.length <= maxBytes, "Recording too large.");
    const end = bytes.lastIndexOf(10) + 1;
    const raw = new TextDecoder("utf-8", {fatal:true}).decode(bytes.subarray(0, end));
    check(raw.startsWith(previous), "Recording changed or truncated. Reopen to follow a new run.");
    if (raw === previous) return null;
    const {events, warnings} = parse(raw);
    const warning = warnings.find(w => w !== "Incomplete recording. No terminal event.");
    check(!warning, warning);
    const finished = events.at(-1).event === "finished";
    check(!finished || end === bytes.length, "Unexpected bytes after the final event.");
    return {raw, finished};
  }

  return {parse, follow, at, explain, compareDigest, maxBytes};
})();
if (typeof module !== "undefined") module.exports = Replay;
