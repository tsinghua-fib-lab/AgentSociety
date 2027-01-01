// Antigravity statusLine callback. Keep the native status line and never log
// the stdin payload, which can include the account email and workspace paths.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

function capture({ conversation_id, model, context_window }, directory) {
  if (!conversation_id || !model?.id || !context_window) return;
  const { total_input_tokens: input, total_output_tokens: output } = context_window;
  if (![input, output].every(n => Number.isSafeInteger(n) && n >= 0) || !(input + output)) return;
  const id = createHash('sha256').update(conversation_id).digest('hex');
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const file = fs.openSync(path.join(directory, id + '.jsonl'), 'a+', 0o600);
  try {
    // The CLI can refresh several times per second without a new response.
    const snapshot = JSON.stringify({ input_tokens: input, output_tokens: output, model: model.id });
    const suffix = Buffer.from(snapshot.slice(1) + '\n');
    const size = fs.fstatSync(file).size;
    if (size >= suffix.length) {
      const tail = Buffer.alloc(suffix.length);
      fs.readSync(file, tail, 0, tail.length, size - tail.length);
      if (tail.equals(suffix)) return;
    }
    fs.writeSync(file, '{"timestamp":"' + new Date().toISOString() + '",' + suffix);
  } finally {
    fs.closeSync(file);
  }
}

capture(JSON.parse(fs.readFileSync(0, 'utf8')), process.argv[2]);
