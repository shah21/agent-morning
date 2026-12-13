import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { FILTER_PATH, tokenPipeCommand, connectClaude, secretExists } from '../harness/setup/token.mjs';

const TOKEN = `sk-ant-oat01-${'Ab9_-'.repeat(19)}x`;
const output = (token = TOKEN) => `Opening browser to sign in\r\n\u001b[32m✓\u001b[0m Long-lived authentication token created\r\r\n\r\r\nYour OAuth token (valid for 1 year):\r\r\n\r\r\n\u001b[1m${token}\u001b[22m\r\r\n\r\r\nStore this token securely. You won't be able to see it again.\r\r\n`;

function sandbox(ghExit = 0) {
  const dir = mkdtempSync(join(tmpdir(), 'setup-token-'));
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'gh'), `#!/bin/sh\necho "$@" > "$GH_ARGS"\ncat > "$GH_STDIN"\nexit ${ghExit}\n`, { mode: 0o755 });
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, TOKEN_FILTER_DISPLAY: join(dir, 'display.txt'), GH_ARGS: join(dir, 'args.txt'), GH_STDIN: join(dir, 'stdin.txt') };
  const read = (f) => (existsSync(join(dir, f)) ? readFileSync(join(dir, f), 'utf8') : null);
  return { env, read };
}

function runFilter(input, ghExit = 0) {
  const s = sandbox(ghExit);
  const r = spawnSync('perl', [FILTER_PATH, 'alice/one'], { input, env: s.env, encoding: 'utf8' });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, display: s.read('display.txt'), ghArgs: s.read('args.txt'), ghStdin: s.read('stdin.txt') };
}

test('the filter sends exactly the token to gh secret set and never shows it', () => {
  const r = runFilter(output());
  assert.equal(r.status, 0);
  assert.equal(r.ghStdin, TOKEN);
  assert.equal(r.ghArgs.trim(), 'secret set CLAUDE_CODE_OAUTH_TOKEN --repo alice/one');
  assert.match(r.display, /Your OAuth token/);
  assert.match(r.display, /\[signed in\]/);
  assert.doesNotMatch(r.display, /sk-ant-/);
  assert.doesNotMatch(r.display, /Store this token/);
  assert.equal(r.stdout, '');
  assert.equal(r.stderr, '');
});

test('the filter holds back a split prefix so no part of the token reaches the screen', () => {
  const s = sandbox();
  const full = output();
  const cut = full.indexOf('sk-ant-') + 5;
  const r = spawnSync('sh', ['-c', '{ printf "%s" "$P1"; sleep 0.3; printf "%s" "$P2"; } | perl "$FILTER" alice/one'], {
    env: { ...s.env, P1: full.slice(0, cut), P2: full.slice(cut), FILTER: FILTER_PATH },
    encoding: 'utf8',
  });
  assert.equal(r.status, 0);
  assert.doesNotMatch(s.read('display.txt'), /sk-an/);
  assert.equal(s.read('stdin.txt'), TOKEN);
});

test('the filter refuses when there is no token or two different ones, and accepts a redrawn one', () => {
  const none = runFilter('Sign-in cancelled\n');
  assert.equal(none.status, 3);
  assert.equal(none.ghStdin, null);
  assert.match(none.display, /Couldn't find your Claude sign-in in the output\. Try again\./);

  const other = `sk-ant-oat01-${'Zz8'.repeat(30)}`;
  const two = runFilter(output() + output(other));
  assert.equal(two.status, 3);
  assert.equal(two.ghStdin, null);

  const redrawn = runFilter(output() + output());
  assert.equal(redrawn.status, 0);
  assert.equal(redrawn.ghStdin, TOKEN);
});

test('the filter passes on a gh failure', () => {
  const r = runFilter(output(), 1);
  assert.notEqual(r.status, 0);
});

test('tokenPipeCommand keeps the repo out of the shell text and uses the spike pipe per platform', () => {
  const mac = tokenPipeCommand({ repo: 'alice/one', platform: 'darwin', claudeBin: '/usr/local/bin/claude' });
  assert.equal(mac.cmd, 'bash');
  assert.deepEqual(mac.args.slice(0, 3), ['-o', 'pipefail', '-c']);
  assert.equal(mac.args[3], `script -q /dev/null sh -c 'stty cols 400 2>/dev/null; exec "$CLAUDE_BIN" setup-token' | perl "$TOKEN_FILTER" "$TOKEN_REPO"`);
  assert.deepEqual(mac.env, { CLAUDE_BIN: '/usr/local/bin/claude', TOKEN_FILTER: FILTER_PATH, TOKEN_REPO: 'alice/one' });
  const linux = tokenPipeCommand({ repo: 'alice/one', platform: 'linux' });
  assert.equal(linux.args[3], `script -q -e -c 'stty cols 400 2>/dev/null; exec "$CLAUDE_BIN" setup-token' /dev/null | perl "$TOKEN_FILTER" "$TOKEN_REPO"`);
  assert.equal(linux.env.CLAUDE_BIN, 'claude');
  assert.ok(!linux.args[3].includes('alice'));
  assert.throws(() => tokenPipeCommand({ repo: 'alice/one; rm -rf ~', platform: 'linux' }));
});

test('connectClaude runs the pipe on the terminal and only learns the exit status', async () => {
  const seen = [];
  const spawn = (cmd, args, opts) => {
    seen.push({ cmd, args, opts });
    const child = new EventEmitter();
    setImmediate(() => child.emit('exit', seen.length === 1 ? 0 : 3));
    return child;
  };
  assert.deepEqual(await connectClaude({ spawn, repo: 'alice/one', platform: 'linux' }), { connected: true });
  assert.equal(seen[0].cmd, 'bash');
  assert.equal(seen[0].opts.stdio, 'inherit');
  assert.equal(seen[0].opts.env.TOKEN_REPO, 'alice/one');
  assert.deepEqual(await connectClaude({ spawn, repo: 'alice/one', platform: 'linux' }), { connected: false });

  const broken = () => {
    const child = new EventEmitter();
    setImmediate(() => child.emit('error', new Error('ENOENT')));
    return child;
  };
  assert.deepEqual(await connectClaude({ spawn: broken, repo: 'alice/one', platform: 'linux' }), { connected: false });
});

test('secretExists looks for the exact secret name', async () => {
  const gh = (reply) => async () => reply;
  assert.equal(await secretExists({ gh: gh('CLAUDE_CODE_OAUTH_TOKEN\t2026-12-13T14:56:31Z\n'), repo: 'alice/one' }), true);
  assert.equal(await secretExists({ gh: gh('CLAUDE_CODE_OAUTH_TOKEN_2\t2026-12-13T14:56:31Z\n'), repo: 'alice/one' }), false);
  assert.equal(await secretExists({ gh: gh(''), repo: 'alice/one' }), false);
});
