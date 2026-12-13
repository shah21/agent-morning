#!/usr/bin/env node
// node check-setup.mjs --project <dir>
// Runs install and every check from <dir>/agent.config.json in a fresh clone, the way a
// task will. Used by the agent-check workflow on pull requests that change the config.
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { verifyFreshClone } from './lib/bootstrap.mjs';
import { formatCheckResult } from './lib/check-setup.mjs';

const { values } = parseArgs({ options: { project: { type: 'string' } }, strict: false });
if (typeof values.project !== 'string' || !values.project) {
  console.error('usage: check-setup.mjs --project <dir>');
  process.exit(2);
}
const { exitCode, lines } = formatCheckResult(await verifyFreshClone({ projectDir: resolve(values.project) }));
for (const line of lines) console.log(line);
process.exit(exitCode);
