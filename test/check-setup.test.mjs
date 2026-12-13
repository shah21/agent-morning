import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { formatCheckResult } from '../harness/lib/check-setup.mjs';

const CLI = new URL('../harness/check-setup.mjs', import.meta.url).pathname;

test('formatCheckResult reports success in one line', () => {
  assert.deepEqual(formatCheckResult({ ok: true, failed: [] }), { exitCode: 0, lines: ['✓ Your install and test commands pass.'] });
});

test('formatCheckResult turns each failure into an annotation the wizard can read', () => {
  const r = formatCheckResult({ ok: false, failed: [{ name: 'install', command: 'npm ci', exitCode: 1, timedOut: false, tail: 'npm ERR! missing lockfile\nnpm ERR! see log' }] });
  assert.equal(r.exitCode, 1);
  assert.deepEqual(r.lines, ['::error title=install failed::npm ci', 'install failed (exit 1): npm ci', '    npm ERR! missing lockfile', '    npm ERR! see log']);
  const t = formatCheckResult({ ok: false, failed: [{ name: 'test', command: 'npm test', exitCode: null, timedOut: true, tail: '' }] });
  assert.deepEqual(t.lines, ['::error title=test failed::npm test', 'test failed (timed out): npm test']);
  const esc = formatCheckResult({ ok: false, failed: [{ name: 'lint', command: 'echo 100%', exitCode: 2, timedOut: false, tail: '' }] });
  assert.equal(esc.lines[0], '::error title=lint failed::echo 100%25');
});

const ID = ['-c', 'user.name=t', '-c', 'user.email=t@example.com'];
function project(config) {
  const dir = mkdtempSync(join(tmpdir(), 'check-setup-'));
  writeFileSync(join(dir, 'agent.config.json'), JSON.stringify(config));
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
  execFileSync('git', [...ID, 'add', '-A'], { cwd: dir });
  execFileSync('git', [...ID, 'commit', '-qm', 'init'], { cwd: dir });
  execFileSync('git', ['checkout', '-q', '--detach'], { cwd: dir });
  return dir;
}

test('check-setup.mjs exits 0 for passing commands and 1 with an annotation for a failing one, on a detached checkout', () => {
  const pass = spawnSync('node', [CLI, '--project', project({ install: 'true', checks: { test: 'true' } })], { encoding: 'utf8' });
  assert.equal(pass.status, 0);
  assert.match(pass.stdout, /✓ Your install and test commands pass\./);
  const fail = spawnSync('node', [CLI, '--project', project({ install: 'true', checks: { test: 'false' } })], { encoding: 'utf8' });
  assert.equal(fail.status, 1);
  assert.match(fail.stdout, /::error title=test failed::false/);
  const usage = spawnSync('node', [CLI], { encoding: 'utf8' });
  assert.equal(usage.status, 2);
  assert.match(usage.stderr + usage.stdout, /usage: check-setup\.mjs --project <dir>/);
});
