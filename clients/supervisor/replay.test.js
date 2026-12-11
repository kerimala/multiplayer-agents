"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { parse, at } = require("./replay");
const read = file => fs.readFileSync(path.join(__dirname, file), "utf8");
const fixture = read("../../docs/fixtures/events.jsonl").trim();
const { events, warnings } = parse(fixture);
const record = list => list.map(e => JSON.stringify(e)).join("\n");

test("bundled sample matches the repository fixture and preserves the accepted attempt", () => {
  assert.equal(read("index.html").split('id="sample">')[1].split("</script>")[0].trim(), fixture);
  assert.deepEqual(warnings, []);
  assert.equal(at(events, 3).agents.get("atlas").offline, true);
  assert.equal(at(events, 4).tasks.get("pages").current.agent, "nova");
  assert.deepEqual(at(events, 4), at(events, 5));
  const run = at(events, 9);
  assert.equal(run.outcome, "success");
  assert.equal(run.tasks.get("pages").winner.result, "pages.v2");
  assert.equal(run.tasks.get("index").winner.result, "index.v1");
  assert.equal(run.agents.get("atlas").history[0].status, "expired");
});

test("parallel attempts from one developer stay distinct and stop cleanly", () => {
  const started = structuredClone(events[0]);
  started.agents[1].developer = started.agents[0].developer;
  started.tasks[1].needs = [];
  const trace = [started, events[1], {...events[3], seq:3, task:"index", attempt:1},
    {v:1,seq:4,event:"paused"}, {v:1,seq:5,event:"resumed"},
    {...events[1],seq:6,event:"failed"}, {v:1,seq:7,event:"finished",outcome:"stopped"}];
  const replay = parse(record(trace));
  assert.deepEqual(replay.warnings, []);
  assert.equal(at(trace, 4).paused, true);
  assert.equal(at(trace, 4).agents.get("atlas").active.task, "pages");
  assert.equal(at(trace, 4).agents.get("nova").active.task, "index");
  assert.equal(at(trace, 7).agents.get("nova").history[0].status, "stopped");
  assert.equal(at(trace, 7).agents.get("atlas").history[0].status, "failed");
});

test("late completion cannot replace a winner or satisfy a dependency", () => {
  const invalid = {...events[5], seq:7, agent:"atlas", attempt:1, result:"pages.v1"};
  for (const e of [invalid, {...events[6], inputs:{pages:"pages.v1"}}]) {
    const replay = parse(record([...events.slice(0,6), e]));
    assert.equal(replay.events.length, 6);
    assert.equal(at(replay.events, 6).tasks.get("pages").winner.result, "pages.v2");
    assert.match(replay.warnings[0], /stopped/);
  }
});

test("exact duplicate is ignored, conflicting duplicate and sequence gap stop replay", () => {
  const lines = fixture.split("\n");
  const duplicate = parse([lines[0], ...lines].join("\n"));
  assert.deepEqual(duplicate.events, events);
  assert.match(duplicate.warnings[0], /duplicates skipped/);
  assert.match(parse(record([events[0], {...events[0],lease_ms:400}])).warnings[0], /Conflicting/);
  assert.match(parse(record([events[0],events[2]])).warnings[0], /gap/);
});

test("partial JSON, unknown events and unsupported versions are explicit", () => {
  assert.throws(() => parse(""), /empty/);
  assert.throws(() => parse('{"v":2}'), /Unsupported/);
  assert.match(parse(record(events.slice(0,3))+'\n{"v":').warnings[0], /truncated/);
  assert.match(parse(record(events.slice(0,3))).warnings[0], /Incomplete/);
  const trace = structuredClone(events);
  trace[4].event = "future-event";
  assert.match(parse(record(trace)).warnings[0], /Unknown/);
  assert.deepEqual(at(trace, 4), at(trace, 5));
});

test("identifiers are map keys and result text stays opaque", () => {
  const trace = fixture.replaceAll("pages","__proto__").replaceAll("nova","constructor")
    .replaceAll("__proto__.v2","<b>opaque</b>");
  const replay = parse(trace);
  assert.deepEqual(replay.warnings, []);
  assert.equal(at(replay.events,9).tasks.get("__proto__").winner.result,"<b>opaque</b>");
});

