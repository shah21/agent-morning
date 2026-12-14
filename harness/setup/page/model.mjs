// Page logic with no imports, shared by the browser page and the server.

export const STEPS = ['Project', 'Install & test', 'Claude', 'Review', 'First task'];

export const ROWS = [
  ['install', 'Install', 'gets the project ready'],
  ['test', 'Test', 'runs your tests'],
  ['typecheck', 'Typecheck', ''],
  ['format', 'Format', ''],
  ['lint', 'Lint', ''],
  ['build', 'Build', ''],
];

export const CHECK_ORDER = ['test', 'typecheck', 'format', 'lint', 'build'];

const clean = (v) => (typeof v === 'string' ? v.trim() : '');

export function configFromValues(values = {}) {
  const config = {};
  const install = clean(values.install);
  if (install) config.install = install;
  const checks = {};
  for (const name of CHECK_ORDER) {
    const command = clean(values[name]);
    if (command) checks[name] = command;
  }
  config.checks = checks;
  return config;
}

export function configPreview(values = {}) {
  const config = configFromValues(values);
  if (!config.install && Object.keys(config.checks).length === 0) return '// Your install and test commands will appear here';
  return JSON.stringify(config, null, 2);
}

export function canContinue(step, state = {}) {
  switch (step) {
    case 0: {
      const p = state.project;
      return Boolean(p && !p.isOrg && p.admin && (p.unpushed === 0 || state.pushChoice));
    }
    case 1:
      return Boolean(clean(state.values?.install) && clean(state.values?.test));
    case 2:
      return state.connected === true;
    case 3:
      return state.merged === true;
    case 4:
      return Boolean(state.sampleTask && !state.issueUrl);
    default:
      return false;
  }
}

export function helperText(files) {
  if (!files.length) return 'No setup files found. Type your commands below.';
  if (files.length === 1) return `Reads 1 setup file, like ${files[0]}`;
  return `Reads ${files.length} setup files, like ${files[0]}`;
}

export function labelPills(labels) {
  return { shown: labels.slice(0, 3), more: labels.slice(3) };
}

export function unpushedCopy(n, branch) {
  return {
    title: n === 1 ? `1 commit on ${branch} isn't on GitHub yet` : `${n} commits on ${branch} aren't on GitHub yet`,
    detail: 'Claude works from GitHub, not from this computer. Push them if your project needs them to build or pass its tests.',
  };
}

export function prStage(status, waitedSec) {
  if (status.merged) return 'merged';
  if (status.checks === 'fail') return 'failed';
  if (status.checks === 'pass') return 'passed';
  return waitedSec > 300 ? 'stalled' : 'running';
}

export const STALLED_COPY = "GitHub hasn't started the check yet. Make sure Actions are turned on in your repo's settings.";

export function valuesFromProposal(commands) {
  const values = {};
  const sources = {};
  for (const c of commands) {
    values[c.name] = c.command;
    if (c.from) sources[c.name] = c.from;
  }
  return { values, sources };
}

// The finish screen's timeline. "Checking" is part of Working: checks run in the same job.
export const TASK_STAGES = [
  { key: 'waiting', title: 'Waiting', detail: 'tasks run one at a time' },
  { key: 'working', title: 'Working', detail: 'Claude writes the change and runs your checks' },
  { key: 'done', title: 'Done', detail: 'a pull request to review' },
];

export function taskStage({ labels = [], pr = null } = {}) {
  if (labels.includes('agent:blocked')) return 'blocked';
  if (pr || labels.includes('agent:ready')) return 'done';
  if (labels.includes('agent:running')) return 'working';
  return 'waiting';
}
