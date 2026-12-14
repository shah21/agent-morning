import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (f) => readFileSync(new URL(`../harness/setup/page/${f}`, import.meta.url), 'utf8');

test('the page loads only its own module script and stylesheet', () => {
  const html = read('index.html');
  assert.match(html, /<title>agent-morning setup<\/title>/);
  assert.match(html, /<script type="module" src="app\.js"><\/script>/);
  assert.match(html, /<link rel="stylesheet" href="style\.css">/);
  assert.equal((html.match(/<script/g) ?? []).length, 1, 'no inline scripts');
  assert.doesNotMatch(html, /style="/, 'no inline styles');
  assert.doesNotMatch(html, /Mock/);
});

test('the page carries the spec copy', () => {
  const html = read('index.html') + read('app.js');
  for (const copy of [
    'Connect your Claude account',
    'Tasks use your own Claude plan. Your sign-in is saved privately in your GitHub repo, so no one else sees it, not even this setup.',
    'If you hit your Claude usage limit, the task waits and starts over automatically later.',
    'Add it to your repo',
    'Setup adds the files on the right through a pull request. Merge it on GitHub to finish.',
    "You're set. Give it something to do.",
    'You write a task as a GitHub issue. Claude answers with a pull request.',
    'These files will be added to your repo.',
    'Added to your repo',
    'Your first test task',
    'Sign in to Claude in the browser tab that just opened.',
    "Don't paste it here.",
    'You never see or paste the token.',
    'Updates live while this page is open',
    'Checks your commands work on GitHub before Claude relies on them. No Claude usage.',
    "GitHub will notify you as it moves along. You don't need to keep this page open.",
    'Only repo admins can save secrets and let the agent open pull requests.',
  ]) assert.ok(html.includes(copy), copy);
});

test('the script uses the shared model and sends the key with every call', () => {
  const js = read('app.js');
  assert.match(js, /from '\.\/model\.mjs'/);
  assert.match(js, /x-setup-key/);
  assert.match(js, /\/api\//);
  assert.doesNotMatch(js, /innerHTML\s*=\s*[^'"`]/, 'server data goes through textContent');
});

test('the styles support dark mode and phone width', () => {
  const css = read('style.css');
  assert.match(css, /light-dark\(|prefers-color-scheme/);
  assert.match(css, /@media\s*\(max-width:\s*640px\)/);
  assert.match(css, /Inter/);
  assert.match(css, /JetBrains Mono/);
});

test('the finish screen has no dead button and the first task is not a choice', () => {
  const html = read('index.html');
  const js = read('app.js');
  assert.doesNotMatch(js, /Done ✓/);
  assert.doesNotMatch(html, /class="opt/);
  assert.doesNotMatch(html, /Try a sample task/);
});

test('the config preview wraps long lines', () => {
  assert.match(read('style.css'), /\.file pre\{[^}]*white-space:pre-wrap/);
});
