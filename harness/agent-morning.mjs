#!/usr/bin/env node
// agent-morning <command>
//   setup   open the local setup page for the project in this folder
const [command] = process.argv.slice(2);
if (command === 'setup') {
  await import('./setup.mjs');
} else {
  console.error('usage: agent-morning setup');
  process.exit(2);
}
