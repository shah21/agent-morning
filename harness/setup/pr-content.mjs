// What the setup pull request contains: its files, title and body.
import { renderFiles } from '../lib/bootstrap.mjs';
import { configFromValues, ROWS } from './page/model.mjs';

export const SETUP_BRANCH = 'agent-morning/setup';
export const FIRST_TASK_PATH = '.agent-morning/plans/first-task.md';
export const PR_TITLE = 'Set up agent-morning';
export const ISSUE_BODY = `plan: ${FIRST_TASK_PATH}\ntask: 1\n`;

const ORDER = [
  'agent.config.json',
  '.github/workflows/agent.yml',
  '.github/workflows/agent-check.yml',
  '.github/workflows/close-merged.yml',
  '.github/ISSUE_TEMPLATE/agent-task.md',
  FIRST_TASK_PATH,
];

export function setupFiles({ owner, values, plan, existing }) {
  const config = configFromValues(values);
  const rendered = Object.fromEntries(renderFiles({ owner, config, force: true }).map((f) => [f.path, f.content]));
  rendered['agent.config.json'] = `${JSON.stringify(config, null, 2)}\n`;
  rendered[FIRST_TASK_PATH] = `${String(plan).replace(/\n+$/, '')}\n`;
  const alwaysWritten = new Set(['agent.config.json', FIRST_TASK_PATH]);
  return ORDER.map((path) => {
    const there = existing.has(path);
    const status = alwaysWritten.has(path) ? (there ? 'update' : 'add') : there ? 'keep' : 'add';
    return { path, content: rendered[path], status };
  });
}

const FILE_NOTE = { add: 'new', update: 'updated', keep: 'kept as it is' };

export function prBody({ files, values, warnings }) {
  const lines = ['This pull request sets up agent-morning. Merge it to finish setup.', '', '## Commands', '', '| Step | Command |', '|---|---|'];
  for (const [name] of ROWS) {
    const command = typeof values[name] === 'string' ? values[name].trim() : '';
    if (command) lines.push(`| ${name} | \`${command.replaceAll('|', '\\|')}\` |`);
  }
  lines.push('', '## Files', '');
  for (const f of files) lines.push(`- \`${f.path}\` (${FILE_NOTE[f.status]})`);
  if (warnings.length) {
    lines.push('', '## Heads up', '');
    for (const w of warnings) lines.push(`- **${w.title.endsWith('.') ? w.title : `${w.title}.`}** ${w.detail}`);
  }
  lines.push('', "The agent-check run on this pull request runs these commands on GitHub's Linux runners, the same ones tasks use.", '');
  return lines.join('\n');
}
