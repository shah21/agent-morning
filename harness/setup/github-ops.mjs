// The GitHub side of setup: settings, the setup branch and pull request, its check and
// merge, and the first task. `gh(args, { input }?)` resolves with stdout and throws on failure.
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { ensureLabels, setActionsPermissions } from '../lib/bootstrap.mjs';
import { SETUP_BRANCH, PR_TITLE, ISSUE_BODY } from './pr-content.mjs';

export async function applySettings({ repo, gh }) {
  const labels = await ensureLabels({ repo, run: gh });
  const perms = await setActionsPermissions({ repo, run: gh });
  return { labels, actionsChanged: perms.changed };
}

function git(args) {
  return new Promise((resolve, reject) => {
    execFile('git', args, { encoding: 'utf8' }, (err, stdout, stderr) => {
      if (err) reject(new Error((stderr || err.message).trim()));
      else resolve(stdout);
    });
  });
}

// Builds the branch in a temporary worktree from origin/<default>, so the user's working
// tree, index and current branch are never touched.
export async function pushSetupBranch({ dir, defaultBranch, files }) {
  await git(['-C', dir, 'fetch', '-q', 'origin', defaultBranch]);
  const tmp = await mkdtemp(join(tmpdir(), 'agent-morning-setup-'));
  let added = false;
  try {
    await git(['-C', dir, 'worktree', 'add', '-q', '--detach', tmp, `origin/${defaultBranch}`]);
    added = true;
    for (const f of files) {
      if (f.status === 'keep') continue;
      await mkdir(dirname(join(tmp, f.path)), { recursive: true });
      await writeFile(join(tmp, f.path), f.content);
    }
    await git(['-C', tmp, 'add', '-A']);
    await git(['-C', tmp, 'commit', '-q', '-m', 'Set up agent-morning']);
    await git(['-C', tmp, 'push', '-q', '--force', 'origin', `HEAD:refs/heads/${SETUP_BRANCH}`]);
    return { branch: SETUP_BRANCH };
  } finally {
    if (added) await git(['-C', dir, 'worktree', 'remove', '--force', tmp]).catch(() => {});
    await rm(tmp, { recursive: true, force: true });
    if (added) await git(['-C', dir, 'worktree', 'prune']).catch(() => {});
  }
}

export async function openSetupPr({ gh, repo, defaultBranch, body }) {
  const open = JSON.parse((await gh(['pr', 'list', '--repo', repo, '--head', SETUP_BRANCH, '--state', 'open', '--json', 'number,url'])) || '[]');
  if (open.length) {
    const { number, url } = open[0];
    await gh(['pr', 'edit', String(number), '--repo', repo, '--body-file', '-'], { input: body });
    return { number, url };
  }
  const out = await gh(['pr', 'create', '--repo', repo, '--base', defaultBranch, '--head', SETUP_BRANCH, '--title', PR_TITLE, '--body-file', '-'], { input: body });
  const url = out.trim().split('\n').at(-1).trim();
  return { number: Number(/\/pull\/(\d+)/.exec(url)?.[1]), url };
}

export async function prStatus({ gh, repo, number }) {
  const pr = JSON.parse(await gh(['pr', 'view', String(number), '--repo', repo, '--json', 'state,mergedBy,headRefOid']));
  const merged = pr.state === 'MERGED';
  const mergedBy = pr.mergedBy?.login ?? null;
  const runs = JSON.parse((await gh(['api', `repos/${repo}/commits/${pr.headRefOid}/check-runs?check_name=agent-check`])) || '{}').check_runs ?? [];
  const run = runs.reduce((best, r) => (!best || r.id > best.id ? r : best), null);

  let checks = 'pending';
  let failed = null;
  if (run && run.status === 'completed') {
    if (run.conclusion === 'success') checks = 'pass';
    else {
      checks = 'fail';
      failed = { name: null, command: null };
      const notes = JSON.parse((await gh(['api', `repos/${repo}/check-runs/${run.id}/annotations`])) || '[]');
      for (const n of notes) {
        const m = /^(\w+) failed$/.exec(n.title ?? '');
        if (m) {
          failed = { name: m[1], command: n.message };
          break;
        }
      }
    }
  }
  return { checks, failed, merged, mergedBy };
}

export async function startFirstTask({ gh, repo, title }) {
  const out = await gh(['issue', 'create', '--repo', repo, '--title', title, '--label', 'agent', '--body-file', '-'], { input: ISSUE_BODY });
  const url = out.trim().split('\n').at(-1).trim();
  return { url, number: Number(/\/issues\/(\d+)/.exec(url)?.[1]) };
}

// Where a task stands: its labels, the agent's pull request (branch agent/issue-<n>) and the
// last comment, which says what blocked it when it is blocked.
export async function taskStatus({ gh, repo, number }) {
  const issue = JSON.parse((await gh(['issue', 'view', String(number), '--repo', repo, '--json', 'labels,comments'])) || '{}');
  const labels = (issue.labels ?? []).map((l) => l.name);
  const comment = issue.comments?.at(-1)?.url ?? null;
  const prs = JSON.parse((await gh(['pr', 'list', '--repo', repo, '--head', `agent/issue-${number}`, '--state', 'all', '--json', 'number,url,title', '--limit', '1'])) || '[]');
  const pr = prs[0] ? { number: prs[0].number, url: prs[0].url, title: prs[0].title } : null;
  return { labels, pr, comment };
}
