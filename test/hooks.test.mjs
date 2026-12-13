import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const HOOKS = resolve(import.meta.dirname, '../.githooks');

function repo(terms) {
  const dir = mkdtempSync(join(tmpdir(), 'hooks-'));
  const git = (...a) => execFileSync('git', a, { cwd: dir });
  git('init', '-q');
  git('config', 'user.name', 't');
  git('config', 'user.email', 't@example.test');
  git('config', 'core.hooksPath', HOOKS);
  const list = join(dir, '..', `${dir.split('/').pop()}-terms`);
  if (terms !== undefined) writeFileSync(list, terms);
  const commit = (msg) => spawnSync('git', ['commit', '-q', '-m', msg], { cwd: dir, encoding: 'utf8', env: { ...process.env, PRIVATE_TERMS_FILE: list } });
  const add = (path, text) => {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), text);
    git('add', path);
  };
  return { add, commit };
}

test('a clean commit goes through', () => {
  const r = repo('# private names\nSecretProject\n\n');
  r.add('src/a.txt', 'nothing to see\n');
  assert.equal(r.commit('add a').status, 0);
});

test('a staged file that mentions a private name stops the commit, case-insensitively, with its line', () => {
  const r = repo('SecretProject\n');
  r.add('src/a.txt', 'one\nsee secretproject docs\n');
  const res = r.commit('add a');
  assert.equal(res.status, 1);
  assert.match(res.stderr, /src\/a\.txt, line 2/);
  assert.match(res.stderr, /Remove it, stage the change, and commit again/);
});

test('a private name in a file path stops the commit', () => {
  const r = repo('SecretProject\n');
  r.add('notes/secretproject-plan.md', 'fine\n');
  const res = r.commit('add notes');
  assert.equal(res.status, 1);
  assert.match(res.stderr, /secretproject-plan\.md \(file path\)/);
});

test('a private name in the commit message stops the commit', () => {
  const r = repo('SecretProject\n');
  r.add('a.txt', 'fine\n');
  const res = r.commit('port from SecretProject');
  assert.equal(res.status, 1);
  assert.match(res.stderr, /commit message mentions a private/);
});

test('a missing names list stops the commit and says where to create it', () => {
  const r = repo(undefined);
  r.add('a.txt', 'fine\n');
  const res = r.commit('add a');
  assert.equal(res.status, 1);
  assert.match(res.stderr, /No private names list at/);
});
