import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getProject, projectBlocker, defaultBranchStatus, codeWarnings } from '../harness/setup/project.mjs';

function fake(replies) {
  const calls = [];
  const run = async (args) => {
    calls.push(args.join(' '));
    for (const [pattern, reply] of Object.entries(replies)) {
      if (args.join(' ').includes(pattern)) {
        if (reply instanceof Error) throw reply;
        return reply;
      }
    }
    throw new Error(`unexpected: ${args.join(' ')}`);
  };
  return { run, calls };
}

const repoJson = (over = {}) => JSON.stringify({ full_name: 'alice/one', private: true, default_branch: 'main', owner: { login: 'alice', type: 'User' }, permissions: { admin: true }, ...over });

test('getProject gathers what the Project step shows', async () => {
  const gh = fake({ 'api repos/alice/one': repoJson(), 'api user': 'alice\n' });
  const git = fake({ 'rev-parse --abbrev-ref HEAD': 'main\n', 'fetch -q origin main': '', 'rev-list --count origin/main..main': '2\n' });
  const p = await getProject({ repo: { owner: 'alice', repo: 'one' }, dir: '/home/alice/one', gh: gh.run, git: git.run });
  assert.deepEqual(p, { owner: 'alice', name: 'one', fullName: 'alice/one', private: true, isOrg: false, admin: true, defaultBranch: 'main', login: 'alice', dir: '/home/alice/one', branch: 'main', unpushed: 2 });
});

test('getProject counts no unpushed commits when the local default branch is missing', async () => {
  const gh = fake({ 'api repos/alice/one': repoJson(), 'api user': 'alice\n' });
  const git = fake({ 'rev-parse --abbrev-ref HEAD': 'feature\n', 'fetch -q origin main': '', 'rev-list': new Error('unknown revision') });
  const p = await getProject({ repo: { owner: 'alice', repo: 'one' }, dir: '/x', gh: gh.run, git: git.run });
  assert.equal(p.unpushed, 0);
  assert.equal(p.branch, 'feature');
});

test('projectBlocker stops organisation repositories first, then non-admins', () => {
  const base = { owner: 'alice', fullName: 'alice/one', isOrg: false, admin: true };
  assert.equal(projectBlocker(base), null);
  assert.deepEqual(projectBlocker({ ...base, owner: 'acme', fullName: 'acme/one', isOrg: true, admin: false }), {
    title: 'agent-morning works with personal repositories for now',
    detail: 'acme is an organisation. Support for organisations is coming later.',
  });
  assert.deepEqual(projectBlocker({ ...base, admin: false }), {
    title: 'You need to be an admin of alice/one',
    detail: 'Only repo admins can save secrets and let the agent open pull requests. Ask the owner to make you an admin, or to run setup themselves.',
  });
});

test('defaultBranchStatus reduces check-run conclusions to one word', async () => {
  const status = (reply) => defaultBranchStatus({ gh: fake({ 'commits/main/check-runs': reply }).run, repo: 'alice/one', branch: 'main' });
  assert.equal(await status('["success","skipped"]'), 'success');
  assert.equal(await status('[]'), 'none');
  assert.equal(await status('[null,"success"]'), 'pending');
  assert.equal(await status('["failure","success"]'), 'failure');
  assert.equal(await status('["timed_out"]'), 'failure');
  assert.equal(await status(new Error('404')), 'none');
});

test('codeWarnings turns known gotchas into plain Heads up items', () => {
  const texts = (map) => (p) => map[p] ?? null;
  const titles = (tracked, map, branchStatus = 'success') => codeWarnings({ tracked, readText: texts(map), branchStatus, defaultBranch: 'main' }).map((w) => w.title);

  assert.deepEqual(titles(['package.json', 'pnpm-lock.yaml', '.gitignore'], { 'package.json': '{"scripts":{"test":"x"}}', '.gitignore': 'node_modules\n' }), []);
  assert.deepEqual(titles(['package.json', 'yarn.lock', '.gitignore'], { 'package.json': '{}', '.gitignore': '.env*\n' }), ['.gitignore hides .env.example']);
  assert.deepEqual(titles(['package.json', 'yarn.lock', 'vercel.json'], { 'package.json': '{}', 'vercel.json': '{}' }), ['Vercel builds every agent branch']);
  assert.deepEqual(titles(['package.json', 'yarn.lock'], { 'package.json': '{"dependencies":{"next":"16"},"scripts":{"typecheck":"tsc --noEmit"}}' }), ['A check needs generated types']);
  assert.deepEqual(titles(['package.json'], { 'package.json': '{}' }), ['No lockfile']);
  assert.deepEqual(titles(['Cargo.toml'], {}), []);
  assert.deepEqual(titles(['package.json'], { 'package.json': 'not json' }), ['No lockfile']);

  const red = codeWarnings({ tracked: ['Cargo.toml'], readText: () => null, branchStatus: 'failure', defaultBranch: 'main' });
  assert.deepEqual(red, [{ title: 'Checks fail on main', detail: 'Tasks start from main. While its checks fail there, every task stops as "base is red".' }]);
});
