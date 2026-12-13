import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';

const BIN = new URL('../harness/agent-morning.mjs', import.meta.url).pathname;
const run = (args, cwd) => spawnSync('node', [BIN, ...args], { cwd, encoding: 'utf8', env: { ...process.env, AGENT_MORNING_NO_OPEN: '1' } });

test('package.json exposes the agent-morning command', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.deepEqual(pkg.bin, { 'agent-morning': 'harness/agent-morning.mjs' });
  assert.ok(readFileSync(BIN, 'utf8').startsWith('#!/usr/bin/env node\n'));
});

test('an unknown subcommand prints the usage', () => {
  const r = run(['launch'], tmpdir());
  assert.equal(r.status, 2);
  assert.match(r.stderr, /usage: agent-morning setup/);
});

test('setup outside a project stops with the fix line', () => {
  const r = run(['setup'], mkdtempSync(join(tmpdir(), 'setup-cli-')));
  assert.equal(r.status, 1);
  assert.match(r.stdout, /✗ Run this inside your project folder\.\n {2}cd path\/to\/your-project && npx agent-morning setup/);
});

test('setup in a repository with no GitHub remote says how to put it on GitHub', () => {
  const dir = mkdtempSync(join(tmpdir(), 'setup-cli-'));
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
  const r = run(['setup'], dir);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /✗ This project isn't on GitHub yet\. Put it there first:\n {2}gh repo create --source \. --private --push\nThen run setup again\./);
});

test('the README shows the one-line start', () => {
  assert.match(readFileSync(new URL('../README.md', import.meta.url), 'utf8'), /npx github:shah21\/agent-morning setup/);
});
