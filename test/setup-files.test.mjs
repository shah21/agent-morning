import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { selectSetupFiles, readSetupFiles, gitIgnored, LOCKFILES, isSetupFile } from '../harness/setup/setup-files.mjs';

const ID = ['-c', 'user.name=t', '-c', 'user.email=t@example.com'];
function repo(files, { symlinks = {}, forceAdd = [] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'setup-files-'));
  const git = (...a) => execFileSync('git', [...ID, ...a], { cwd: dir });
  git('init', '-q', '-b', 'main');
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(join(dir, name, '..'), { recursive: true });
    writeFileSync(join(dir, name), content);
  }
  for (const [name, target] of Object.entries(symlinks)) symlinkSync(target, join(dir, name));
  git('add', '-A');
  for (const name of forceAdd) git('add', '-f', name);
  git('commit', '-qm', 'init');
  return dir;
}

test('selectSetupFiles keeps well-known setup files by name, manifests first, never env or source files', () => {
  const tracked = ['src/index.ts', 'README.md', 'pnpm-lock.yaml', 'package.json', '.env.example', '.env', '.github/workflows/ci.yml', 'packages/web/package.json', 'Dockerfile', 'docs/README.md', 'vercel.json', '.github/dependabot.yml'];
  const picked = selectSetupFiles(tracked);
  assert.equal(picked[0], 'package.json');
  assert.deepEqual([...picked].sort(), ['.github/workflows/ci.yml', 'Dockerfile', 'README.md', 'package.json', 'pnpm-lock.yaml', 'vercel.json']);
  assert.ok(LOCKFILES.has('pnpm-lock.yaml'));
  assert.equal(isSetupFile('src/index.ts'), false);
  assert.equal(isSetupFile('.github/workflows/release.yaml'), true);
});

test('selectSetupFiles caps the list at 25 files', () => {
  const tracked = Array.from({ length: 40 }, (_, i) => `.github/workflows/w${String(i).padStart(2, '0')}.yml`);
  assert.equal(selectSetupFiles(tracked).length, 25);
});

test('readSetupFiles reads approved files and passes lockfiles by name only', async () => {
  const dir = repo({ 'package.json': '{"scripts":{"test":"vitest"}}', 'pnpm-lock.yaml': 'lockfileVersion: 9', 'README.md': '# One' });
  const r = await readSetupFiles({ root: dir, paths: ['package.json', 'README.md', 'pnpm-lock.yaml'] });
  assert.deepEqual(r.files, [{ path: 'package.json', content: '{"scripts":{"test":"vitest"}}' }, { path: 'README.md', content: '# One' }]);
  assert.deepEqual(r.nameOnly, ['pnpm-lock.yaml']);
  assert.deepEqual(r.blocked, []);
});

test('readSetupFiles refuses everything on the block list, whatever the request says', async () => {
  const outsideDir = mkdtempSync(join(tmpdir(), 'setup-outside-'));
  const outside = join(outsideDir, 'secret.txt');
  writeFileSync(outside, 'TOP SECRET');
  const dir = repo(
    {
      'package.json': '{}',
      '.env.example': 'API_KEY=',
      'deploy.pem': 'KEY',
      '.npmrc': '//registry.npmjs.org/:_authToken=abc',
      'src/app.js': 'code',
      '.gitignore': 'Makefile\n',
      Makefile: 'test:\n\ttrue\n',
      Dockerfile: 'x'.repeat(70 * 1024),
      'compose.yaml': 'a\u0000b',
    },
    { symlinks: { 'README.md': outside }, forceAdd: ['Makefile'] },
  );
  const paths = ['package.json', '.env.example', 'deploy.pem', '.npmrc', 'src/app.js', '../secret.txt', outside, 'README.md', 'Makefile', 'Dockerfile', 'compose.yaml', 'Cargo.toml'];
  const r = await readSetupFiles({ root: dir, paths });
  assert.deepEqual(r.files.map((f) => f.path), ['package.json']);
  assert.deepEqual(Object.fromEntries(r.blocked.map((b) => [b.path, b.reason])), {
    '.env.example': 'env',
    'deploy.pem': 'key',
    '.npmrc': 'key',
    'src/app.js': 'not-setup-file',
    '../secret.txt': 'outside',
    [outside]: 'outside',
    'README.md': 'symlink',
    Makefile: 'ignored',
    Dockerfile: 'oversized',
    'compose.yaml': 'binary',
    'Cargo.toml': 'missing',
  });
  assert.ok(!JSON.stringify(r).includes('TOP SECRET'));
  assert.ok(!JSON.stringify(r).includes('_authToken'));
});

test('readSetupFiles refuses a setup file reached through a symlinked directory', async () => {
  const outsideDir = mkdtempSync(join(tmpdir(), 'setup-outside-'));
  mkdirSync(join(outsideDir, 'workflows'));
  writeFileSync(join(outsideDir, 'workflows', 'ci.yml'), 'TOP SECRET');
  const dir = repo({ 'package.json': '{}' }, { symlinks: { '.github': outsideDir } });
  const r = await readSetupFiles({ root: dir, paths: ['.github/workflows/ci.yml'] });
  assert.deepEqual(r.files, []);
  assert.deepEqual(r.blocked, [{ path: '.github/workflows/ci.yml', reason: 'outside' }]);
});

test('gitIgnored fails closed outside a git repository', async () => {
  const notRepo = mkdtempSync(join(tmpdir(), 'setup-norepo-'));
  writeFileSync(join(notRepo, 'package.json'), '{}');
  assert.equal(await gitIgnored(notRepo)('package.json'), true);
});
