import { test } from 'node:test';
import assert from 'node:assert/strict';
import { STEPS, ROWS, configFromValues, configPreview, canContinue, helperText, labelPills, unpushedCopy, prStage, STALLED_COPY, valuesFromProposal, taskStage, TASK_STAGES } from '../harness/setup/page/model.mjs';

test('the five steps and the command rows match the spec', () => {
  assert.deepEqual(STEPS, ['Project', 'Install & test', 'Claude', 'Review', 'First task']);
  assert.deepEqual(ROWS.map((r) => r[0]), ['install', 'test', 'typecheck', 'format', 'lint', 'build']);
});

test('configFromValues trims, drops empties and orders the checks', () => {
  assert.deepEqual(configFromValues({ lint: 'pnpm lint', install: ' pnpm i ', test: 'pnpm test', build: '  ' }), { install: 'pnpm i', checks: { test: 'pnpm test', lint: 'pnpm lint' } });
  assert.deepEqual(Object.keys(configFromValues({ build: 'b', test: 't', typecheck: 'c' }).checks), ['test', 'typecheck', 'build']);
  assert.deepEqual(configFromValues({ test: 'npm test' }), { checks: { test: 'npm test' } });
});

test('configPreview shows the empty state, then the live file', () => {
  assert.equal(configPreview({}), '// Your install and test commands will appear here');
  assert.equal(configPreview({ install: ' ', test: '' }), '// Your install and test commands will appear here');
  assert.equal(configPreview({ install: 'npm ci', test: 'npm test' }), JSON.stringify({ install: 'npm ci', checks: { test: 'npm test' } }, null, 2));
});

test('canContinue gates each step the way the spec says', () => {
  const project = { admin: true, isOrg: false, unpushed: 0 };
  assert.equal(canContinue(0, { project }), true);
  assert.equal(canContinue(0, {}), false);
  assert.equal(canContinue(0, { project: { ...project, admin: false } }), false);
  assert.equal(canContinue(0, { project: { ...project, isOrg: true } }), false);
  assert.equal(canContinue(0, { project: { ...project, unpushed: 2 } }), false);
  assert.equal(canContinue(0, { project: { ...project, unpushed: 2 }, pushChoice: 'skipped' }), true);
  assert.equal(canContinue(1, { values: { install: 'npm ci', test: ' ' } }), false);
  assert.equal(canContinue(1, { values: { install: 'npm ci', test: 'npm test' } }), true);
  assert.equal(canContinue(2, { connected: false }), false);
  assert.equal(canContinue(2, { connected: true }), true);
  assert.equal(canContinue(3, { merged: false }), false);
  assert.equal(canContinue(3, { merged: true }), true);
  assert.equal(canContinue(4, { sampleTask: { title: 'Add a /health page' } }), true);
  assert.equal(canContinue(4, { sampleTask: { title: 'x' }, issueUrl: 'https://github.com/alice/one/issues/2' }), false);
});

test('copy helpers', () => {
  assert.equal(helperText(['package.json', 'README.md']), 'Reads 2 setup files, like package.json');
  assert.equal(helperText(['Cargo.toml']), 'Reads 1 setup file, like Cargo.toml');
  assert.equal(helperText([]), 'No setup files found. Type your commands below.');
  assert.deepEqual(unpushedCopy(2, 'main'), { title: "2 commits on main aren't on GitHub yet", detail: 'Claude works from GitHub, not from this computer. Push them if your project needs them to build or pass its tests.' });
  assert.equal(unpushedCopy(1, 'main').title, "1 commit on main isn't on GitHub yet");
  const labels = ['agent', 'agent:opus', 'agent:running', 'agent:ready', 'agent:blocked'];
  assert.deepEqual(labelPills(labels), { shown: ['agent', 'agent:opus', 'agent:running'], more: ['agent:ready', 'agent:blocked'] });
});

test('prStage reads the PR status and notices a check that never starts', () => {
  assert.equal(prStage({ checks: 'pending', merged: false }, 10), 'running');
  assert.equal(prStage({ checks: 'pending', merged: false }, 301), 'stalled');
  assert.equal(prStage({ checks: 'none', merged: false }, 301), 'stalled');
  assert.equal(prStage({ checks: 'pass', merged: false }, 400), 'passed');
  assert.equal(prStage({ checks: 'fail', merged: false }, 5), 'failed');
  assert.equal(prStage({ checks: 'fail', merged: true }, 5), 'merged');
  assert.match(STALLED_COPY, /Actions are turned on/);
});

test('valuesFromProposal fills the form and remembers where each command came from', () => {
  const r = valuesFromProposal([{ name: 'install', command: 'uv sync --frozen', from: 'uv.lock' }, { name: 'test', command: 'uv run pytest', from: '' }]);
  assert.deepEqual(r.values, { install: 'uv sync --frozen', test: 'uv run pytest' });
  assert.deepEqual(r.sources, { install: 'uv.lock' });
});

test('taskStage follows the issue labels, and a PR or a block ends it', () => {
  assert.equal(taskStage({ labels: ['agent'], pr: null }), 'waiting');
  assert.equal(taskStage({ labels: ['agent:waiting'], pr: null }), 'waiting');
  assert.equal(taskStage({ labels: ['agent:running'], pr: null }), 'working');
  assert.equal(taskStage({ labels: ['agent:ready'], pr: { number: 3, url: 'u', title: 't' } }), 'done');
  assert.equal(taskStage({ labels: [], pr: { number: 3, url: 'u', title: 't' } }), 'done');
  assert.equal(taskStage({ labels: ['agent:blocked'], pr: null }), 'blocked');
  assert.deepEqual(TASK_STAGES.map((s) => s.key), ['waiting', 'working', 'done']);
});
