use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet, VecDeque};

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Plan {
    pub agents: Vec<Agent>,
    pub tasks: Vec<Task>,
    pub lease_ms: u64,
    #[serde(default = "attempt_limit")]
    pub max_attempts: u32,
}

fn attempt_limit() -> u32 {
    3
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Agent {
    pub id: String,
    pub developer: String,
    pub capabilities: Vec<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Task {
    pub id: String,
    pub requires: String,
    #[serde(default)]
    pub needs: Vec<String>,
}

// Labels and artifact references are identifiers, never instructions or paths.
pub(crate) fn valid_id(s: &str) -> bool {
    (1..=64).contains(&s.len())
        && s.as_bytes()[0].is_ascii_alphanumeric()
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-_.".contains(&c))
}

fn unique_labels(labels: &[String], limit: usize) -> bool {
    labels.len() <= limit
        && labels.iter().all(|s| valid_id(s))
        && labels.iter().collect::<BTreeSet<_>>().len() == labels.len()
}

impl Plan {
    pub fn validate(&self) -> Result<(), &'static str> {
        if !(1..=256).contains(&self.agents.len()) || !(1..=1024).contains(&self.tasks.len()) {
            return Err("expected 1..256 agents and 1..1024 tasks");
        }
        if !(10..=86_400_000).contains(&self.lease_ms) || !(1..=10).contains(&self.max_attempts) {
            return Err("expected lease_ms in 10..86400000 and max_attempts in 1..10");
        }
        let mut ids = BTreeSet::new();
        let mut available = BTreeSet::new();
        for agent in &self.agents {
            if !valid_id(&agent.id)
                || !valid_id(&agent.developer)
                || !ids.insert(&agent.id)
                || agent.capabilities.is_empty()
                || !unique_labels(&agent.capabilities, 32)
            {
                return Err("invalid or duplicate agent or capability");
            }
            available.extend(&agent.capabilities);
        }

        let mut lookup = BTreeMap::new();
        for (i, task) in self.tasks.iter().enumerate() {
            if !valid_id(&task.id)
                || lookup.insert(&task.id, i).is_some()
                || !unique_labels(&task.needs, 64)
            {
                return Err("invalid task, repeated identifier or invalid dependencies");
            }
            if !available.contains(&task.requires) {
                return Err("no agent provides a required capability");
            }
        }

        // Kahn's algorithm accepts dependencies in any order, including forward references.
        let mut remaining = Vec::new();
        let mut children = vec![vec![]; self.tasks.len()];
        let mut ready = VecDeque::new();
        for (i, task) in self.tasks.iter().enumerate() {
            remaining.push(task.needs.len());
            if task.needs.is_empty() {
                ready.push_back(i);
            }
            for dep in &task.needs {
                let &parent = lookup.get(dep).ok_or("unknown dependency")?;
                children[parent].push(i);
            }
        }
        let mut visited = 0;
        while let Some(i) = ready.pop_front() {
            visited += 1;
            for &child in &children[i] {
                remaining[child] -= 1;
                if remaining[child] == 0 {
                    ready.push_back(child);
                }
            }
        }
        if visited != self.tasks.len() {
            return Err("dependency cycle");
        }
        Ok(())
    }
}
