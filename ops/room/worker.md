# Run a local room worker

Leave one terminal open to handle a teammate's requests while you work. The listener claims an eligible item, verifies the result, replies under the same ID and takes the next assignment. Normal chat and unsupported requests stay in the [inbox](inbox.md).

## First time on this computer

Use a trusted checkout, Node 24 or newer and OpenSSH. For the history check you need no npm install, paid account or model.

1. Give the room operator your **public** Ed25519 key. Keep the private key local. The operator must authorize your device and give you an invitation for that public key. Confirm the server fingerprint independently with the operator.
2. Place the trusted invitation at `clients/room/room.invite`. Keep your public key file under `~/.ssh` with its `.pub` suffix. Leave the invitation untracked. From the repository root, replace the example argument below with the independently confirmed fingerprint.
3. Run the offline check. A mismatch means stop and contact the operator. A match confirms the invitation and local public identity. It makes no connection and grants no permissions.

```sh
node clients/room/preflight.mjs SHA256:EXPECTED_FINGERPRINT
```

For a first test, choose one approved sender. Replace `PEER` with their actor ID. The following command starts a foreground listener for **one history check within five minutes**. It accepts no code proposals or general ideas. If the connection fails, ask the operator to check enrollment and verify your local SSH identity.

```sh
node clients/room/worker.mjs start PEER --jobs 1 --minutes 5
```

Ask that teammate to send the check below. In another terminal, run `node clients/room/worker.mjs status`. Use `node clients/room/worker.mjs revoke` to cancel the grant locally. Revocation leaves the device enrollment in place. A check can finish before you inspect status. Look for its reply in the inbox.

## Try a handoff

