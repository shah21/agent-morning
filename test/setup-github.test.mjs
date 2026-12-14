import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { applySettings, pushSetupBranch, openSetupPr, prStatus, startFirstTask, taskStatus } from '../harness/setup/github-ops.mjs';
import { LABELS } from '../harness/lib/bootstrap.mjs';

for (const [k, v] of Object.entries({ GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' })) process.env[k] = v;

function fakeGh(replies = {}) {
  const calls = [];
  const run = async (args, opts = {}) => {
    calls.push({ args, ...opts });
    const key = args.join(' ');
    for (const [pattern, reply] of Object.entries(replies)) {
      if (key.includes(pattern)) {
        if (reply instanceof Error) throw reply;
        return reply;
      }
    }
    return '';
  };
  return { run, calls };
}

function origin() {
  const base = mkdtempSync(join(tmpdir(), 'setup-gh-'));
  const bare = join(base, 'origin.git');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
  const work = join(base, 'work');
  execFileSync('git', ['clone', '-q', bare, work], { stdio: 'pipe' });
  const git = (...a) => execFileSync('git', a, { cwd: work, encoding: 'utf8' });
  writeFileSync(join(work, 'README.md'), '# one\n');
  git('add', '-A');
  git('commit', '-qm', 'init');
  git('push', '-q', 'origin', 'main');
  writeFileSync(join(work, 'local.txt'), 'in progress\n');
  return { bare, work, git, show: (ref) => execFileSync('git', ['--git-dir', bare, 'show', ref], { encoding: 'utf8' }) };
}

const files = (config) => [
  { path: 'agent.config.json', content: `${config}\n`, status: 'add' },
  { path: '.github/workflows/agent.yml', content: 'SHOULD NOT BE WRITTEN', status: 'keep' },
  { path: '.agent-morning/plans/first-task.md', content: '## Task 1: x\n', status: 'add' },
];

test('pushSetupBranch pushes the files from the default branch without touching the working tree', async () => {
  const o = origin();
  await pushSetupBranch({ dir: o.work, defaultBranch: 'main', files: files('{"install":"true"}') });
  assert.equal(o.show('agent-morning/setup:agent.config.json'), '{"install":"true"}\n');
  assert.equal(o.show('agent-morning/setup:.agent-morning/plans/first-task.md'), '## Task 1: x\n');
  assert.throws(() => o.show('agent-morning/setup:.github/workflows/agent.yml'));
  assert.equal(o.git('status', '--porcelain').trim(), '?? local.txt');
  assert.equal(o.git('rev-parse', '--abbrev-ref', 'HEAD').trim(), 'main');
  assert.equal(o.git('worktree', 'list').trim().split('\n').length, 1);
});

test('pushSetupBranch run twice replaces the branch with one fresh commit', async () => {
  const o = origin();
  await pushSetupBranch({ dir: o.work, defaultBranch: 'main', files: files('{"install":"a"}') });
  await pushSetupBranch({ dir: o.work, defaultBranch: 'main', files: files('{"install":"b"}') });
  assert.equal(o.show('agent-morning/setup:agent.config.json'), '{"install":"b"}\n');
  const count = execFileSync('git', ['--git-dir', o.bare, 'rev-list', '--count', 'main..agent-morning/setup'], { encoding: 'utf8' }).trim();
  assert.equal(count, '1');
});

test('applySettings creates the labels and lets Actions open pull requests', async () => {
  const gh = fakeGh({ 'actions/permissions/workflow': JSON.stringify({ default_workflow_permissions: 'read', can_approve_pull_request_reviews: false }) });
  const r = await applySettings({ repo: 'alice/one', gh: gh.run });
  assert.equal(r.labels.created.length, LABELS.length);
  assert.equal(r.actionsChanged, true);
});

test('openSetupPr creates the PR once and reuses an open one on a second run', async () => {
  const fresh = fakeGh({ 'pr list': '[]', 'pr create': 'https://github.com/alice/one/pull/8\n' });
  assert.deepEqual(await openSetupPr({ gh: fresh.run, repo: 'alice/one', defaultBranch: 'main', body: 'BODY' }), { number: 8, url: 'https://github.com/alice/one/pull/8' });
  const create = fresh.calls.find((c) => c.args[1] === 'create');
  assert.deepEqual(create.args, ['pr', 'create', '--repo', 'alice/one', '--base', 'main', '--head', 'agent-morning/setup', '--title', 'Set up agent-morning', '--body-file', '-']);
  assert.equal(create.input, 'BODY');

  const again = fakeGh({ 'pr list': JSON.stringify([{ number: 7, url: 'https://github.com/alice/one/pull/7' }]) });
  assert.deepEqual(await openSetupPr({ gh: again.run, repo: 'alice/one', defaultBranch: 'main', body: 'NEW' }), { number: 7, url: 'https://github.com/alice/one/pull/7' });
  assert.ok(!again.calls.some((c) => c.args[1] === 'create'));
  const edit = again.calls.find((c) => c.args[1] === 'edit');
  assert.equal(edit.input, 'NEW');
});

const view = (state = 'OPEN', mergedBy = null) => JSON.stringify({ state, mergedBy, headRefOid: 'abc' });
const runs = (...list) => JSON.stringify({ check_runs: list });

test('prStatus reports a running, passing and failing check, with the failed command', async () => {
  const status = (replies) => prStatus({ gh: fakeGh({ 'pr view': view(), ...replies }).run, repo: 'alice/one', number: 8 });
  assert.equal((await status({ 'check-runs?check_name=agent-check': runs() })).checks, 'pending');
  assert.equal((await status({ 'check-runs?check_name=agent-check': runs({ id: 5, status: 'in_progress', conclusion: null }) })).checks, 'pending');
  assert.equal((await status({ 'check-runs?check_name=agent-check': runs({ id: 5, status: 'completed', conclusion: 'success' }) })).checks, 'pass');
  const failed = await status({
    'check-runs?check_name=agent-check': runs({ id: 4, status: 'completed', conclusion: 'success' }, { id: 5, status: 'completed', conclusion: 'failure' }),
    'check-runs/5/annotations': JSON.stringify([{ title: 'Node.js 20 is deprecated', message: 'x' }, { title: 'install failed', message: 'npm ci' }]),
  });
  assert.deepEqual(failed, { checks: 'fail', failed: { name: 'install', command: 'npm ci' }, merged: false, mergedBy: null });
  const bare = await status({ 'check-runs?check_name=agent-check': runs({ id: 5, status: 'completed', conclusion: 'cancelled' }), 'check-runs/5/annotations': '[]' });
  assert.deepEqual(bare.failed, { name: null, command: null });
});

test('prStatus notices the merge and who merged it', async () => {
  const gh = fakeGh({ 'pr view': view('MERGED', { login: 'alice' }), 'check-runs?check_name=agent-check': runs({ id: 5, status: 'completed', conclusion: 'success' }) });
  const r = await prStatus({ gh: gh.run, repo: 'alice/one', number: 8 });
  assert.equal(r.merged, true);
  assert.equal(r.mergedBy, 'alice');
});

test('startFirstTask opens the labelled issue that points at the first-task plan', async () => {
  const gh = fakeGh({ 'issue create': 'Creating issue\nhttps://github.com/alice/one/issues/9\n' });
  assert.deepEqual(await startFirstTask({ gh: gh.run, repo: 'alice/one', title: 'Add a /health page' }), { url: 'https://github.com/alice/one/issues/9', number: 9 });
  assert.deepEqual(gh.calls[0].args, ['issue', 'create', '--repo', 'alice/one', '--title', 'Add a /health page', '--label', 'agent', '--body-file', '-']);
  assert.equal(gh.calls[0].input, 'plan: .agent-morning/plans/first-task.md\ntask: 1\n');
});

test('taskStatus reads the labels, the agent PR and the last comment', async () => {
  const issue = (labels, comments = []) => JSON.stringify({ labels: labels.map((name) => ({ name })), comments });
  const waiting = fakeGh({ 'issue view': issue(['agent']), 'pr list': '[]' });
  assert.deepEqual(await taskStatus({ gh: waiting.run, repo: 'alice/one', number: 9 }), { labels: ['agent'], pr: null, comment: null });

  const ready = fakeGh({ 'issue view': issue(['agent:ready'], [{ url: 'https://github.com/alice/one/issues/9#c1' }]), 'pr list': JSON.stringify([{ number: 10, url: 'https://github.com/alice/one/pull/10', title: 'Task 1: Add a /health page' }]) });
  const r = await taskStatus({ gh: ready.run, repo: 'alice/one', number: 9 });
  assert.deepEqual(r.pr, { number: 10, url: 'https://github.com/alice/one/pull/10', title: 'Task 1: Add a /health page' });
  assert.equal(r.comment, 'https://github.com/alice/one/issues/9#c1');
  const list = ready.calls.find((c) => c.args[0] === 'pr' && c.args[1] === 'list');
  assert.ok(list.args.includes('agent/issue-9'), 'looks for the agent branch of this issue');
});
