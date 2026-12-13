import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PROPOSAL_SCHEMA, COMMAND_NAMES, buildPrompt, claudeArgs, parseClaudeOutput, validateProposal, proposeCommands, ProposalError } from '../harness/setup/propose.mjs';

const files = [{ path: 'package.json', content: '{"scripts":{"test":"vitest run"}}' }, { path: 'README.md', content: 'Copy .env.example to .env.local' }];
const nameOnly = ['pnpm-lock.yaml'];
const known = ['package.json', 'README.md', 'pnpm-lock.yaml'];
const plan = '# First task\n\n## Task 1: Add a /health page\n\n**Files:**\n- Create: `app/health/page.tsx`\n\nReturn ok.\n';
const good = () => ({
  findings: [{ file: 'package.json', text: 'test, lint and build scripts' }, { file: 'README.md', text: 'says to copy .env.example to .env.local' }],
  commands: [
    { name: 'lint', command: 'pnpm lint', from: 'package.json' },
    { name: 'test', command: ' pnpm test ', from: 'package.json' },
    { name: 'install', command: 'pnpm install --frozen-lockfile', from: 'pnpm-lock.yaml' },
  ],
  warnings: [{ title: 'Tests need DATABASE_URL', detail: 'The README says tests read it from .env.local.' }],
  sampleTask: { title: 'Add a /health page', summary: 'Add a /health page. Takes about 10 minutes.', plan },
});

test('claudeArgs gives Claude no tools, no MCP servers and a structured answer', () => {
  const args = claudeArgs();
  assert.equal(args[0], '-p');
  assert.equal(args[args.indexOf('--tools') + 1], '');
  for (const flag of ['--strict-mcp-config', '--restricted', '--no-session-persistence']) assert.ok(args.includes(flag), flag);
  assert.equal(args[args.indexOf('--output-format') + 1], 'json');
  assert.deepEqual(JSON.parse(args[args.indexOf('--json-schema') + 1]), PROPOSAL_SCHEMA);
  assert.equal(args[args.indexOf('--model') + 1], 'sonnet');
  assert.ok(!args.filter((a, i) => args[i - 1] !== '--json-schema').some((a) => /allowedTools|add-dir|dangerously|Read/.test(a)));
  assert.deepEqual(PROPOSAL_SCHEMA.properties.commands.items.properties.name.enum, COMMAND_NAMES);
});

test('buildPrompt shows each read file under its own header and lockfiles by name only', () => {
  const p = buildPrompt({ repo: 'alice/one', files, nameOnly });
  assert.match(p, /alice\/one/);
  assert.ok(p.includes('=== package.json ===\n{"scripts":{"test":"vitest run"}}'));
  assert.ok(p.includes('=== README.md ===\nCopy .env.example to .env.local'));
  assert.ok(p.includes('These files exist but are not shown:'));
  assert.match(p, /pnpm-lock\.yaml/);
  assert.match(p, /## Task 1:/);
});

test('validateProposal orders, trims and keeps a good answer', () => {
  const v = validateProposal(good(), { known });
  assert.deepEqual(v.commands, [
    { name: 'install', command: 'pnpm install --frozen-lockfile', from: 'pnpm-lock.yaml' },
    { name: 'test', command: 'pnpm test', from: 'package.json' },
    { name: 'lint', command: 'pnpm lint', from: 'package.json' },
  ]);
  assert.equal(v.findings.length, 2);
  assert.equal(v.sampleTask.title, 'Add a /health page');
  assert.equal(v.warnings[0].title, 'Tests need DATABASE_URL');
});

test('validateProposal drops unknown names, empty commands and claims about files it was not shown', () => {
  const raw = good();
  raw.commands.push({ name: 'deploy', command: 'vercel --prod', from: 'package.json' }, { name: 'build', command: '  ', from: 'package.json' });
  raw.commands[0].from = 'src/secret.ts';
  raw.findings.push({ file: '.env', text: 'has keys' });
  const v = validateProposal(raw, { known });
  assert.deepEqual(v.commands.map((c) => c.name), ['install', 'test', 'lint']);
  assert.equal(v.commands.find((c) => c.name === 'lint').from, '');
  assert.ok(!v.findings.some((f) => f.file === '.env'));
});

test('validateProposal rejects answers that would break the config or the plan', () => {
  const bad = (mutate) => {
    const raw = good();
    mutate(raw);
    assert.throws(() => validateProposal(raw, { known }), (e) => e instanceof ProposalError && e.message === "Claude's answer couldn't be used. Try again.");
  };
  bad((r) => { r.commands[0].command = 'pnpm lint\nrm -rf /'; });
  bad((r) => { r.commands[0].command = 'x'.repeat(301); });
  bad((r) => { r.commands.push({ name: 'test', command: 'npm test', from: '' }); });
  bad((r) => { r.sampleTask.plan = 'no heading here\n**Files:**\n'; });
  bad((r) => { r.sampleTask.plan = `${plan}\n## Task 2: More\n`; });
  bad((r) => { r.sampleTask.plan = '## Task 1: Thing\n\nNo file list.\n'; });
  bad((r) => { r.sampleTask.title = 'x'.repeat(61); });
  assert.throws(() => validateProposal(null, { known }), ProposalError);
  assert.throws(() => validateProposal('text', { known }), ProposalError);
});

test('parseClaudeOutput takes structured_output and never echoes what it could not parse', () => {
  const out = JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: '{}', structured_output: good() });
  assert.deepEqual(parseClaudeOutput(out), good());
  assert.throws(() => parseClaudeOutput(JSON.stringify({ type: 'result', is_error: true, result: 'boom' })), ProposalError);
  assert.throws(() => parseClaudeOutput('SECRET-LOOKING TEXT {'), (e) => e instanceof ProposalError && !e.message.includes('SECRET'));
});

test('proposeCommands runs Claude once with the prompt on stdin and returns the checked proposal', async () => {
  const calls = [];
  const runClaude = async (args, input) => {
    calls.push({ args, input });
    return { code: 0, stdout: JSON.stringify({ type: 'result', is_error: false, structured_output: good() }) };
  };
  const p = await proposeCommands({ repo: 'alice/one', files, nameOnly, runClaude });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].args, claudeArgs());
  assert.equal(calls[0].input, buildPrompt({ repo: 'alice/one', files, nameOnly }));
  assert.equal(p.commands[0].name, 'install');

  const failing = async () => ({ code: 1, stdout: '' });
  await assert.rejects(proposeCommands({ repo: 'alice/one', files, nameOnly, runClaude: failing }), { message: "Claude couldn't read your setup files. Try again." });
});
