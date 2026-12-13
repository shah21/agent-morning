import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseGitHubRemote, preflight } from '../harness/setup/preflight.mjs';

test('parseGitHubRemote reads https, ssh and scp-style GitHub URLs and nothing else', () => {
  for (const url of ['https://github.com/alice/one.git', 'https://github.com/alice/one', 'https://github.com/alice/one/', 'git@github.com:alice/one.git', 'ssh://git@github.com/alice/one.git']) {
    assert.deepEqual(parseGitHubRemote(url), { owner: 'alice', repo: 'one' }, url);
  }
  for (const url of ['https://gitlab.com/alice/one.git', 'git@bitbucket.org:alice/one.git', '', 'https://github.com/alice', 'https://github.com.evil.example/alice/one']) {
    assert.equal(parseGitHubRemote(url), null, url);
  }
});

function fakeExec(overrides = {}) {
  const replies = {
    'git rev-parse --show-toplevel': { code: 0, stdout: '/home/alice/one\n' },
    'git remote get-url origin': { code: 0, stdout: 'git@github.com:alice/one.git\n' },
    'gh --version': { code: 0, stdout: 'gh version 2.96.0\n' },
    'gh api user --jq .login': { code: 0, stdout: 'alice\n' },
    'claude --version': { code: 0, stdout: '2.1.346 (Claude Code)\n' },
    'claude auth status': { code: 0, stdout: JSON.stringify({ loggedIn: true }) },
    ...overrides,
  };
  const calls = [];
  const exec = async (cmd, args) => {
    const key = [cmd, ...args].join(' ');
    calls.push(key);
    return replies[key] ?? { code: 127, stdout: '' };
  };
  return { exec, calls };
}

test('preflight passes inside a GitHub project with every tool signed in', async () => {
  const { exec } = fakeExec();
  const r = await preflight({ exec, nodeVersion: '22.4.0' });
  assert.equal(r.ok, true);
  assert.deepEqual(r.repo, { owner: 'alice', repo: 'one' });
  assert.equal(r.dir, '/home/alice/one');
  assert.equal(r.login, 'alice');
  assert.deepEqual(r.lines, ['✓ git repo · github.com/alice/one', '✓ node 22.4.0', '✓ gh · signed in as alice', '✓ claude · signed in']);
});

test('preflight outside a git repository stops at once with the fix line', async () => {
  const { exec, calls } = fakeExec({ 'git rev-parse --show-toplevel': { code: 128, stdout: '' } });
  const r = await preflight({ exec, nodeVersion: '22.4.0' });
  assert.equal(r.ok, false);
  assert.deepEqual(r.lines, ['✗ Run this inside your project folder.', '  cd path/to/your-project && npx agent-morning setup']);
  assert.equal(calls.length, 1);
});

test('preflight without a GitHub remote tells the user how to put the project on GitHub', async () => {
  const expected = ['✓ git repo', "✗ This project isn't on GitHub yet. Put it there first:", '  gh repo create --source . --private --push', 'Then run setup again.'];
  const none = await preflight({ exec: fakeExec({ 'git remote get-url origin': { code: 2, stdout: '' } }).exec, nodeVersion: '22.4.0' });
  assert.equal(none.ok, false);
  assert.deepEqual(none.lines, expected);
  const gitlab = await preflight({ exec: fakeExec({ 'git remote get-url origin': { code: 0, stdout: 'https://gitlab.com/alice/one.git\n' } }).exec, nodeVersion: '22.4.0' });
  assert.deepEqual(gitlab.lines, expected);
});

test('preflight names the missing or signed-out tool', async () => {
  const last = async (overrides, nodeVersion = '22.4.0') => {
    const r = await preflight({ exec: fakeExec(overrides).exec, nodeVersion });
    assert.equal(r.ok, false);
    return r.lines.at(-1);
  };
  assert.equal(await last({}, '20.11.0'), '✗ agent-morning needs Node 22 or newer. You have 20.11.0.');
  assert.equal(await last({ 'gh --version': { code: 127, stdout: '' } }), "✗ The GitHub CLI isn't installed. Install it from https://cli.github.com, then run setup again.");
  assert.equal(await last({ 'gh api user --jq .login': { code: 1, stdout: '' } }), "✗ You're not signed in to GitHub. Run gh auth login, then run setup again.");
  assert.equal(await last({ 'claude --version': { code: 127, stdout: '' } }), "✗ Claude Code isn't installed. Install it from https://claude.com/claude-code, then run setup again.");
  const signedOut = "✗ You're not signed in to Claude. Run claude auth login, then run setup again.";
  assert.equal(await last({ 'claude auth status': { code: 0, stdout: JSON.stringify({ loggedIn: false }) } }), signedOut);
  assert.equal(await last({ 'claude auth status': { code: 0, stdout: 'not json' } }), signedOut);
  assert.equal(await last({ 'claude auth status': { code: 1, stdout: '' } }), signedOut);
});
