// Asking Claude to propose the install and check commands. Claude gets no tools and no
// MCP servers: it sees only the files the wizard already read, in the prompt, and must
// answer in PROPOSAL_SCHEMA. Its answer is checked before anything uses it.

export const COMMAND_NAMES = ['install', 'test', 'typecheck', 'format', 'lint', 'build'];

const str = { type: 'string' };
const obj = (properties) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });

export const PROPOSAL_SCHEMA = obj({
  findings: { type: 'array', items: obj({ file: str, text: str }) },
  commands: { type: 'array', items: obj({ name: { type: 'string', enum: COMMAND_NAMES }, command: str, from: str }) },
  warnings: { type: 'array', items: obj({ title: str, detail: str }) },
  sampleTask: obj({ title: str, summary: str, plan: str }),
});

export class ProposalError extends Error {}

const READ_FAILED = "Claude couldn't read your setup files. Try again.";
const BAD_ANSWER = "Claude's answer couldn't be used. Try again.";

export function claudeArgs({ model = 'sonnet' } = {}) {
  return ['-p', '--tools', '', '--strict-mcp-config', '--restricted', '--no-session-persistence', '--model', model, '--output-format', 'json', '--json-schema', JSON.stringify(PROPOSAL_SCHEMA)];
}

export function buildPrompt({ repo, files, nameOnly }) {
  const parts = [
    `You are setting up a GitHub Actions job for the repository ${repo}. The job runs on Ubuntu 24.04 with Node 22 and corepack enabled.`,
    'An AI agent will make changes to this project. Propose one install command that gets a fresh checkout ready, and the checks that prove a change did not break anything. Put the test command first. Leave out a check the project does not have.',
    'Use only the files below. Do not guess at files you were not shown.',
    'For each file you used, write one finding in under 12 words saying what it told you.',
    'Add a warning for each environment variable, service or system package the commands need that the job will not have, and for anything else in these files that could make the commands fail on a fresh checkout.',
    'Write a sample first task small enough to finish in 10 to 15 minutes. Write it as a plan with exactly one "## Task 1:" heading, a "**Files:**" list, and complete test steps. Give it a short title (at most 60 characters) and a one-sentence summary.',
    '',
  ];
  for (const f of files) parts.push(`=== ${f.path} ===`, f.content, '');
  if (nameOnly.length) parts.push('These files exist but are not shown:', ...nameOnly.map((n) => `- ${n}`), '');
  return parts.join('\n');
}

export function parseClaudeOutput(stdout) {
  let result;
  try {
    result = JSON.parse(stdout);
  } catch {
    throw new ProposalError(BAD_ANSWER);
  }
  if (!result || result.is_error || !result.structured_output || typeof result.structured_output !== 'object') {
    throw new ProposalError(BAD_ANSWER);
  }
  return result.structured_output;
}

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const text = (v) => (typeof v === 'string' ? v : null);

export function validateProposal(raw, { known }) {
  const bad = () => {
    throw new ProposalError(BAD_ANSWER);
  };
  if (!isObj(raw) || !Array.isArray(raw.findings) || !Array.isArray(raw.commands) || !Array.isArray(raw.warnings) || !isObj(raw.sampleTask)) bad();
  const knownSet = new Set(known);

  const findings = [];
  for (const f of raw.findings) {
    if (!isObj(f) || text(f.file) === null || text(f.text) === null) bad();
    if (knownSet.has(f.file)) findings.push({ file: f.file, text: f.text });
  }

  const seen = new Set();
  const commands = [];
  for (const c of raw.commands) {
    if (!isObj(c) || text(c.name) === null || text(c.command) === null) bad();
    if (!COMMAND_NAMES.includes(c.name)) continue;
    const command = c.command.trim();
    if (!command) continue;
    if (seen.has(c.name) || /[\r\n]/.test(command) || command.length > 300) bad();
    seen.add(c.name);
    commands.push({ name: c.name, command, from: knownSet.has(c.from) ? c.from : '' });
  }
  commands.sort((a, b) => COMMAND_NAMES.indexOf(a.name) - COMMAND_NAMES.indexOf(b.name));

  const warnings = [];
  for (const w of raw.warnings) {
    if (!isObj(w) || text(w.title) === null || text(w.detail) === null) bad();
    warnings.push({ title: w.title, detail: w.detail });
  }

  const { title, summary, plan } = raw.sampleTask;
  if (text(title) === null || text(summary) === null || text(plan) === null) bad();
  if (title.length > 60) bad();
  if (!/^## Task 1: /m.test(plan) || !/^\*\*Files:\*\*/m.test(plan) || /^## Task 2:/m.test(plan)) bad();

  return { findings, commands, warnings, sampleTask: { title, summary, plan } };
}

export async function proposeCommands({ repo, files, nameOnly, runClaude }) {
  const r = await runClaude(claudeArgs(), buildPrompt({ repo, files, nameOnly }));
  if (r.code !== 0) throw new ProposalError(READ_FAILED);
  const known = [...files.map((f) => f.path), ...nameOnly];
  return validateProposal(parseClaudeOutput(r.stdout), { known });
}