if (process.env.DEMO_JSONL) test("Rust site demo recovers the expired builder", () => {
  const demo = parse(fs.readFileSync(process.env.DEMO_JSONL, "utf8"));
  assert.deepEqual(demo.warnings, []);
  const run = at(demo.events, demo.events.length);
  assert.equal(run.outcome, "success");
  assert.equal(run.tasks.size, 6);
  assert.equal(run.tasks.get("pages").winner.result, "pages.v2");
  assert.equal(run.tasks.get("package").winner.result, "package.v1");
  const expired = demo.events.find(e => e.event === "expired" && e.task === "pages");
  assert.equal(expired.attempt, 1);
  const retry = run.tasks.get("pages").winner;
  assert.equal(retry.attempt, 2);
  assert.notEqual(retry.agent, expired.agent);
  const stale = demo.events.find(e => e.event === "rejected" && e.reason === "stale_attempt");
  assert.ok(expired.seq < stale.seq);
  assert.deepEqual(at(demo.events, stale.seq - 1), at(demo.events, stale.seq));
  for (const id of ["links", "coverage"]) {
    const check = demo.events.find(e => e.event === "assigned" && e.task === id);
    assert.ok(check.seq > retry.end);
    assert.equal(check.inputs.pages, "pages.v2");
  }
  const pack = demo.events.find(e => e.event === "assigned" && e.task === "package");
  assert.deepEqual(pack.inputs, {links: "links.v1", coverage: "coverage.v1"});
  assert.ok(demo.events.some(e => [...at(demo.events, e.seq).agents.values()].filter(a => a.active).length === 3));
});

test("task inspection follows the cursor through retries without revealing later results", () => {
  const {explain} = require("./replay");
  const early = at(events, 3);
  assert.match(explain(early, early.tasks.get("index")).reason, /Waiting.*pages/);
  assert.equal(explain(early, early.tasks.get("pages")).reason, "Available now: nova.");
  assert.deepEqual(early.tasks.get("pages").history.map(a => a.status), ["expired"]);
  const retry = at(events, 5);
  assert.equal(explain(retry, retry.tasks.get("pages")).state, "active");
  assert.deepEqual(retry.tasks.get("pages").history.map(a => a.status), ["expired","active"]);
  const recovered = at(events, 6);
  assert.match(explain(recovered, recovered.tasks.get("pages")).reason, /pages.v2 at event 6/);
  assert.equal(explain(recovered, recovered.tasks.get("index")).state, "ready");
});

test("separates busy workers, disconnection, pause and terminal stop", () => {
  const {explain} = require("./replay");
  const first = structuredClone(events[0]);
  first.agents.pop();
  first.tasks[1].needs = [];
  const trace = [first, events[1], events[2], {v:1,seq:4,event:"paused"}, {v:1,seq:5,event:"finished",outcome:"stopped"}];
  const replay = parse(record(trace));
  assert.deepEqual(replay.warnings, []);
  const inspect = seq => {
    const run = at(replay.events, seq);
    return explain(run, run.tasks.get("index"));
  };
  assert.match(inspect(2).reason, /busy/);
  assert.match(inspect(3).reason, /offline/);
  assert.equal(inspect(4).state, "paused");
  assert.equal(inspect(5).state, "stopped");
});

test("digest comparisons require an entire SHA-256 and tolerate copied whitespace", () => {
  const {compareDigest} = require("./replay");
  const digest = "a0".repeat(32);
  assert.match(compareDigest(digest, "  " + digest.toUpperCase() + "\n"), /^Match /);
  assert.match(compareDigest(digest, "b" + digest.slice(1)), /^Mismatch /);
  assert.match(compareDigest(digest, digest.slice(0, 63)), /64-character/);
  assert.match(compareDigest(digest, "z".repeat(64)), /64-character/);
  assert.equal(compareDigest(digest, " "), "");
});
