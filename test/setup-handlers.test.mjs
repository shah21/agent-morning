import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHandlers } from '../harness/setup/handlers.mjs';

for (const [k, v] of Object.entries({ GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' })) process.env[k] = v;

function project() {
  const base = mkdtempSync(join(tmpdir(), 'setup-handlers-'));
  const bare = join(base, 'origin.git');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
  const dir = join(base, 'work');
  execFileSync('git', ['clone', '-q', bare, dir], { stdio: 'pipe' });
  const files = {
    'package.json': '{"scripts":{"test":"vitest run"}}',
    'pnpm-lock.yaml': 'lockfileVersion: 9',
    '.env.example': 'STRIPE_KEY=PLACEHOLDER-ENV',
    'src/app.js': 'const SOURCE_CODE = 1;',
  };
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(join(dir, name, '..'), { recursive: true });
    writeFileSync(join(dir, name), content);
  }
  const git = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8' });
  git('add', '-A');
  git('commit', '-qm', 'init');
  git('push', '-q', 'origin', 'main');
  return { dir, bare };
}

const plan = '# First task\n\n## Task 1: Add a /health page\n\n**Files:**\n- Create: `app/health/page.tsx`\n';
const answer = {
  findings: [{ file: 'package.json', text: 'a vitest test script' }],
  commands: [{ name: 'install', command: 'pnpm install --frozen-lockfile', from: 'pnpm-lock.yaml' }, { name: 'test', command: 'pnpm test', from: 'package.json' }],
  warnings: [{ title: 'Tests need STRIPE_KEY', detail: 'A fake value is enough.' }],
  sampleTask: { title: 'Add a /health page', summary: 'Add a /health page. Takes about 10 minutes.', plan },
};

function deps(dir) {
  const ghCalls = [];
  const claudeCalls = [];
  const replies = {
    'actions/permissions/workflow': JSON.stringify({ default_workflow_permissions: 'read', can_approve_pull_request_reviews: true }),
    'check-runs': '[]',
    'api repos/alice/one': JSON.stringify({ full_name: 'alice/one', private: true, default_branch: 'main', owner: { login: 'alice', type: 'User' }, permissions: { admin: true } }),
    'api user': 'alice\n',
    'pr list': '[]',
    'pr create': 'https://github.com/alice/one/pull/3\n',
    'issue create': 'https://github.com/alice/one/issues/4\n',
    'issue view': JSON.stringify({ labels: [], comments: [] }),
  };
  const gh = async (args, opts = {}) => {
    ghCalls.push({ args, ...opts });
    const key = args.join(' ');
    for (const [p, r] of Object.entries(replies)) if (key.includes(p)) return r;
    return '';
  };
  const git = async (args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
  const runClaude = async (args, input) => {
    claudeCalls.push({ args, input });
    return { code: 0, stdout: JSON.stringify({ type: 'result', is_error: false, structured_output: answer }) };
  };
  return { ghCalls, claudeCalls, d: { dir, repo: { owner: 'alice', repo: 'one' }, gh, git, runClaude, spawn: () => { throw new Error('no spawn in tests'); }, platform: 'linux', claudeBin: 'claude' } };
}

test('setupFiles lists names without asking Claude anything', async () => {
  const { dir } = project();
  const { d, claudeCalls } = deps(dir);
  const h = createHandlers(d);
  const r = await h.setupFiles();
  assert.deepEqual(r.files, ['package.json', 'pnpm-lock.yaml']);
  assert.equal(claudeCalls.length, 0);
});

test('propose shows Claude only the approved files, whatever the request asks for', async () => {
  const { dir } = project();
  const { d, claudeCalls } = deps(dir);
  const h = createHandlers(d);
  const r = await h.propose({ paths: ['src/app.js', '.env.example'] });
  assert.equal(claudeCalls.length, 1);
  const input = claudeCalls[0].input;
  assert.ok(input.includes('{"scripts":{"test":"vitest run"}}'));
  assert.ok(!input.includes('PLACEHOLDER-ENV'));
  assert.ok(!input.includes('SOURCE_CODE'));
  assert.ok(!input.includes('lockfileVersion'));
  assert.deepEqual(r.values, { install: 'pnpm install --frozen-lockfile', test: 'pnpm test' });
  assert.equal(r.proposal.sampleTask.title, 'Add a /health page');
});

test('openPr refuses without install and test, or before Claude filled anything in', async () => {
  const { dir } = project();
  const h = createHandlers(deps(dir).d);
  await assert.rejects(h.openPr({ values: { install: 'pnpm i', test: '' } }), { message: 'Fill in install and test first.' });
  await assert.rejects(h.openPr({ values: { install: 'pnpm i', test: 'pnpm test' } }), { message: 'Fill in with Claude first.' });
  await assert.rejects(h.startTask(), { message: 'Fill in with Claude first.' });
});

test('openPr applies settings, pushes the branch and opens the PR with the warnings', async () => {
  const { dir, bare } = project();
  const { d, ghCalls } = deps(dir);
  const h = createHandlers(d);
  await h.propose();
  const r = await h.openPr({ values: { install: 'pnpm install --frozen-lockfile', test: 'pnpm test', lint: 'pnpm lint' } });
  assert.equal(r.number, 3);
  assert.equal(r.url, 'https://github.com/alice/one/pull/3');
  assert.deepEqual(r.files.map((f) => f.path), ['agent.config.json', '.github/workflows/agent.yml', '.github/workflows/agent-check.yml', '.github/workflows/close-merged.yml', '.github/ISSUE_TEMPLATE/agent-task.md', '.agent-morning/plans/first-task.md']);
  assert.ok(r.warnings.some((w) => w.title === 'Tests need STRIPE_KEY'));
  const pushed = execFileSync('git', ['--git-dir', bare, 'show', 'agent-morning/setup:agent.config.json'], { encoding: 'utf8' });
  assert.deepEqual(JSON.parse(pushed), { install: 'pnpm install --frozen-lockfile', checks: { test: 'pnpm test', lint: 'pnpm lint' } });
  assert.ok(ghCalls.some((c) => c.args[0] === 'label' && c.args[1] === 'create'));
  const create = ghCalls.find((c) => c.args[0] === 'pr' && c.args[1] === 'create');
  assert.match(create.input, /Tests need STRIPE_KEY/);

  const task = await h.startTask();
  assert.equal(task.url, 'https://github.com/alice/one/issues/4');
  assert.equal(task.number, 4);

  const status = await h.taskStatus({ number: 4 });
  assert.deepEqual(status, { labels: [], pr: null, comment: null });
  assert.ok(ghCalls.some((c) => c.args[0] === 'issue' && c.args[1] === 'view' && c.args[2] === '4'));
});