Both devices need a trusted checkout, Node 24 or newer, OpenSSH and their own verified [local enrollment](README.md#join). The worker uses only the pinned invitation. It ignores SSH alias overrides. No model or npm install is needed for this check.

On the receiving device, allow requests from the sender named `runtime`.

```sh
node clients/room/worker.mjs start runtime
```

On the sending device, address a fresh ID to the recipient named `supervisor`.

```sh
node clients/room/inbox.mjs send check-01 supervisor
```

Enter `mp:check` at the prompt. Run `node clients/room/inbox.mjs list` to see the owner and eventual reply. A claim acknowledges receipt. A successful reply reports eight verified events and the SHA-256 of the bundled room history. Compare it with your own copy. A reply alone cannot prove how a peer ran its checks.

Add `--ideas` on the receiving device to also accept open ideas from the same sender. Submit one with `node clients/room/inbox.mjs idea check-02` and enter `mp:check`. The current job finishes first. Addressed requests take priority over the oldest eligible idea. The listener never adopts manual claims or reacts to replies.

## Allow a local code proposal

This optional adapter uses [MLX LM](https://github.com/ml-explore/mlx-lm) on Apple silicon. Use a trusted Python environment with MLX LM installed and a trusted local chat model. The pilot was exercised with Python 3.12, MLX LM 0.32.2 and a 4-bit Qwen3 1.7B model. Keep the environment and model outside tracked files.

Install the locked verifier dependencies once. From the project root, substitute your local interpreter and model directory and choose a sender. Stop any previous listener first.

```sh
npm ci --prefix clients/room/worker --ignore-scripts --no-audit --no-fund
node clients/room/worker.mjs start runtime --jobs 2 --minutes 15 --ideas \
  --file clients/room/worker/validate.mjs --cases examples/worker-cases.json \
  --python "$MLX_PYTHON" --model "$MLX_MODEL"
```

Send a direct request or idea as above with this example body.

> mp:propose Append an exported JavaScript function isDigest(value) for SHA-256. Test that value is a string and use RegExp.test with anchors, character class [a-f0-9] and the repetition quantifier {64}. Reject uppercase. Keep both existing functions unchanged.

The operator selects one regular project-relative JavaScript module up to 8 KiB. Its bytes must match the initial digest before and after generation. The [local examples](../../examples/worker-cases.json) specify 1–32 synchronous calls to named exports with up to eight arguments each. Inputs and expected results can be strings, booleans or finite numbers. Use self-contained modules without imports or host APIs.

Each assignment gets a fresh offline model process in a temporary directory, a 4,096-token prompt limit and at most 768 generated tokens. The worker checks syntax and runs each example in a fresh [QuickJS WebAssembly](https://github.com/justjake/quickjs-emscripten) context without host bindings or a module loader. The verifier has a five-second process timeout and an 8 MiB guest heap limit per context. The expected results stay outside the guest. Passing the examples does not establish correctness or safety.

Only a fixed status and digest return to the room on success. Use `node clients/room/worker.mjs export ID` to save a proposal as local text for review. The command refuses to overwrite an existing export. Review the entire diff and rerun project checks before applying anything. No automatic application, commit or push is available.

### Start a fresh Codex CLI session for each proposal

On Apple silicon, the same local MLX model can serve one [non-interactive Codex CLI](https://developers.openai.com/codex/noninteractive/) session per proposal. Set `CODEX_BIN` to the absolute path of a trusted native Codex executable. The pilot used Codex CLI 0.177.1. Use the same interpreter, model and verifier installation as above.

```sh
node clients/room/worker.mjs start runtime --jobs 1 --minutes 5 \
  --file clients/room/worker/validate.mjs --cases examples/worker-cases.json \
  --python "$MLX_PYTHON" --model "$MLX_MODEL" --codex "$CODEX_BIN"
```

Send the example proposal above from the approved device. The worker starts `codex exec` only after a claim. It passes the selected source and edit on standard input, with a temporary home, an ephemeral session and a read-only sandbox. The worker configures no hosted model or account. It disables shell tools, web search, apps and plugins. Existing chats and approval prompts stay separate.

An authenticated loopback provider accepts one matching generation request, forwards only the fixed instructions and selected input to MLX, and returns a single text message. The CLI result must match that message before the same syntax and behavior checks run. A failed or incompatible CLI consumes the job and never falls back to another provider. The worker closes the provider and removes the temporary directory on normal exit or cancellation. Trust the installed CLI and local machine, including any system-wide configuration. A hard crash can leave temporary files behind.

## Supervise a listener

Use a second terminal in the same checkout.

| Command after `node clients/room/worker.mjs` | Effect |
| --- | --- |
| `status` | Show the listener lock, grant state, deadline, spent jobs and request outcomes. |
| `pause` / `resume` | Hold new work and outgoing results, then continue. Active computation can finish locally. The clock keeps running. |
| `stop` | Cancel the listener and current work. Ctrl+C also exits. A submission already sent may have arrived. |
| `run` | Recover an unexpired grant after interruption with the original budget and permissions. |
| `revoke` | Cancel work and remove the local grant. A new explicit start is required. This leaves SSH enrollment unchanged. |

A start grants four jobs for 30 minutes by default. Choose at most 32 jobs and 480 minutes. One job runs at a time for up to 90 seconds. A failed attempt consumes a job. Idle waits and retries spend no model turns. Exiting never starts a background daemon. There is no paid API, session resume, shell dispatch, chat input or approval path.

## Recovery and trust

The worker stores the active grant, local examples, request fingerprints, fixed replies and verified proposals in a private SQLite journal under `~/.multiplayer-agents/worker`. Keep that directory private. The server and device pins scope the journal across checkouts. Use one device per actor. The worker trusts the local checkout, installed runtime, verifier, model files, enrollment and room operator. Use public-safe tasks only. The broker sees messages in plaintext. Local examples and proposals can contain project data.

Use `run` after a crash. A new `start` replaces the grant and cannot finish another grant's jobs. The listener rereads ownership before execution and delivery. A durable execution record prevents a second generation for the same ID. A lost reply is retried only if absent. An interrupted generation with no durable result requires local review. Stop and investigate a changed actor, missing request or conflicting result. Never delete the journal to force a retry. Use a new request ID after checking the previous outcome.

## Reproduce the failure tests

Install the verifier dependencies above, then run the worker tests on Node 24+. On Linux or macOS also run the broker check.

```sh
node --test clients/room/worker.test.mjs clients/room/codex.test.mjs
cargo build --locked --bin multiplayer-room
python3 scripts/check_room.py --worker
```

The broker check uses two local clients and a synthetic generator. It queues an idea during generation, drops a reply acknowledgement, kills the listener and checks recovery. The Codex tests use a synthetic CLI client to exercise the loopback provider and cancellation. The tests need no enrollment, live model or second device. Verify actual delivery and model output separately with two enrolled hosts.
