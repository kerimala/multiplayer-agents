import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';

// Each CLI gets a private home, one local Responses provider and no inherited
// credentials. A fresh exec cannot answer a question in an existing session.
function configure(home, origin, instructions) {
  mkdirSync(home, { mode: 0o700 });
  const file = join(home, 'instructions.md');
  writeFileSync(file, instructions);
  writeFileSync(join(home, 'config.toml'), `model_provider = "room"
model = "local-mlx"
model_instructions_file = ${JSON.stringify(file)}
approval_policy = "never"
sandbox_mode = "read-only"
cli_auth_credentials_store = "file"
check_for_update_on_startup = false
project_doc_max_bytes = 0
web_search = "disabled"
analytics.enabled = false
history.persistence = "none"

[features]
shell_tool = false
shell_snapshot = false
apps = false
plugins = false
multi_agent = false
multi_agent_v2 = false
computer_use = false

[model_providers.room]
name = "Local MLX"
base_url = "${origin}/v1"
env_key = "MP_MODEL_AUTH"
wire_api = "responses"
requires_openai_auth = false
supports_websockets = false
request_max_retries = 0
stream_max_retries = 0
`);
}

// Only the approved instruction and final user message may reach MLX. Drop
// session metadata, other context and tool definitions supplied by the CLI.
async function decode(req, instructions, prompt) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > 131072) throw new Error('Request too large.');
    chunks.push(chunk);
  }
  const { model, stream, input, instructions: system } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  const last = input.at(-1);
  const first = input[0];
  const policy = system ?? (first?.role === 'developer' && first.content?.[0]?.text);
  if (model !== 'local-mlx' || stream !== true || policy !== instructions ||
      last?.role !== 'user' || last.content?.length !== 1 ||
      last.content[0].type !== 'input_text' || last.content[0].text !== prompt) {
    throw new Error('Unexpected Codex request.');
  }
  return { instructions: policy, ...JSON.parse(last.content[0].text) };
}

// Construct a single text item. Model bytes cannot become tool calls, further
// events, approval requests or instructions to the host.
function response(text) {
  const item = { type: 'message', id: 'msg_local', role: 'assistant', status: 'completed',
    content: [{ type: 'output_text', text, annotations: [] }] };
  const envelope = { id: 'resp_local', object: 'response' };
  return [
    { type: 'response.created', response: { ...envelope, status: 'in_progress', output: [] } },
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response: { ...envelope, status: 'completed', output: [item] } },
  ].map((event, sequence_number) =>
    'event: ' + event.type + '\ndata: ' + JSON.stringify({ ...event, sequence_number }) + '\n\n').join('');
}

export async function codexSession(dir, { instructions, source, edit }, signal, generate, invoke) {
  signal.throwIfAborted();
  const home = join(dir, 'host');
  const token = randomBytes(32).toString('hex');
  const prompt = JSON.stringify({ source, edit });
  const stop = new AbortController();
  const budget = AbortSignal.any([signal, stop.signal, AbortSignal.timeout(90000)]);
  let host, generation, proposal;
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/v1/responses' || req.headers.host !== host ||
        req.headers.authorization !== 'Bearer ' + token || req.headers.origin !== undefined) {
      return res.writeHead(403).end();
    }
    try {
      const request = await decode(req, instructions, prompt);
      budget.throwIfAborted();
      if (generation) return res.writeHead(409).end();
      generation = generate(request, budget);
      const text = await generation;
      budget.throwIfAborted();
      if (typeof text !== 'string' || !text.trim() || Buffer.byteLength(text) > 16384) {
        throw new Error('Invalid model output.');
      }
      proposal = text;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' }).end(response(text));
    } catch {
      res.writeHead(400).end();
    }
  });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    host = '127.0.0.1:' + server.address().port;
    configure(home, 'http://' + host, instructions);
    const args = ['exec', '--strict-config', '--sandbox', 'read-only', '--skip-git-repo-check',
      '--ephemeral', '--color', 'never', '-'];
    const env = { CODEX_HOME: home, MP_MODEL_AUTH: token, PATH: '/usr/bin:/bin' };
    const output = await invoke(args, prompt, env, budget);
    budget.throwIfAborted();
    if (!proposal || output.trim() !== proposal.trim()) throw new Error('Unconfirmed Codex result.');
    return proposal;
  } finally {
    stop.abort();
    server.close();
    server.closeAllConnections();
    await generation?.catch(() => {});
  }
}
