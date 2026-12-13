// `agent-morning setup`: checks the terminal side, then serves the setup page on
// 127.0.0.1 with a random key and opens it in the browser.
import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { preflight } from './setup/preflight.mjs';
import { createHandlers } from './setup/handlers.mjs';
import { createSetupServer, listen } from './setup/server.mjs';

// Never throws: a missing command answers with code 127.
const exec = (cmd, args) => new Promise((resolve) => {
  execFile(cmd, args, { encoding: 'utf8' }, (err, stdout) => {
    if (!err) resolve({ code: 0, stdout });
    else resolve({ code: err.code === 'ENOENT' ? 127 : typeof err.code === 'number' ? err.code : 1, stdout: stdout ?? '' });
  });
});

const check = await preflight({ exec, nodeVersion: process.versions.node });
for (const line of check.lines) console.log(line);
if (!check.ok) process.exit(1);

function run(cmd, args, { cwd, input } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (c) => { stdout += c; });
    child.stderr.setEncoding('utf8').on('data', (c) => { stderr += c; });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    child.stdin.on('error', () => {});
    child.stdin.end(input ?? '');
  });
}
const strict = (cmd, cwd) => async (args, { input } = {}) => {
  const r = await run(cmd, args, { cwd, input });
  if (r.code !== 0) throw new Error((r.stderr || `${cmd} ${args[0]} failed`).trim());
  return r.stdout;
};

// Claude runs with no tools in an empty folder, so it can only answer from the prompt.
async function runClaude(args, input) {
  const empty = mkdtempSync(join(tmpdir(), 'agent-morning-claude-'));
  try {
    const r = await run('claude', args, { cwd: empty, input });
    return { code: r.code, stdout: r.stdout };
  } catch {
    return { code: 127, stdout: '' };
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
}

const handlers = createHandlers({
  dir: check.dir,
  repo: check.repo,
  gh: strict('gh', check.dir),
  git: strict('git', check.dir),
  runClaude,
  spawn,
  platform: process.platform,
  claudeBin: 'claude',
});

const key = randomBytes(32).toString('hex');
const server = createSetupServer({ handlers, pageDir: fileURLToPath(new URL('./setup/page/', import.meta.url)), key });
let port;
try {
  port = await listen(server);
} catch (e) {
  console.log(`✗ ${e.message}`);
  process.exit(1);
}
const url = `http://localhost:${port}/setup?k=${key}`;
console.log('');
console.log(`Setup is running at ${url}`);
console.log('Ctrl+C to stop');

if (process.env.AGENT_MORNING_NO_OPEN !== '1') {
  const opener = process.platform === 'darwin' ? 'open' : 'xdg-open';
  try {
    const child = spawn(opener, [url], { stdio: 'ignore', detached: true });
    child.on('error', () => {});
    child.unref();
  } catch {
    // The URL is printed above.
  }
}
