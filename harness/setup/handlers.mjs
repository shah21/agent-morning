// The page's API: one handler per action, tying the setup modules together.
// `gh(args, opts?)` and `git(args)` (run in `dir`) resolve with stdout and throw on failure.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { LABELS } from '../lib/bootstrap.mjs';
import { loadConfig } from '../lib/config.mjs';
import { selectSetupFiles, readSetupFiles } from './setup-files.mjs';
import { proposeCommands } from './propose.mjs';
import { getProject, projectBlocker, defaultBranchStatus, codeWarnings } from './project.mjs';
import { connectClaude, secretExists } from './token.mjs';
import { configFromValues, valuesFromProposal } from './page/model.mjs';
import { setupFiles as buildSetupFiles, prBody } from './pr-content.mjs';
import { applySettings, pushSetupBranch, openSetupPr, prStatus, startFirstTask, taskStatus } from './github-ops.mjs';

const lines = (out) => String(out).split('\n').map((l) => l.trim()).filter(Boolean);
const filled = (v) => typeof v === 'string' && v.trim() !== '';

export function createHandlers({ dir, repo, gh, git, runClaude, spawn, platform, claudeBin }) {
  const fullName = `${repo.owner}/${repo.repo}`;
  let projectPromise = null;
  let proposal = null;

  const project = () => {
    projectPromise ??= getProject({ repo, dir, gh, git }).catch((e) => {
      projectPromise = null;
      throw e;
    });
    return projectPromise;
  };
  const tracked = async () => lines(await git(['ls-files']));
  const needProposal = () => {
    if (!proposal) throw new Error('Fill in with Claude first.');
    return proposal;
  };

  return {
    async project() {
      const p = await project();
      return { project: p, blocker: projectBlocker(p), labels: LABELS };
    },

    async pushCommits() {
      const p = await project();
      await git(['push', 'origin', p.defaultBranch]);
      return { pushed: true };
    },

    async setupFiles() {
      return { files: selectSetupFiles(await tracked()) };
    },

    // The request body is ignored: the list is chosen again here from file names only.
    async propose() {
      const paths = selectSetupFiles(await tracked());
      const { files, nameOnly } = await readSetupFiles({ root: dir, paths });
      proposal = await proposeCommands({ repo: fullName, files, nameOnly, runClaude });
      return { proposal, ...valuesFromProposal(proposal.commands) };
    },

    async secret() {
      return { connected: await secretExists({ gh, repo: fullName }) };
    },

    async connectClaude() {
      return connectClaude({ spawn, repo: fullName, platform, claudeBin });
    },

    async openPr({ values = {} } = {}) {
      if (!filled(values.install) || !filled(values.test)) throw new Error('Fill in install and test first.');
      const { warnings: claudeWarnings, sampleTask } = needProposal();
      loadConfig(JSON.stringify(configFromValues(values)));
      const p = await project();

      await applySettings({ repo: fullName, gh });
      const existing = new Set(lines(await git(['ls-tree', '-r', '--name-only', `origin/${p.defaultBranch}`])));
      const files = buildSetupFiles({ owner: p.owner, values, plan: sampleTask.plan, existing });

      const texts = {};
      for (const name of ['.gitignore', 'package.json', 'vercel.json']) {
        try {
          texts[name] = await readFile(join(dir, name), 'utf8');
        } catch {
          texts[name] = null;
        }
      }
      const branchStatus = await defaultBranchStatus({ gh, repo: fullName, branch: p.defaultBranch });
      const warnings = [
        ...codeWarnings({ tracked: await tracked(), readText: (name) => texts[name] ?? null, branchStatus, defaultBranch: p.defaultBranch }),
        ...claudeWarnings,
      ];

      await pushSetupBranch({ dir, defaultBranch: p.defaultBranch, files });
      const pr = await openSetupPr({ gh, repo: fullName, defaultBranch: p.defaultBranch, body: prBody({ files, values, warnings }) });
      return { number: pr.number, url: pr.url, files: files.map(({ path, status }) => ({ path, status })), warnings };
    },

    async prStatus({ number } = {}) {
      return prStatus({ gh, repo: fullName, number: Number(number) });
    },

    async startTask() {
      const { sampleTask } = needProposal();
      return startFirstTask({ gh, repo: fullName, title: sampleTask.title });
    },

    async taskStatus({ number } = {}) {
      return taskStatus({ gh, repo: fullName, number: Number(number) });
    },
  };
}
