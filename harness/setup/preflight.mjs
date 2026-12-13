// The checks `agent-morning setup` runs in the terminal before it opens the page.
// Each passing check prints one ✓ line; the first failure prints its fix and stops.

export function parseGitHubRemote(url) {
  const text = String(url ?? '').trim();
  const m = /^(?:https:\/\/github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)(.+)$/.exec(text);
  if (!m) return null;
  const parts = m[1].replace(/\/+$/, '').replace(/\.git$/, '').split('/');
  if (parts.length !== 2 || !parts.every((p) => /^[\w.-]+$/.test(p))) return null;
  return { owner: parts[0], repo: parts[1] };
}

export async function preflight({ exec, nodeVersion }) {
  const lines = [];
  const fail = (...more) => ({ ok: false, lines: [...lines, ...more] });

  const top = await exec('git', ['rev-parse', '--show-toplevel']);
  if (top.code !== 0) return fail('✗ Run this inside your project folder.', '  cd path/to/your-project && npx agent-morning setup');
  const dir = top.stdout.trim();

  const remote = await exec('git', ['remote', 'get-url', 'origin']);
  const repo = remote.code === 0 ? parseGitHubRemote(remote.stdout) : null;
  if (!repo) {
    return fail('✓ git repo', "✗ This project isn't on GitHub yet. Put it there first:", '  gh repo create --source . --private --push', 'Then run setup again.');
  }
  lines.push(`✓ git repo · github.com/${repo.owner}/${repo.repo}`);

  if (Number(String(nodeVersion).split('.')[0]) < 22) return fail(`✗ agent-morning needs Node 22 or newer. You have ${nodeVersion}.`);
  lines.push(`✓ node ${nodeVersion}`);

  if ((await exec('gh', ['--version'])).code !== 0) {
    return fail("✗ The GitHub CLI isn't installed. Install it from https://cli.github.com, then run setup again.");
  }
  const user = await exec('gh', ['api', 'user', '--jq', '.login']);
  const login = user.stdout.trim();
  if (user.code !== 0 || !login) return fail("✗ You're not signed in to GitHub. Run gh auth login, then run setup again.");
  lines.push(`✓ gh · signed in as ${login}`);

  if ((await exec('claude', ['--version'])).code !== 0) {
    return fail("✗ Claude Code isn't installed. Install it from https://claude.com/claude-code, then run setup again.");
  }
  // The status output also names the account; only loggedIn is read, nothing is printed.
  const auth = await exec('claude', ['auth', 'status']);
  let loggedIn = false;
  if (auth.code === 0) {
    try {
      loggedIn = JSON.parse(auth.stdout)?.loggedIn === true;
    } catch {
      loggedIn = false;
    }
  }
  if (!loggedIn) return fail("✗ You're not signed in to Claude. Run claude auth login, then run setup again.");
  lines.push('✓ claude · signed in');

  return { ok: true, repo, dir, login, lines };
}
