"use strict";
const el = id => document.getElementById(id);
function node(tag, value = "", cls = "") {
  const child = document.createElement(tag);
  child.className = cls;
  child.textContent = value;
  return child;
}

let events, cursor, timer, incidents, expanded;
function describe(e) {
  switch (e.event) {
    case "started": return e.tasks.length + " tasks · " + e.agents.length + " agents";
    case "assigned": case "failed": case "expired": case "completed":
      return e.task + " · " + e.agent + " #" + e.attempt + (e.event === "completed" ? " → " + e.result : "");
    case "online": return e.agent;
    case "finished": return e.outcome;
    case "rejected": return e.reason;
    default: return "";
  }
}

function load(raw, name) {
  stop();
  const recording = Replay.parse(raw);
  el("receipt").hidden = true;
  el("receipt").open = false;
  el("expected").value = "";
  el("comparison").textContent = "";
  el("digest").textContent = "";
  events = recording.events;
  expanded = null;
  incidents = events.filter(e => ["failed", "expired", "rejected"].includes(e.event));
  el("incidents").hidden = !incidents.length;
  el("error").textContent = "";
  el("warnings").textContent = recording.warnings.join(" ");
  el("name").textContent = name;
  el("step").max = events.length;
  el("total").textContent = events.length + " events";
  const list = document.createDocumentFragment();
  for (const e of events) {
    const button = node("button");
    button.append(node("code", String(e.seq).padStart(2, "0")));
    const detail = node("span");
    detail.append(node("b", e.event), node("span", describe(e)));
    button.append(detail);
    button.onclick = () => seek(e.seq);
    list.append(button);
  }
  el("events").replaceChildren(list);
  cursor = 0;
  render(events.length);
}

function timeline(run) {
  const byDeveloper = new Map();
  for (const agent of run.agents.values()) {
    if (!byDeveloper.has(agent.developer)) byDeveloper.set(agent.developer, []);
    byDeveloper.get(agent.developer).push(agent);
  }
  const chart = el("timeline");
  chart.replaceChildren();
  for (const [developer, agents] of byDeveloper) {
    const group = node("div", developer, "developer");
    chart.append(group);
    for (const agent of agents) {
      const row = node("div", "", "lane");
      const label = node("div", agent.id, "agent");
      label.append(node("span", agent.offline ? "Offline" : agent.active ? "Working" : "Idle"));
      label.title = agent.capabilities.join(", ");
      const track = node("div", "", "track");
      track.style.backgroundSize = (100 / events.length) + "% 100%";
      for (const item of agent.history) {
        const description = item.task + " #" + item.attempt;
        const bar = node("button", description, item.status);
        bar.style.left = (item.start - 1) * 100 / events.length + "%";
        bar.style.width = (1 + (item.end ?? cursor) - item.start) * 100 / events.length + "%";
        bar.title = description + " · " + item.status + " · events " + item.start + "–" + (item.end ?? cursor);
        bar.setAttribute("aria-label", bar.title);
        bar.onclick = () => seek(item.end ?? item.start);
        track.append(bar);
      }
      const marker = node("div", "", "marker");
      marker.style.left = cursor * 100 / events.length + "%";
      track.append(marker);
      row.append(label, track);
      if (agent.history.length) {
        const labels = agent.history.map(a => a.task + " #" + a.attempt + " · " + a.status);
        row.append(node("small", labels.join(" / "), "lane-history"));
      }
      chart.append(row);
    }
  }
  if (!byDeveloper.size) chart.append(node("p", "No agents recorded."));
}

function details(run, task) {
  const row = node("tr", "", "details");
  const cell = node("td");
  cell.colSpan = 5;
  cell.append(node("strong", Replay.explain(run, task).reason));
  for (const id of task.needs) {
    const result = run.tasks.get(id).winner?.result;
    cell.append(node("div", id + " → " + (result || "Pending")));
  }
  for (const item of task.history) {
    const end = item.end ?? cursor;
    const label = "#" + item.attempt + " · " + item.agent + " · " + item.status + " · events " + item.start + "–" + end;
    const button = node("button", label);
    button.onclick = () => seek(item.end ?? item.start);
    cell.append(button);
  }
  row.append(cell);
  return row;
}

