// Which files Claude may see while proposing commands, and reading them safely.
// Files are chosen by well-known name only, and every read goes through the block list
// below, so a secret or a file outside the repo never reaches the prompt.
import { lstat, realpath, stat, readFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { basename, isAbsolute, join, sep } from 'node:path';

const MANIFESTS = ['package.json', 'pyproject.toml', 'Cargo.toml', 'go.mod', 'Gemfile', 'composer.json', 'pom.xml', 'build.gradle', 'build.gradle.kts', 'settings.gradle', 'settings.gradle.kts', 'mix.exs', 'deno.json', 'deno.jsonc', 'requirements.txt', 'requirements-dev.txt', 'Pipfile', 'setup.py', 'setup.cfg', 'tox.ini', 'pnpm-workspace.yaml', 'turbo.json', 'nx.json', 'tsconfig.json'];
const LOCKS = ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb', 'uv.lock', 'poetry.lock', 'Pipfile.lock', 'Cargo.lock', 'go.sum', 'Gemfile.lock', 'composer.lock', 'mix.lock'];
const TOOLCHAIN = ['.nvmrc', '.node-version', '.tool-versions', '.python-version', '.ruby-version', 'rust-toolchain', 'rust-toolchain.toml'];
const TASKS = ['Makefile', 'justfile', 'Taskfile.yml', 'Dockerfile', 'docker-compose.yml', 'docker-compose.yaml', 'compose.yml', 'compose.yaml'];
const CI = ['.gitlab-ci.yml', '.circleci/config.yml'];
const DOCS = ['README.md', 'README', 'CONTRIBUTING.md'];
const HOSTS = ['vercel.json', 'netlify.toml'];

export const LOCKFILES = new Set(LOCKS);

const MAX_FILES = 25;
const MAX_BYTES = 65536;
const WORKFLOW = /^\.github\/workflows\/[^/]+\.ya?ml$/;

// Rank in the well-known list, or -1. Workflows sit in the CI group.
function rank(path) {
  const groups = [MANIFESTS, LOCKS, TOOLCHAIN, TASKS, CI, DOCS, HOSTS];
  let offset = 0;
  for (const [i, group] of groups.entries()) {
    if (i === 4 && WORKFLOW.test(path)) return offset;
    const at = group.indexOf(path);
    if (at !== -1) return offset + at + (i === 4 ? 1 : 0);
    offset += group.length + (i === 4 ? 1 : 0);
  }
  return -1;
}

export function isSetupFile(path) {
  return rank(path) !== -1;
}

export function selectSetupFiles(tracked) {
  return tracked
    .filter((p) => !blockReason(p) && isSetupFile(p))
    .sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0))
    .slice(0, MAX_FILES);
}

const KEY_NAMES = new Set(['.npmrc', '.pypirc', '.netrc', '.git-credentials', 'credentials.json']);

// The checks that need only the name, in the table's order.
function blockReason(path) {
  if (isAbsolute(path) || path.split(/[\\/]/).includes('..')) return 'outside';
  const name = basename(path);
  if (name.startsWith('.env') || name.endsWith('.env')) return 'env';
  if (/\.(pem|key|p12|pfx|jks|keystore|asc|gpg|ppk)$/i.test(name) || /^id_(rsa|dsa|ecdsa|ed25519)/.test(name) || KEY_NAMES.has(name)) return 'key';
  if (!isSetupFile(path)) return 'not-setup-file';
  return null;
}

export function gitIgnored(root) {
  return (path) => new Promise((resolve) => {
    execFile('git', ['check-ignore', '-q', '--no-index', '--', path], { cwd: root }, (err) => {
      if (!err) resolve(true);
      else resolve(err.code !== 1);
    });
  });
}

export async function readSetupFiles({ root, paths, isIgnored = gitIgnored(root) }) {
  const files = [];
  const nameOnly = [];
  const blocked = [];
  const realRoot = await realpath(root);

  for (const path of paths) {
    const block = (reason) => blocked.push({ path, reason });
    const early = blockReason(path);
    if (early) {
      block(early);
      continue;
    }
    const full = join(root, path);
    let info;
    try {
      info = await lstat(full);
    } catch {
      block('missing');
      continue;
    }
    if (info.isSymbolicLink()) {
      block('symlink');
      continue;
    }
    let real;
    try {
      real = await realpath(full);
    } catch {
      block('missing');
      continue;
    }
    if (!real.startsWith(realRoot + sep)) {
      block('outside');
      continue;
    }
    if (await isIgnored(path)) {
      block('ignored');
      continue;
    }
    if (LOCKFILES.has(basename(path))) {
      nameOnly.push(path);
      continue;
    }
    const size = await stat(real);
    if (!size.isFile()) {
      block('missing');
      continue;
    }
    if (size.size > MAX_BYTES) {
      block('oversized');
      continue;
    }
    const buf = await readFile(real);
    if (buf.includes(0)) {
      block('binary');
      continue;
    }
    files.push({ path, content: buf.toString('utf8') });
  }
  return { files, nameOnly, blocked };
}
