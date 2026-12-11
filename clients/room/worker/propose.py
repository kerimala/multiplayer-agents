"""One offline text generation. No tools, sessions, shell or approval channel."""
import json
from pathlib import Path
import re
import signal
import sys

# Also bound a generation whose parent died unexpectedly.
signal.alarm(90)

from mlx_lm import generate, load

folder = Path(sys.argv[1])
if not folder.is_dir():
    raise ValueError("A local model directory is required.")
data = json.load(sys.stdin)
model, tokenizer = load(folder, tokenizer_config={"local_files_only": True, "trust_remote_code": False})
prompt = tokenizer.apply_chat_template([
    {"role": "system", "content": "Edit a small JavaScript module. Return only the full updated module, "
                                  "without Markdown or explanations. Preserve unrelated code."},
    {"role": "user", "content": "Source:\n" + data["source"] + "\n\nEdit: " + data["edit"]},
], add_generation_prompt=True, enable_thinking=False)
if len(prompt) > 4096:
    raise ValueError("Input exceeds the context budget.")
text = generate(model, tokenizer, prompt=prompt, max_tokens=768, verbose=False).strip()
fence = re.fullmatch(r"\x60{3}(?:js|javascript|mjs)?\s*\n(.*)\n\x60{3}", text, re.DOTALL)
json.dump((fence[1] if fence else text) + "\n", sys.stdout)