function render(position) {
  const panel = el("events");
  if (cursor) panel.children[cursor - 1].removeAttribute("aria-current");
  cursor = position;
  const active = panel.children[cursor - 1];
  active.setAttribute("aria-current", "step");
  if (active.offsetTop < panel.scrollTop || active.offsetTop + active.offsetHeight > panel.scrollTop + panel.clientHeight)
    panel.scrollTop = active.offsetTop - panel.clientHeight / 2;
  const run = Replay.at(events, cursor);
  if (incidents.length) {
    const next = incidents.find(e => e.seq > cursor) || incidents[0];
    el("jump").textContent = (next.seq > cursor ? "Next" : "First") + " incident · " + next.seq + " →";
    el("jump").onclick = () => seek(next.seq);
    const event = events[cursor - 1];
    if (incidents.includes(event)) {
      const why = event.event === "rejected" ? "Rejected · " + event.reason + " · no state change" :
        event.task + " #" + event.attempt + " · " + event.event;
      el("incident-count").textContent = why;
    } else {
      el("incident-count").textContent = incidents.length + (incidents.length === 1 ? " incident" : " incidents") + " in recording";
    }
  }
  el("step").value = cursor;
  el("prev").disabled = cursor === 1;
  el("next").disabled = cursor === events.length;
  el("play").disabled = events.length === 1;
  el("play").textContent = timer ? "Pause" : cursor === events.length ? "Replay" : "Play";
  el("counter").textContent = "Event " + cursor + " / " + events.length;
  el("status").textContent = run.outcome || (run.paused ? "Paused" : following ? "Live" : cursor === events.length ? "Incomplete" : "In progress");
  el("status").className = run.outcome === "success" ? "completed" : "active";
  const tasks = [...run.tasks.values()];
  el("summary").textContent = new Set([...run.agents.values()].map(a => a.developer)).size +
    " developers  ·  " + run.agents.size + " agents  ·  " + (run.lease % 3600000 === 0 ? run.lease / 3600000 + " h" : run.lease + " ms") + " lease";
  const completed = tasks.filter(t => t.winner).length;
  el("count").textContent = completed + " / " + tasks.length + " complete";
  timeline(run);
  el("tasks").replaceChildren();
  for (const t of tasks) {
    const {state, reason} = Replay.explain(run, t);
    const tr = node("tr");
    const name = node("td");
    const show = expanded === t.id;
    const toggle = node("button", (show ? "▾ " : "▸ ") + t.id, "task");
    toggle.setAttribute("aria-expanded", show);
    toggle.setAttribute("aria-label", "Inspect " + t.id);
    toggle.onclick = () => {
      stop();
      expanded = show ? null : t.id;
      const index = tasks.indexOf(t);
      render(cursor);
      el("tasks").querySelectorAll(".task")[index].focus({preventScroll:true});
    };
    name.append(toggle, node("small", t.requires));
    const owner = t.current || t.winner;
    const status = node("td");
    status.title = reason;
    status.append(node("span", state, "state " + state));
    tr.append(name, node("td", t.needs.join(", ") || "—"), status,
      node("td", owner ? owner.agent + " #" + owner.attempt : "—"), node("td", t.winner?.result ?? "—"));
    el("tasks").append(tr);
    if (show) el("tasks").append(details(run, t));
  }
}

function stop() {
  clearInterval(timer);
  timer = null;
  if (events) el("play").textContent = cursor === events.length ? "Replay" : "Play";
}
function seek(seq) { if (following) detach("Following stopped for playback."); stop(); render(seq); }
el("prev").onclick = () => seek(cursor - 1);
el("next").onclick = () => seek(cursor + 1);
el("step").oninput = e => seek(Number(e.target.value));
el("play").onclick = () => {
  if (following) detach("Following stopped for playback.");
  if (timer) return stop();
  timer = setInterval(() => {
    if (cursor + 1 === events.length) stop();
    render(cursor + 1);
  }, 900);
  render(cursor === events.length ? 1 : cursor);
};
let request = 0;
let following = false;
let pollTimer;
function detach(message = "") {
  clearTimeout(pollTimer);
  el("follow").textContent = "Follow file";
  el("notice").textContent = message;
  if (following) {
    following = false;
    request++;
    stop();
    render(cursor);
  }
}

// Cancel any pending file read before the sample loader restores the page.
el("reset").addEventListener("click", () => detach());
el("watch").hidden = typeof window.showOpenFilePicker !== "function";
el("follow").onclick = async () => {
  if (following) return detach("Following stopped. Showing the last snapshot.");
  let handle;
  const previousRequest = request;
  try {
    [handle] = await window.showOpenFilePicker({multiple:false});
  } catch (error) {
    if (error.name !== "AbortError") el("error").textContent = "Cannot follow this file. Try Open recording.";
    return;
  }
  if (previousRequest !== request) return;
  const id = ++request;
  following = true;
  stop();
  el("follow").textContent = "Stop following";
  el("notice").textContent = "Waiting for a full event. Previous view retained.";
  let previous = "";
  async function poll() {
    try {
      const file = await handle.getFile();
      if (id !== request) return;
      if (file.size > Replay.maxBytes) throw new Error("Recording too large.");
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (id !== request) return;
      const snapshot = Replay.follow(previous, bytes);
      if (snapshot) {
        const keep = previous ? expanded : null;
        load(snapshot.raw, file.name);
        previous = snapshot.raw;
        if (keep) { expanded = keep; render(cursor); }
        if (snapshot.finished) return detach("Run finished.");
        el("warnings").textContent = "";
        el("notice").textContent = "Following local file · read only";
      }
      pollTimer = setTimeout(poll, 1000);
    } catch (error) {
      if (id === request) detach("Following stopped. " + error.message);
    }
  }
  await poll();
};

el("expected").oninput = () => {
  const match = Replay.compareDigest(el("digest").textContent, el("expected").value);
  el("comparison").textContent = match;
  el("comparison").className = !match ? "" : match.startsWith("Match ") ? "completed" : "expired";
};
el("open").onclick = () => el("file").click();
el("file").onchange = async e => {
  const file = e.target.files[0];
  if (!file) return;
  detach();
  const id = ++request;
  e.target.value = "";
  try {
    if (file.size > Replay.maxBytes) throw new Error("Choose a recording up to 4 MiB.");
    const bytes = await file.arrayBuffer();
    const raw = new TextDecoder("utf-8", {fatal:true}).decode(bytes);
    // Compare the exact input, including a BOM and line endings, before any normalization.
    let digest = null;
    if (globalThis.crypto?.subtle) {
      digest = await crypto.subtle.digest("SHA-256", bytes).catch(() => null);
    }
    if (request !== id) return;
    load(raw, file.name);
    el("digest").textContent = digest
      ? Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("")
      : "Digest unavailable in this browser.";
    el("expected").disabled = !digest;
    el("receipt").hidden = false;
  } catch (error) {
    if (request === id) el("error").textContent = "Could not load " + file.name + ". " + error.message + " Previous replay retained.";
  }
};
el("reset").onclick = () => { request++; load(el("sample").textContent.trim(), el("sample").dataset.title || "Sample recording"); };
el("reset").click();
