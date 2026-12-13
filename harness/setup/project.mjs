// Facts about the project for the Project step, what stops setup, and the warnings that
// come from code rather than from Claude.
import { lintProject } from '../lib/bootstrap.mjs';

export async function getProject({ repo, dir, gh, git }) {
  const info = JSON.parse(await gh(['api', `repos/${repo.owner}/${repo.repo}`]));
  const login = (await gh(['api', 'user', '--jq', '.login'])).trim();
  const branch = (await git(['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
  const defaultBranch = info.default_branch;
  let unpushed = 0;
  try {
    await git(['fetch', '-q', 'origin', defaultBranch]);
    unpushed = Number((await git(['rev-list', '--count', `origin/${defaultBranch}..${defaultBranch}`])).trim()) || 0;
  } catch {
    unpushed = 0;
  }
  const [owner, name] = info.full_name.split('/');
  return {
    owner,
    name,
    fullName: info.full_name,
    private: info.private === true,
    isOrg: info.owner?.type === 'Organization',
    admin: info.permissions?.admin === true,
    defaultBranch,
    login,
    dir,
    branch,
    unpushed,
  };
}

export function projectBlocker(project) {
  if (project.isOrg) {
    return {
      title: 'agent-morning works with personal repositories for now',
      detail: `${project.owner} is an organisation. Support for organisations is coming later.`,
    };
  }
  if (!project.admin) {
    return {
      title: `You need to be an admin of ${project.fullName}`,
      detail: 'Only repo admins can save secrets and let the agent open pull requests. Ask the owner to make you an admin, or to run setup themselves.',
    };
  }
  return null;
}

export async function defaultBranchStatus({ gh, repo, branch }) {
  let conclusions;
  try {
    conclusions = JSON.parse(await gh(['api', `repos/${repo}/commits/${branch}/check-runs`, '--jq', '[.check_runs[].conclusion]']));
  } catch {
    return 'none';
  }
  if (!Array.isArray(conclusions) || conclusions.length === 0) return 'none';
  if (conclusions.some((c) => ['failure', 'timed_out', 'cancelled'].includes(c))) return 'failure';
  if (conclusions.some((c) => c === null)) return 'pending';
  return 'success';
}

const LINT_TITLES = [
  ['.env.example', '.gitignore hides .env.example'],
  ['next typegen', 'A check needs generated types'],
  ['Vercel', 'Vercel builds every agent branch'],
];
const JS_LOCKFILES = ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb'];

export function codeWarnings({ tracked, readText, branchStatus, defaultBranch }) {
  let pkg = null;
  try {
    pkg = JSON.parse(readText('package.json') ?? 'null');
  } catch {
    pkg = null;
  }
  const rootNames = new Set(tracked.map((p) => p.split('/')[0]));
  const advice = lintProject({ pkg, gitignore: readText('.gitignore') ?? '', files: rootNames, vercelJson: readText('vercel.json') });

  const warnings = [];
  for (const text of advice) {
    const match = LINT_TITLES.find(([needle]) => text.includes(needle));
    if (match) warnings.push({ title: match[1], detail: text });
  }
  if (tracked.includes('package.json') && !JS_LOCKFILES.some((f) => tracked.includes(f))) {
    warnings.push({ title: 'No lockfile', detail: 'Without a lockfile, each task may install different versions than you do.' });
  }
  if (branchStatus === 'failure') {
    warnings.push({
      title: `Checks fail on ${defaultBranch}`,
      detail: `Tasks start from ${defaultBranch}. While its checks fail there, every task stops as "base is red".`,
    });
  }
  return warnings;
}
