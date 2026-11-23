import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Workerd echoes a handled workflow rejection as an info log (workers-sdk#16887).
// The failure fixture uses a synthetic token that must never reach this output.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const vitest = path.resolve(root, '../../node_modules/vitest/vitest.mjs');

const child = spawn(
  process.execPath,
  [vitest, 'run', '--passWithNoTests', ...process.argv.slice(2)],
  { cwd: root, stdio: ['inherit', 'pipe', 'pipe'] },
);

let output = '';
const forward = (stream: NodeJS.WriteStream, chunk: Buffer) => {
  output += chunk.toString('utf8');
  stream.write(chunk);
};
child.stdout?.on('data', (chunk: Buffer) => forward(process.stdout, chunk));
child.stderr?.on('data', (chunk: Buffer) => forward(process.stderr, chunk));

child.on('close', (code) => {
  const leaked =
    output.includes('secret-token-123') ||
    output.includes('PipelineError: Processing failed in step analyze');
  if (leaked) {
    process.stderr.write(
      '\nA workflow test printed a handled rejection. The stored error stays the safe sentence, and these traces must not reach the output.\n',
    );
    process.exit(1);
  }
  process.exit(code ?? 1);
});
