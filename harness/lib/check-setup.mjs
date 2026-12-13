// Turns verifyFreshClone's result into the lines agent-check prints. Each failure starts
// with a GitHub annotation titled "<name> failed" whose message is the command, which is
// how the wizard learns which command failed.

const escapeData = (s) => String(s).replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');

export function formatCheckResult(result) {
  if (result.ok) return { exitCode: 0, lines: ['✓ Your install and test commands pass.'] };
  const lines = [];
  for (const f of result.failed) {
    lines.push(`::error title=${f.name} failed::${escapeData(f.command)}`);
    lines.push(`${f.name} failed (${f.timedOut ? 'timed out' : `exit ${f.exitCode}`}): ${f.command}`);
    if (f.tail) for (const line of f.tail.split('\n')) lines.push(`    ${line}`);
  }
  return { exitCode: 1, lines };
}
