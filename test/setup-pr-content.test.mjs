import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setupFiles, prBody, SETUP_BRANCH, FIRST_TASK_PATH, PR_TITLE, ISSUE_BODY } from '../harness/setup/pr-content.mjs';
import { parseTaskRef } from '../harness/lib/issue.mjs';

const values = { install: 'pnpm install --frozen-lockfile', test: 'pnpm test', lint: 'pnpm lint' };
const plan = '# First task\n\n## Task 1: Add a /health page\n\n**Files:**\n- Create: `app/health/page.tsx`\n\n\n';

test('constants match the spec', () => {
  assert.equal(SETUP_BRANCH, 'agent-morning/setup');
  assert.equal(FIRST_TASK_PATH, '.agent-morning/plans/first-task.md');
  assert.equal(PR_TITLE, 'Set up agent-morning');
  assert.equal(ISSUE_BODY, 'plan: .agent-morning/plans/first-task.md\ntask: 1\n');
});

test('setupFiles lists every file in order, keeps existing workflows and writes the config and plan', () => {
  const files = setupFiles({ owner: 'alice', values, plan, existing: new Set(['.github/workflows/agent.yml', 'agent.config.json']) });
  assert.deepEqual(files.map((f) => [f.path, f.status]), [
    ['agent.config.json', 'update'],
    ['.github/workflows/agent.yml', 'keep'],
    ['.github/workflows/agent-check.yml', 'add'],
    ['.github/workflows/close-merged.yml', 'add'],
    ['.github/ISSUE_TEMPLATE/agent-task.md', 'add'],
    ['.agent-morning/plans/first-task.md', 'add'],
  ]);
  const byPath = Object.fromEntries(files.map((f) => [f.path, f.content]));
  assert.deepEqual(JSON.parse(byPath['agent.config.json']), { install: 'pnpm install --frozen-lockfile', checks: { test: 'pnpm test', lint: 'pnpm lint' } });
  assert.ok(byPath['agent.config.json'].endsWith('}\n'));
  assert.ok(byPath['.agent-morning/plans/first-task.md'].endsWith('page.tsx`\n'));
  assert.match(byPath['.github/workflows/agent-check.yml'], /check-setup\.mjs/);
});

test('prBody lists commands, files and Heads up', () => {
  const files = setupFiles({ owner: 'alice', values: { ...values, build: 'a | b' }, plan, existing: new Set(['.github/workflows/agent.yml']) });
  const body = prBody({ files, values: { ...values, build: 'a | b' }, warnings: [{ title: 'Tests need DATABASE_URL', detail: 'The README says so.' }, { title: 'No lockfile.', detail: 'Add one.' }] });
  assert.equal(body.split('\n')[0], 'This pull request sets up agent-morning. Merge it to finish setup.');
  assert.ok(body.includes('| Step | Command |\n|---|---|\n| install | `pnpm install --frozen-lockfile` |\n| test | `pnpm test` |\n| lint | `pnpm lint` |\n| build | `a \\| b` |'));
  assert.ok(body.includes('- `agent.config.json` (new)'));
  assert.ok(body.includes('- `.github/workflows/agent.yml` (kept as it is)'));
  assert.ok(body.includes('## Heads up\n\n- **Tests need DATABASE_URL.** The README says so.\n- **No lockfile.** Add one.'));
  assert.ok(body.trimEnd().endsWith("The agent-check run on this pull request runs these commands on GitHub's Linux runners, the same ones tasks use."));
  assert.ok(!prBody({ files, values, warnings: [] }).includes('## Heads up'));
});

test('the first-task issue body is one the harness accepts', () => {
  const parsed = parseTaskRef(ISSUE_BODY);
  assert.equal(parsed.plan, '.agent-morning/plans/first-task.md');
  assert.equal(parsed.task, 1);
});
