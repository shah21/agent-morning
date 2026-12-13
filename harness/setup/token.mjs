// Saving the Claude sign-in as the repo secret without Node ever seeing it.
// `claude setup-token` runs under script(1) so it gets a terminal; token-filter.pl shows
// its output until the token starts, then hands only the token to `gh secret set`.
// Node starts the pipe on the user's terminal and learns only its exit status.
import { fileURLToPath } from 'node:url';

export const FILTER_PATH = fileURLToPath(new URL('./token-filter.pl', import.meta.url));

const INNER = `'stty cols 400 2>/dev/null; exec "$CLAUDE_BIN" setup-token'`;
const FILTER = 'perl "$TOKEN_FILTER" "$TOKEN_REPO"';

export function tokenPipeCommand({ repo, platform, claudeBin = 'claude' }) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(String(repo))) throw new Error(`not a repository name: ${repo}`);
  const script = platform === 'darwin'
    ? `script -q /dev/null sh -c ${INNER} | ${FILTER}`
    : `script -q -e -c ${INNER} /dev/null | ${FILTER}`;
  return {
    cmd: 'bash',
    args: ['-o', 'pipefail', '-c', script],
    env: { CLAUDE_BIN: claudeBin, TOKEN_FILTER: FILTER_PATH, TOKEN_REPO: repo },
  };
}

export function connectClaude({ spawn, repo, platform, claudeBin }) {
  const { cmd, args, env } = tokenPipeCommand({ repo, platform, claudeBin });
  return new Promise((resolve) => {
    let done = false;
    const finish = (connected) => {
      if (done) return;
      done = true;
      resolve({ connected });
    };
    let child;
    try {
      child = spawn(cmd, args, { stdio: 'inherit', env: { ...process.env, ...env } });
    } catch {
      finish(false);
      return;
    }
    child.on('exit', (code) => finish(code === 0));
    child.on('error', () => finish(false));
  });
}

export async function secretExists({ gh, repo }) {
  const list = await gh(['secret', 'list', '--repo', repo]);
  return String(list).split('\n').some((line) => line.split('\t')[0].trim() === 'CLAUDE_CODE_OAUTH_TOKEN');
}
