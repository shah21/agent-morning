# Onboarding Wizard Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `npx agent-morning setup`, run inside a project, opens a local page that takes a developer from "I have a repo" to "my first task is queued".

**Architecture:** A plain Node `http` server on `127.0.0.1` serves a static page from `harness/setup/page/` and a small JSON API. Each API action is a pure module under `harness/setup/` with injected `gh`, `git`, `claude` and `spawn`, so the tests never touch the network. The token goes through a shell pipe Node only starts. Commands are proven by a new `agent-check.yml` workflow on the setup pull request.

**Tech Stack:** Node ≥ 22, built-ins only, `node:test`, Perl (token filter), bash, `script(1)`, GitHub Actions.

**Spec:** `docs/specs/onboarding-wizard.md` (mock: `docs/specs/onboarding-wizard-mock.html`)

## Global Constraints

- Node ≥ 22, no runtime dependencies. Tests never touch the network and never run the real `gh` or `claude`. They inject fakes, or put fake executables first on `PATH`.
- The token is never visible. No Node code reads, logs or returns it. The only path is `claude setup-token` → Perl filter → `gh secret set` (Task 5).
- Claude gets no tools. Only the wizard reads files, only files that pass `readSetupFiles` (Task 2), and only after the user clicks "Fill in with Claude".
- No private names in any file, fixture, commit, issue or PR. Examples use `alice/one`, `acme`.
- Copy is exact where the spec or this plan quotes it. Plain words; detail goes behind ⓘ.
- Workflows and templates pin `shah21/agent-morning` at `v0.1.0` until the release in Task 14 bumps every pin.
- `.github/**` and `agent.config.json` are protected: no agent task touches them.
- `npm test` stays green at every commit. Baseline before this plan: 617 tests.

## Decisions (the spec's "Left to the builder")

| Question | Decision |
|---|---|
| Server and page tech, port | `node:http` on `127.0.0.1`, static page with ES modules. Ports 4321–4330, first free. |
| Local-server safety | The URL carries a random key (`/setup?k=…`). Every API call is a POST that needs the `x-setup-key` header, a `Host` of `localhost:<port>` or `127.0.0.1:<port>`, and no foreign `Origin`. |
| How Claude is invoked | `claude -p --tools "" --strict-mcp-config --restricted --no-session-persistence --output-format json --json-schema <schema>`, prompt on stdin, cwd an empty temp dir. Answer read from `structured_output`. |
| How the setup PR proves the commands | A new caller `templates/agent-check.yml` that runs on pull requests changing `agent.config.json`. It checks out the harness at the pinned tag and runs `harness/check-setup.mjs`, which reuses `verifyFreshClone`. It's a separate workflow so it never displaces a queued task, the same reason `close-merged.yml` is separate. A failure becomes the annotation `<name> failed` / `<command>`, which the wizard reads. `renderFiles` adds this file, so `bootstrap.mjs` writes it too. |
| Detecting the merge | Poll `gh pr view` every 5 s. |
| PR title and body | Title `Set up agent-morning`. The body lists files, commands and Heads up (Task 8). |
| Files that already exist | Workflow and issue template files that exist on the default branch are kept as they are. `agent.config.json` and the first-task plan are always written: the form shows what goes in. |
| Where setup files are read | The local checkout (tracked files only, filtered by `readSetupFiles`). The branch is built from `origin/<default>` in a temporary worktree, so the user's working tree is never touched. |
| When labels and the Actions setting are applied | On "Open pull request", just before the push. The Review card lists them next to that button. |
| Warnings | From code: the three `lintProject` checks, a `package.json` with no lockfile, a failing default branch. From Claude: env vars and services the tests need, anything else it reads in the setup files. |
| Monorepos | One config at the root; only root setup files are read. No stop message. |
| `npx` | `package.json` gets `bin` (Task 13), so `npx github:shah21/agent-morning setup` works now. Publishing to npm stays issue #2. |

## Review Focus

1. Another website calls `http://localhost:4321/api/...` from the user's browser (CSRF), or rebinds a DNS name to 127.0.0.1. Expected: refused without the key, with a foreign `Host`, or with a foreign `Origin`. (Task 10)
2. A tracked file with a setup-file name that is really a secret or an escape: `README.md` as a symlink to a file outside the repo, `.github` as a symlink to another directory, a committed `.npmrc` with an auth token. Expected: none of it reaches the prompt. (Task 2)
3. Claude's answer is malformed: a command with a newline, an unknown command name, a plan without `## Task 1:` or with a second task. Expected: a plain "Try again" error, never a broken config or plan in the PR. (Task 3)
4. The user runs setup a second time after a setup PR is already open. Expected: the branch is force-updated and the same PR is reused, not a second PR. (Task 9)
5. The check never starts (Actions turned off in the repo). Expected: after 5 minutes the page says so, instead of spinning forever. (Task 7)

---

### Task 1: Terminal start checks

**Files:**
- Create: `harness/setup/preflight.mjs`
- Test: `test/setup-preflight.test.mjs`

**Interfaces:**
- Produces: `parseGitHubRemote(url: string) -> { owner, repo } | null`
- Produces: `preflight({ exec, nodeVersion }) -> Promise<{ ok: true, repo: { owner, repo }, dir, login, lines } | { ok: false, lines }>`, where `exec(cmd, args) -> Promise<{ code: number, stdout: string }>` never throws (code 127 when the command is missing).

Checks run in order and stop at the first failure. Each passing check adds one `✓` line; a failure adds its `✗` lines after the earlier `✓` lines:

| Check (exact `exec` call) | Pass line | Fail lines |
|---|---|---|
| `git rev-parse --show-toplevel` | none (folded into the next line) | `✗ Run this inside your project folder.` / `  cd path/to/your-project && npx agent-morning setup` |
| `git remote get-url origin` parses as GitHub | `✓ git repo · github.com/{owner}/{repo}` | `✓ git repo` / `✗ This project isn't on GitHub yet. Put it there first:` / `  gh repo create --source . --private --push` / `Then run setup again.` |
| `nodeVersion` major ≥ 22 | `✓ node {nodeVersion}` | `✗ agent-morning needs Node 22 or newer. You have {nodeVersion}.` |
| `gh --version` exits 0 | none | `✗ The GitHub CLI isn't installed. Install it from https://cli.github.com, then run setup again.` |
| `gh api user --jq .login` exits 0 | `✓ gh · signed in as {login}` | `✗ You're not signed in to GitHub. Run gh auth login, then run setup again.` |
| `claude --version` exits 0 | none | `✗ Claude Code isn't installed. Install it from https://claude.com/claude-code, then run setup again.` |
| `claude auth status` prints JSON with `loggedIn: true` | `✓ claude · signed in` | `✗ You're not signed in to Claude. Run claude auth login, then run setup again.` |

- [ ] **Step 1: Write the failing test**

Create `test/setup-preflight.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseGitHubRemote, preflight } from '../harness/setup/preflight.mjs';

test('parseGitHubRemote reads https, ssh and scp-style GitHub URLs and nothing else', () => {
  for (const url of ['https://github.com/alice/one.git', 'https://github.com/alice/one', 'https://github.com/alice/one/', 'git@github.com:alice/one.git', 'ssh://git@github.com/alice/one.git']) {
    assert.deepEqual(parseGitHubRemote(url), { owner: 'alice', repo: 'one' }, url);
  }
  for (const url of ['https://gitlab.com/alice/one.git', 'git@bitbucket.org:alice/one.git', '', 'https://github.com/alice', 'https://github.com.evil.example/alice/one']) {
    assert.equal(parseGitHubRemote(url), null, url);
  }
});

function fakeExec(overrides = {}) {
  const replies = {
    'git rev-parse --show-toplevel': { code: 0, stdout: '/home/alice/one\n' },
    'git remote get-url origin': { code: 0, stdout: 'git@github.com:alice/one.git\n' },
    'gh --version': { code: 0, stdout: 'gh version 2.96.0\n' },
    'gh api user --jq .login': { code: 0, stdout: 'alice\n' },
    'claude --version': { code: 0, stdout: '2.1.346 (Claude Code)\n' },
    'claude auth status': { code: 0, stdout: JSON.stringify({ loggedIn: true }) },
    ...overrides,
  };
  const calls = [];
  const exec = async (cmd, args) => {
    const key = [cmd, ...args].join(' ');
    calls.push(key);
    return replies[key] ?? { code: 127, stdout: '' };
  };
  return { exec, calls };
}

test('preflight passes inside a GitHub project with every tool signed in', async () => {
  const { exec } = fakeExec();
  const r = await preflight({ exec, nodeVersion: '22.4.0' });
  assert.equal(r.ok, true);
  assert.deepEqual(r.repo, { owner: 'alice', repo: 'one' });
  assert.equal(r.dir, '/home/alice/one');
  assert.equal(r.login, 'alice');
  assert.deepEqual(r.lines, ['✓ git repo · github.com/alice/one', '✓ node 22.4.0', '✓ gh · signed in as alice', '✓ claude · signed in']);
});

test('preflight outside a git repository stops at once with the fix line', async () => {
  const { exec, calls } = fakeExec({ 'git rev-parse --show-toplevel': { code: 128, stdout: '' } });
  const r = await preflight({ exec, nodeVersion: '22.4.0' });
  assert.equal(r.ok, false);
  assert.deepEqual(r.lines, ['✗ Run this inside your project folder.', '  cd path/to/your-project && npx agent-morning setup']);
  assert.equal(calls.length, 1);
});

test('preflight without a GitHub remote tells the user how to put the project on GitHub', async () => {
  const expected = ['✓ git repo', "✗ This project isn't on GitHub yet. Put it there first:", '  gh repo create --source . --private --push', 'Then run setup again.'];
  const none = await preflight({ exec: fakeExec({ 'git remote get-url origin': { code: 2, stdout: '' } }).exec, nodeVersion: '22.4.0' });
  assert.equal(none.ok, false);
  assert.deepEqual(none.lines, expected);
  const gitlab = await preflight({ exec: fakeExec({ 'git remote get-url origin': { code: 0, stdout: 'https://gitlab.com/alice/one.git\n' } }).exec, nodeVersion: '22.4.0' });
  assert.deepEqual(gitlab.lines, expected);
});

test('preflight names the missing or signed-out tool', async () => {
  const last = async (overrides, nodeVersion = '22.4.0') => {
    const r = await preflight({ exec: fakeExec(overrides).exec, nodeVersion });
    assert.equal(r.ok, false);
    return r.lines.at(-1);
  };
  assert.equal(await last({}, '20.11.0'), '✗ agent-morning needs Node 22 or newer. You have 20.11.0.');
  assert.equal(await last({ 'gh --version': { code: 127, stdout: '' } }), "✗ The GitHub CLI isn't installed. Install it from https://cli.github.com, then run setup again.");
  assert.equal(await last({ 'gh api user --jq .login': { code: 1, stdout: '' } }), "✗ You're not signed in to GitHub. Run gh auth login, then run setup again.");
  assert.equal(await last({ 'claude --version': { code: 127, stdout: '' } }), "✗ Claude Code isn't installed. Install it from https://claude.com/claude-code, then run setup again.");
  const signedOut = "✗ You're not signed in to Claude. Run claude auth login, then run setup again.";
  assert.equal(await last({ 'claude auth status': { code: 0, stdout: JSON.stringify({ loggedIn: false }) } }), signedOut);
  assert.equal(await last({ 'claude auth status': { code: 0, stdout: 'not json' } }), signedOut);
  assert.equal(await last({ 'claude auth status': { code: 1, stdout: '' } }), signedOut);
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `node --test test/setup-preflight.test.mjs`
Expected: FAIL, cannot find module `harness/setup/preflight.mjs`.

- [ ] **Step 3: Implement `parseGitHubRemote` and `preflight` in `harness/setup/preflight.mjs`**

Match the host exactly (`github.com`), strip a trailing `.git` and `/`, and require exactly `owner/repo`.

- [ ] **Step 4: Run the test, then the suite**

Run: `node --test test/setup-preflight.test.mjs && npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add harness/setup/preflight.mjs test/setup-preflight.test.mjs
git commit -m "feat(setup): terminal start checks"
```

---

### Task 2: Choosing and safely reading setup files

**Files:**
- Create: `harness/setup/setup-files.mjs`
- Test: `test/setup-files.test.mjs`

**Interfaces:**
- Produces: `LOCKFILES: Set<string>`: basenames Claude gets by name only, never content.
- Produces: `isSetupFile(path: string) -> boolean`
- Produces: `selectSetupFiles(tracked: string[]) -> string[]`: names only, at most 25, in the order of the list below (manifests first), then by path.
- Produces: `gitIgnored(root: string) -> (path: string) => Promise<boolean>`: `git check-ignore -q --no-index -- <path>` in `root`. Exit 0 → true, exit 1 → false, anything else → true (fail closed).
- Produces: `readSetupFiles({ root, paths, isIgnored = gitIgnored(root) }) -> Promise<{ files: [{ path, content }], nameOnly: string[], blocked: [{ path, reason }] }>`

The well-known list, root level unless a path is shown. Order matters, because the first selected file is the "like {first file}" in the copy:
1. Manifests: `package.json`, `pyproject.toml`, `Cargo.toml`, `go.mod`, `Gemfile`, `composer.json`, `pom.xml`, `build.gradle`, `build.gradle.kts`, `settings.gradle`, `settings.gradle.kts`, `mix.exs`, `deno.json`, `deno.jsonc`, `requirements.txt`, `requirements-dev.txt`, `Pipfile`, `setup.py`, `setup.cfg`, `tox.ini`, `pnpm-workspace.yaml`, `turbo.json`, `nx.json`, `tsconfig.json`
2. Lockfiles (`LOCKFILES`, name only): `package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, `bun.lock`, `bun.lockb`, `uv.lock`, `poetry.lock`, `Pipfile.lock`, `Cargo.lock`, `go.sum`, `Gemfile.lock`, `composer.lock`, `mix.lock`
3. Toolchain: `.nvmrc`, `.node-version`, `.tool-versions`, `.python-version`, `.ruby-version`, `rust-toolchain`, `rust-toolchain.toml`
4. Tasks and containers: `Makefile`, `justfile`, `Taskfile.yml`, `Dockerfile`, `docker-compose.yml`, `docker-compose.yaml`, `compose.yml`, `compose.yaml`
5. CI: `.github/workflows/*.yml`, `.github/workflows/*.yaml`, `.gitlab-ci.yml`, `.circleci/config.yml`
6. Docs: `README.md`, `README`, `CONTRIBUTING.md`
7. Hosts: `vercel.json`, `netlify.toml`

`readSetupFiles` checks each requested path in this order. The first rule that matches is the reason, and a blocked file is never opened:

| Reason | Rule |
|---|---|
| `outside` | absolute path, a `..` segment, or (checked after `missing`) a real path not inside the real path of `root` |
| `env` | basename starts with `.env` or ends with `.env` (`.env.example` included) |
| `key` | basename matches `/\.(pem|key|p12|pfx|jks|keystore|asc|gpg|ppk)$/i`, starts with `id_rsa`, `id_dsa`, `id_ecdsa` or `id_ed25519`, or is one of `.npmrc`, `.pypirc`, `.netrc`, `.git-credentials`, `credentials.json` |
| `not-setup-file` | `isSetupFile(path)` is false |
| `missing` | the file doesn't exist |
| `symlink` | `lstat` says the path itself is a symbolic link |
| `outside` | real-path check above (catches a symlinked parent directory) |
| `ignored` | `isIgnored(path)` is true |
| (name only) | basename is in `LOCKFILES`: goes to `nameOnly`, not read |
| `oversized` | larger than 65,536 bytes |
| `binary` | contains a NUL byte |

- [ ] **Step 1: Write the failing test**

Create `test/setup-files.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { selectSetupFiles, readSetupFiles, gitIgnored, LOCKFILES, isSetupFile } from '../harness/setup/setup-files.mjs';

const ID = ['-c', 'user.name=t', '-c', 'user.email=t@example.com'];
function repo(files, { symlinks = {}, forceAdd = [] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'setup-files-'));
  const git = (...a) => execFileSync('git', [...ID, ...a], { cwd: dir });
  git('init', '-q', '-b', 'main');
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(join(dir, name, '..'), { recursive: true });
    writeFileSync(join(dir, name), content);
  }
  for (const [name, target] of Object.entries(symlinks)) symlinkSync(target, join(dir, name));
  git('add', '-A');
  for (const name of forceAdd) git('add', '-f', name);
  git('commit', '-qm', 'init');
  return dir;
}

test('selectSetupFiles keeps well-known setup files by name, manifests first, never env or source files', () => {
  const tracked = ['src/index.ts', 'README.md', 'pnpm-lock.yaml', 'package.json', '.env.example', '.env', '.github/workflows/ci.yml', 'packages/web/package.json', 'Dockerfile', 'docs/README.md', 'vercel.json', '.github/dependabot.yml'];
  const picked = selectSetupFiles(tracked);
  assert.equal(picked[0], 'package.json');
  assert.deepEqual([...picked].sort(), ['.github/workflows/ci.yml', 'Dockerfile', 'README.md', 'package.json', 'pnpm-lock.yaml', 'vercel.json']);
  assert.ok(LOCKFILES.has('pnpm-lock.yaml'));
  assert.equal(isSetupFile('src/index.ts'), false);
  assert.equal(isSetupFile('.github/workflows/release.yaml'), true);
});

test('selectSetupFiles caps the list at 25 files', () => {
  const tracked = Array.from({ length: 40 }, (_, i) => `.github/workflows/w${String(i).padStart(2, '0')}.yml`);
  assert.equal(selectSetupFiles(tracked).length, 25);
});

test('readSetupFiles reads approved files and passes lockfiles by name only', async () => {
  const dir = repo({ 'package.json': '{"scripts":{"test":"vitest"}}', 'pnpm-lock.yaml': 'lockfileVersion: 9', 'README.md': '# One' });
  const r = await readSetupFiles({ root: dir, paths: ['package.json', 'README.md', 'pnpm-lock.yaml'] });
  assert.deepEqual(r.files, [{ path: 'package.json', content: '{"scripts":{"test":"vitest"}}' }, { path: 'README.md', content: '# One' }]);
  assert.deepEqual(r.nameOnly, ['pnpm-lock.yaml']);
  assert.deepEqual(r.blocked, []);
});

test('readSetupFiles refuses everything on the block list, whatever the request says', async () => {
  const outsideDir = mkdtempSync(join(tmpdir(), 'setup-outside-'));
  const outside = join(outsideDir, 'secret.txt');
  writeFileSync(outside, 'TOP SECRET');
  const dir = repo(
    {
      'package.json': '{}',
      '.env.example': 'API_KEY=',
      'deploy.pem': 'KEY',
      '.npmrc': '//registry.npmjs.org/:_authToken=abc',
      'src/app.js': 'code',
      '.gitignore': 'Makefile\n',
      Makefile: 'test:\n\ttrue\n',
      Dockerfile: 'x'.repeat(70 * 1024),
      'compose.yaml': 'a\u0000b',
    },
    { symlinks: { 'README.md': outside }, forceAdd: ['Makefile'] },
  );
  const paths = ['package.json', '.env.example', 'deploy.pem', '.npmrc', 'src/app.js', '../secret.txt', outside, 'README.md', 'Makefile', 'Dockerfile', 'compose.yaml', 'Cargo.toml'];
  const r = await readSetupFiles({ root: dir, paths });
  assert.deepEqual(r.files.map((f) => f.path), ['package.json']);
  assert.deepEqual(Object.fromEntries(r.blocked.map((b) => [b.path, b.reason])), {
    '.env.example': 'env',
    'deploy.pem': 'key',
    '.npmrc': 'key',
    'src/app.js': 'not-setup-file',
    '../secret.txt': 'outside',
    [outside]: 'outside',
    'README.md': 'symlink',
    Makefile: 'ignored',
    Dockerfile: 'oversized',
    'compose.yaml': 'binary',
    'Cargo.toml': 'missing',
  });
  assert.ok(!JSON.stringify(r).includes('TOP SECRET'));
  assert.ok(!JSON.stringify(r).includes('_authToken'));
});

test('readSetupFiles refuses a setup file reached through a symlinked directory', async () => {
  const outsideDir = mkdtempSync(join(tmpdir(), 'setup-outside-'));
  mkdirSync(join(outsideDir, 'workflows'));
  writeFileSync(join(outsideDir, 'workflows', 'ci.yml'), 'TOP SECRET');
  const dir = repo({ 'package.json': '{}' }, { symlinks: { '.github': outsideDir } });
  const r = await readSetupFiles({ root: dir, paths: ['.github/workflows/ci.yml'] });
  assert.deepEqual(r.files, []);
  assert.deepEqual(r.blocked, [{ path: '.github/workflows/ci.yml', reason: 'outside' }]);
});

test('gitIgnored fails closed outside a git repository', async () => {
  const notRepo = mkdtempSync(join(tmpdir(), 'setup-norepo-'));
  writeFileSync(join(notRepo, 'package.json'), '{}');
  assert.equal(await gitIgnored(notRepo)('package.json'), true);
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `node --test test/setup-files.test.mjs`
Expected: FAIL, cannot find module.

- [ ] **Step 3: Implement the module in `harness/setup/setup-files.mjs`**

Use `fs.promises` (`lstat`, `realpath`, `stat`, `readFile`) and `execFile` for `git check-ignore`. Check the size with `stat` before reading. Decode as UTF-8 only after the NUL check.

- [ ] **Step 4: Run the test, then the suite**

Run: `node --test test/setup-files.test.mjs && npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add harness/setup/setup-files.mjs test/setup-files.test.mjs
git commit -m "feat(setup): choose setup files by name and read them behind a block list"
```

---

### Task 3: Asking Claude for the commands

**Files:**
- Create: `harness/setup/propose.mjs`
- Test: `test/setup-propose.test.mjs`

**Interfaces:**
- Consumes: the `{ files, nameOnly }` shape from Task 2.
- Produces: `COMMAND_NAMES = ['install', 'test', 'typecheck', 'format', 'lint', 'build']`
- Produces: `PROPOSAL_SCHEMA`: a JSON Schema object: `{ findings: [{ file, text }], commands: [{ name (enum COMMAND_NAMES), command, from }], warnings: [{ title, detail }], sampleTask: { title, summary, plan } }`, all required, `additionalProperties: false` at every level.
- Produces: `claudeArgs({ model = 'sonnet' } = {}) -> string[]`: exactly `['-p', '--tools', '', '--strict-mcp-config', '--restricted', '--no-session-persistence', '--model', model, '--output-format', 'json', '--json-schema', JSON.stringify(PROPOSAL_SCHEMA)]`
- Produces: `buildPrompt({ repo, files, nameOnly }) -> string`
- Produces: `parseClaudeOutput(stdout: string) -> object`: the `structured_output` of the result JSON.
- Produces: `validateProposal(raw, { known: string[] }) -> Proposal`: `known` is every file Claude was shown, read or by name.
- Produces: `proposeCommands({ repo, files, nameOnly, runClaude }) -> Promise<Proposal>`, where `runClaude(args, input) -> Promise<{ code, stdout }>`
- Produces: `class ProposalError extends Error`. Messages: `Claude couldn't read your setup files. Try again.` when the run exits non-zero; `Claude's answer couldn't be used. Try again.` for any bad answer. Neither echoes Claude's output.

`Proposal` is `{ findings, commands, warnings, sampleTask }`, with these rules applied:
- `commands` sorted in `COMMAND_NAMES` order, unknown names dropped, commands trimmed, empty commands dropped. Duplicate names, a newline in a command, or a command over 300 characters throw.
- `from` kept only if it is in `known`, otherwise `''`. `findings` whose `file` isn't in `known` are dropped.
- `sampleTask.plan` must contain a line starting `## Task 1: ` and a `**Files:**` line, and must not contain `## Task 2:`, otherwise throw. `sampleTask.title` at most 60 characters, otherwise throw.

`buildPrompt` says, in plain words: you are setting up a GitHub Actions job (Ubuntu 24.04, Node 22 with corepack) for `{repo}`; propose one install command and the checks (test first) that prove a change didn't break anything; use only the files below; write one finding per file in under 12 words; add warnings for env vars, services or system packages the commands need; write a sample task small enough for 10–15 minutes as a plan with exactly one `## Task 1:` heading, a `**Files:**` list and complete test steps. Each read file appears as a line `=== {path} ===`, then its content. The `nameOnly` files are listed after the line `These files exist but are not shown:`.

- [ ] **Step 1: Write the failing test**

Create `test/setup-propose.test.mjs`:

```js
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
```

- [ ] **Step 2: Run it to verify it fails**

Run: `node --test test/setup-propose.test.mjs`
Expected: FAIL, cannot find module.

- [ ] **Step 3: Implement the module in `harness/setup/propose.mjs`**

- [ ] **Step 4: Run the test, then the suite**

Run: `node --test test/setup-propose.test.mjs && npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add harness/setup/propose.mjs test/setup-propose.test.mjs
git commit -m "feat(setup): ask Claude for install and check commands with no tools"
```

---

### Task 4: Project facts and warnings from code

**Files:**
- Create: `harness/setup/project.mjs`
- Test: `test/setup-project.test.mjs`

**Interfaces:**
- Consumes: `lintProject` from `harness/lib/bootstrap.mjs`.
- Produces: `getProject({ repo: { owner, repo }, dir, gh, git }) -> Promise<Project>`, where `gh(args) -> Promise<string>` and `git(args) -> Promise<string>` throw on failure. `Project` is `{ owner, name, fullName, private, isOrg, admin, defaultBranch, login, dir, branch, unpushed }`.
  - `gh(['api', 'repos/{owner}/{repo}'])` gives `full_name`, `private`, `default_branch`, `owner.type` (`isOrg` is `owner.type === 'Organization'`), `permissions.admin`.
  - `gh(['api', 'user', '--jq', '.login'])` gives the login.
  - `git(['rev-parse', '--abbrev-ref', 'HEAD'])` gives the branch, then `git(['fetch', '-q', 'origin', defaultBranch])`, then `git(['rev-list', '--count', 'origin/{d}..{d}'])` gives `unpushed`. If either of the last two fails, `unpushed` is 0.
- Produces: `projectBlocker(project) -> null | { title, detail }`. Organisation first, then admin:
  - org: `agent-morning works with personal repositories for now` / `{owner} is an organisation. Support for organisations is coming later.`
  - not admin: `You need to be an admin of {fullName}` / `Only repo admins can save secrets and let the agent open pull requests. Ask the owner to make you an admin, or to run setup themselves.`
- Produces: `defaultBranchStatus({ gh, repo: 'owner/name', branch }) -> Promise<'success' | 'failure' | 'pending' | 'none'>` from `gh(['api', 'repos/{repo}/commits/{branch}/check-runs', '--jq', '[.check_runs[].conclusion]'])`. Any `failure`, `timed_out` or `cancelled` → failure; empty → none; any `null` → pending; otherwise success. A `gh` error → none.
- Produces: `codeWarnings({ tracked, readText, branchStatus, defaultBranch }) -> [{ title, detail }]`. `readText(path)` returns a string or null. `lintProject` gets the parsed `package.json` (null if invalid), `.gitignore`, the set of root-level names from `tracked`, and `vercel.json`. Titles for its advice, chosen by what the advice mentions:

| Advice mentions | Title | Detail |
|---|---|---|
| `.env.example` | `.gitignore hides .env.example` | the `lintProject` text |
| `next typegen` | `A check needs generated types` | the `lintProject` text |
| `Vercel` | `Vercel builds every agent branch` | the `lintProject` text |
| (code) `package.json` tracked, no `package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, `bun.lock` or `bun.lockb` | `No lockfile` | `Without a lockfile, each task may install different versions than you do.` |
| (code) `branchStatus === 'failure'` | `Checks fail on {defaultBranch}` | `Tasks start from {defaultBranch}. While its checks fail there, every task stops as "base is red".` |

- [ ] **Step 1: Write the failing test**

Create `test/setup-project.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getProject, projectBlocker, defaultBranchStatus, codeWarnings } from '../harness/setup/project.mjs';

function fake(replies) {
  const calls = [];
  const run = async (args) => {
    calls.push(args.join(' '));
    for (const [pattern, reply] of Object.entries(replies)) {
      if (args.join(' ').includes(pattern)) {
        if (reply instanceof Error) throw reply;
        return reply;
      }
    }
    throw new Error(`unexpected: ${args.join(' ')}`);
  };
  return { run, calls };
}

const repoJson = (over = {}) => JSON.stringify({ full_name: 'alice/one', private: true, default_branch: 'main', owner: { login: 'alice', type: 'User' }, permissions: { admin: true }, ...over });

test('getProject gathers what the Project step shows', async () => {
  const gh = fake({ 'api repos/alice/one': repoJson(), 'api user': 'alice\n' });
  const git = fake({ 'rev-parse --abbrev-ref HEAD': 'main\n', 'fetch -q origin main': '', 'rev-list --count origin/main..main': '2\n' });
  const p = await getProject({ repo: { owner: 'alice', repo: 'one' }, dir: '/home/alice/one', gh: gh.run, git: git.run });
  assert.deepEqual(p, { owner: 'alice', name: 'one', fullName: 'alice/one', private: true, isOrg: false, admin: true, defaultBranch: 'main', login: 'alice', dir: '/home/alice/one', branch: 'main', unpushed: 2 });
});

test('getProject counts no unpushed commits when the local default branch is missing', async () => {
  const gh = fake({ 'api repos/alice/one': repoJson(), 'api user': 'alice\n' });
  const git = fake({ 'rev-parse --abbrev-ref HEAD': 'feature\n', 'fetch -q origin main': '', 'rev-list': new Error('unknown revision') });
  const p = await getProject({ repo: { owner: 'alice', repo: 'one' }, dir: '/x', gh: gh.run, git: git.run });
  assert.equal(p.unpushed, 0);
  assert.equal(p.branch, 'feature');
});

test('projectBlocker stops organisation repositories first, then non-admins', () => {
  const base = { owner: 'alice', fullName: 'alice/one', isOrg: false, admin: true };
  assert.equal(projectBlocker(base), null);
  assert.deepEqual(projectBlocker({ ...base, owner: 'acme', fullName: 'acme/one', isOrg: true, admin: false }), {
    title: 'agent-morning works with personal repositories for now',
    detail: 'acme is an organisation. Support for organisations is coming later.',
  });
  assert.deepEqual(projectBlocker({ ...base, admin: false }), {
    title: 'You need to be an admin of alice/one',
    detail: 'Only repo admins can save secrets and let the agent open pull requests. Ask the owner to make you an admin, or to run setup themselves.',
  });
});

test('defaultBranchStatus reduces check-run conclusions to one word', async () => {
  const status = (reply) => defaultBranchStatus({ gh: fake({ 'commits/main/check-runs': reply }).run, repo: 'alice/one', branch: 'main' });
  assert.equal(await status('["success","skipped"]'), 'success');
  assert.equal(await status('[]'), 'none');
  assert.equal(await status('[null,"success"]'), 'pending');
  assert.equal(await status('["failure","success"]'), 'failure');
  assert.equal(await status('["timed_out"]'), 'failure');
  assert.equal(await status(new Error('404')), 'none');
});

test('codeWarnings turns known gotchas into plain Heads up items', () => {
  const texts = (map) => (p) => map[p] ?? null;
  const titles = (tracked, map, branchStatus = 'success') => codeWarnings({ tracked, readText: texts(map), branchStatus, defaultBranch: 'main' }).map((w) => w.title);

  assert.deepEqual(titles(['package.json', 'pnpm-lock.yaml', '.gitignore'], { 'package.json': '{"scripts":{"test":"x"}}', '.gitignore': 'node_modules\n' }), []);
  assert.deepEqual(titles(['package.json', 'yarn.lock', '.gitignore'], { 'package.json': '{}', '.gitignore': '.env*\n' }), ['.gitignore hides .env.example']);
  assert.deepEqual(titles(['package.json', 'yarn.lock', 'vercel.json'], { 'package.json': '{}', 'vercel.json': '{}' }), ['Vercel builds every agent branch']);
  assert.deepEqual(titles(['package.json', 'yarn.lock'], { 'package.json': '{"dependencies":{"next":"16"},"scripts":{"typecheck":"tsc --noEmit"}}' }), ['A check needs generated types']);
  assert.deepEqual(titles(['package.json'], { 'package.json': '{}' }), ['No lockfile']);
  assert.deepEqual(titles(['Cargo.toml'], {}), []);
  assert.deepEqual(titles(['package.json'], { 'package.json': 'not json' }), ['No lockfile']);

  const red = codeWarnings({ tracked: ['Cargo.toml'], readText: () => null, branchStatus: 'failure', defaultBranch: 'main' });
  assert.deepEqual(red, [{ title: 'Checks fail on main', detail: 'Tasks start from main. While its checks fail there, every task stops as "base is red".' }]);
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `node --test test/setup-project.test.mjs`
Expected: FAIL, cannot find module.

- [ ] **Step 3: Implement the module in `harness/setup/project.mjs`**

- [ ] **Step 4: Run the test, then the suite**

Run: `node --test test/setup-project.test.mjs && npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add harness/setup/project.mjs test/setup-project.test.mjs
git commit -m "feat(setup): project facts, blockers and warnings from code"
```

---

### Task 5: The token pipe

**Files:**
- Create: `harness/setup/token-filter.pl`
- Create: `harness/setup/token.mjs`
- Test: `test/setup-token.test.mjs`

**Interfaces:**
- Produces: `FILTER_PATH`: absolute path of `token-filter.pl`.
- Produces: `tokenPipeCommand({ repo, platform, claudeBin = 'claude' }) -> { cmd: 'bash', args: ['-o', 'pipefail', '-c', script], env: { CLAUDE_BIN, TOKEN_FILTER, TOKEN_REPO } }`. Throws if `repo` doesn't match `/^[\w.-]+\/[\w.-]+$/`. The repo and paths travel only in `env`, never inside `script`. `script` is exactly:
  - `darwin`: `script -q /dev/null sh -c 'stty cols 400 2>/dev/null; exec "$CLAUDE_BIN" setup-token' | perl "$TOKEN_FILTER" "$TOKEN_REPO"`
  - any other platform: `script -q -e -c 'stty cols 400 2>/dev/null; exec "$CLAUDE_BIN" setup-token' /dev/null | perl "$TOKEN_FILTER" "$TOKEN_REPO"`
- Produces: `connectClaude({ spawn, repo, platform, claudeBin }) -> Promise<{ connected: boolean }>`. It calls `spawn(cmd, args, { stdio: 'inherit', env: { ...process.env, ...env } })` and resolves on `exit` (code 0 → connected) or `error` (not connected). It never attaches to the child's output.
- Produces: `secretExists({ gh, repo }) -> Promise<boolean>`: `gh(['secret', 'list', '--repo', repo])`, first tab-separated column equals `CLAUDE_CODE_OAUTH_TOKEN`.

`token-filter.pl <owner/repo>` is the spike's filter (`docs/specs/onboarding-wizard.md`, Constraints), with these behaviours:
- Display target: `$ENV{TOKEN_FILTER_DISPLAY}` if set, else `/dev/tty`. Output passes through unchanged until `sk-ant-` appears. A chunk tail that could be the start of `sk-ant-` is held back. From the token on, nothing more is shown. The line `[signed in]` is shown once in its place.
- At end of input, strip escape codes and collect the unique matches of `sk-ant-oat01-[A-Za-z0-9_-]{80,}`. With exactly one, open a pipe to `gh secret set CLAUDE_CODE_OAUTH_TOKEN --repo <owner/repo>`, write the token with no newline, close, and exit with gh's status. Otherwise show `✗ Couldn't find your Claude sign-in in the output. Try again.` and exit 3 without running gh.
- Writes nothing to stdout or stderr itself.

- [ ] **Step 1: Write the failing test**

Create `test/setup-token.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { FILTER_PATH, tokenPipeCommand, connectClaude, secretExists } from '../harness/setup/token.mjs';

const TOKEN = `sk-ant-oat01-${'Ab9_-'.repeat(19)}x`;
const output = (token = TOKEN) => `Opening browser to sign in\r\n\u001b[32m✓\u001b[0m Long-lived authentication token created\r\r\n\r\r\nYour OAuth token (valid for 1 year):\r\r\n\r\r\n\u001b[1m${token}\u001b[22m\r\r\n\r\r\nStore this token securely. You won't be able to see it again.\r\r\n`;

function sandbox(ghExit = 0) {
  const dir = mkdtempSync(join(tmpdir(), 'setup-token-'));
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'gh'), `#!/bin/sh\necho "$@" > "$GH_ARGS"\ncat > "$GH_STDIN"\nexit ${ghExit}\n`, { mode: 0o755 });
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, TOKEN_FILTER_DISPLAY: join(dir, 'display.txt'), GH_ARGS: join(dir, 'args.txt'), GH_STDIN: join(dir, 'stdin.txt') };
  const read = (f) => (existsSync(join(dir, f)) ? readFileSync(join(dir, f), 'utf8') : null);
  return { env, read };
}

function runFilter(input, ghExit = 0) {
  const s = sandbox(ghExit);
  const r = spawnSync('perl', [FILTER_PATH, 'alice/one'], { input, env: s.env, encoding: 'utf8' });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, display: s.read('display.txt'), ghArgs: s.read('args.txt'), ghStdin: s.read('stdin.txt') };
}

test('the filter sends exactly the token to gh secret set and never shows it', () => {
  const r = runFilter(output());
  assert.equal(r.status, 0);
  assert.equal(r.ghStdin, TOKEN);
  assert.equal(r.ghArgs.trim(), 'secret set CLAUDE_CODE_OAUTH_TOKEN --repo alice/one');
  assert.match(r.display, /Your OAuth token/);
  assert.match(r.display, /\[signed in\]/);
  assert.doesNotMatch(r.display, /sk-ant-/);
  assert.doesNotMatch(r.display, /Store this token/);
  assert.equal(r.stdout, '');
  assert.equal(r.stderr, '');
});

test('the filter holds back a split prefix so no part of the token reaches the screen', () => {
  const s = sandbox();
  const full = output();
  const cut = full.indexOf('sk-ant-') + 5;
  const r = spawnSync('sh', ['-c', '{ printf "%s" "$P1"; sleep 0.3; printf "%s" "$P2"; } | perl "$FILTER" alice/one'], {
    env: { ...s.env, P1: full.slice(0, cut), P2: full.slice(cut), FILTER: FILTER_PATH },
    encoding: 'utf8',
  });
  assert.equal(r.status, 0);
  assert.doesNotMatch(s.read('display.txt'), /sk-an/);
  assert.equal(s.read('stdin.txt'), TOKEN);
});

test('the filter refuses when there is no token or two different ones, and accepts a redrawn one', () => {
  const none = runFilter('Sign-in cancelled\n');
  assert.equal(none.status, 3);
  assert.equal(none.ghStdin, null);
  assert.match(none.display, /Couldn't find your Claude sign-in in the output\. Try again\./);

  const other = `sk-ant-oat01-${'Zz8'.repeat(30)}`;
  const two = runFilter(output() + output(other));
  assert.equal(two.status, 3);
  assert.equal(two.ghStdin, null);

  const redrawn = runFilter(output() + output());
  assert.equal(redrawn.status, 0);
  assert.equal(redrawn.ghStdin, TOKEN);
});

test('the filter passes on a gh failure', () => {
  const r = runFilter(output(), 1);
  assert.notEqual(r.status, 0);
});

test('tokenPipeCommand keeps the repo out of the shell text and uses the spike pipe per platform', () => {
  const mac = tokenPipeCommand({ repo: 'alice/one', platform: 'darwin', claudeBin: '/usr/local/bin/claude' });
  assert.equal(mac.cmd, 'bash');
  assert.deepEqual(mac.args.slice(0, 3), ['-o', 'pipefail', '-c']);
  assert.equal(mac.args[3], `script -q /dev/null sh -c 'stty cols 400 2>/dev/null; exec "$CLAUDE_BIN" setup-token' | perl "$TOKEN_FILTER" "$TOKEN_REPO"`);
  assert.deepEqual(mac.env, { CLAUDE_BIN: '/usr/local/bin/claude', TOKEN_FILTER: FILTER_PATH, TOKEN_REPO: 'alice/one' });
  const linux = tokenPipeCommand({ repo: 'alice/one', platform: 'linux' });
  assert.equal(linux.args[3], `script -q -e -c 'stty cols 400 2>/dev/null; exec "$CLAUDE_BIN" setup-token' /dev/null | perl "$TOKEN_FILTER" "$TOKEN_REPO"`);
  assert.equal(linux.env.CLAUDE_BIN, 'claude');
  assert.ok(!linux.args[3].includes('alice'));
  assert.throws(() => tokenPipeCommand({ repo: 'alice/one; rm -rf ~', platform: 'linux' }));
});

test('connectClaude runs the pipe on the terminal and only learns the exit status', async () => {
  const seen = [];
  const spawn = (cmd, args, opts) => {
    seen.push({ cmd, args, opts });
    const child = new EventEmitter();
    setImmediate(() => child.emit('exit', seen.length === 1 ? 0 : 3));
    return child;
  };
  assert.deepEqual(await connectClaude({ spawn, repo: 'alice/one', platform: 'linux' }), { connected: true });
  assert.equal(seen[0].cmd, 'bash');
  assert.equal(seen[0].opts.stdio, 'inherit');
  assert.equal(seen[0].opts.env.TOKEN_REPO, 'alice/one');
  assert.deepEqual(await connectClaude({ spawn, repo: 'alice/one', platform: 'linux' }), { connected: false });

  const broken = () => {
    const child = new EventEmitter();
    setImmediate(() => child.emit('error', new Error('ENOENT')));
    return child;
  };
  assert.deepEqual(await connectClaude({ spawn: broken, repo: 'alice/one', platform: 'linux' }), { connected: false });
});

test('secretExists looks for the exact secret name', async () => {
  const gh = (reply) => async () => reply;
  assert.equal(await secretExists({ gh: gh('CLAUDE_CODE_OAUTH_TOKEN\t2026-12-13T14:56:31Z\n'), repo: 'alice/one' }), true);
  assert.equal(await secretExists({ gh: gh('CLAUDE_CODE_OAUTH_TOKEN_2\t2026-12-13T14:56:31Z\n'), repo: 'alice/one' }), false);
  assert.equal(await secretExists({ gh: gh(''), repo: 'alice/one' }), false);
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `node --test test/setup-token.test.mjs`
Expected: FAIL, cannot find module.

- [ ] **Step 3: Implement `harness/setup/token-filter.pl` and `harness/setup/token.mjs`**

Start from the spike filter in the spec. `FILTER_PATH` is `fileURLToPath(new URL('./token-filter.pl', import.meta.url))`.

- [ ] **Step 4: Run the test, then the suite**

Run: `node --test test/setup-token.test.mjs && npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add harness/setup/token-filter.pl harness/setup/token.mjs test/setup-token.test.mjs
git commit -m "feat(setup): token pipe from claude setup-token to the repo secret"
```

---

### Task 6: Proving the commands on GitHub (agent-check)

**Files:**
- Create: `templates/agent-check.yml`
- Create: `harness/lib/check-setup.mjs`
- Create: `harness/check-setup.mjs`
- Modify: `harness/lib/bootstrap.mjs` (`renderFiles` adds `.github/workflows/agent-check.yml`)
- Modify: `harness/bootstrap.mjs` (the `existing` list includes it)
- Modify: `docs/bootstrap.md` (one line: the new file and what it does)
- Modify: `test/bootstrap.test.mjs` (the `renderFiles` test, replacement below)
- Modify: `test/templates.test.mjs` (append one test)
- Test: `test/check-setup.test.mjs`

**Interfaces:**
- Consumes: `verifyFreshClone` from `harness/lib/bootstrap.mjs`.
- Produces: `formatCheckResult(result) -> { exitCode, lines }`, where `result` is `verifyFreshClone`'s `{ ok, failed }`.
  - ok: `{ exitCode: 0, lines: ['✓ Your install and test commands pass.'] }`
  - each failure adds `::error title={name} failed::{command escaped}`, then `{name} failed (exit {code}): {command}` or `{name} failed (timed out): {command}`, then each tail line indented four spaces. `exitCode` is 1. Escaping for the annotation: `%` → `%25`, `\r` → `%0D`, `\n` → `%0A`.
- Produces: `node harness/check-setup.mjs --project <dir>` prints the lines and exits with `exitCode`. Without `--project`, it prints `usage: check-setup.mjs --project <dir>` and exits 2.
- Produces: the check run name `agent-check`, which Task 9 reads.

`templates/agent-check.yml`, exactly:

```yaml
name: agent-check

# Proves agent.config.json on GitHub's Linux runners whenever a pull request changes it,
# so a wrong install or check command fails here, not on the first task.
# A separate workflow on purpose: the agent queue keeps at most one pending run per
# concurrency group, so an extra event there could displace a task.
on:
  pull_request:
    paths: [agent.config.json]

permissions:
  contents: read

jobs:
  check:
    name: agent-check
    if: github.event.pull_request.head.repo.full_name == github.repository
    runs-on: ubuntu-24.04
    timeout-minutes: 60
    steps:
      - name: Checkout project
        uses: actions/checkout@v4
        with:
          path: project
          persist-credentials: false

      - name: Checkout harness
        uses: actions/checkout@v4
        with:
          repository: shah21/agent-morning
          ref: v0.1.0
          path: .harness
          persist-credentials: false

      - uses: actions/setup-node@v4
        with:
          node-version: '22'

      - run: corepack enable

      - name: Run install and checks
        run: node .harness/harness/check-setup.mjs --project project
```

- [ ] **Step 1: Write the failing tests**

Create `test/check-setup.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { formatCheckResult } from '../harness/lib/check-setup.mjs';

const CLI = new URL('../harness/check-setup.mjs', import.meta.url).pathname;

test('formatCheckResult reports success in one line', () => {
  assert.deepEqual(formatCheckResult({ ok: true, failed: [] }), { exitCode: 0, lines: ['✓ Your install and test commands pass.'] });
});

test('formatCheckResult turns each failure into an annotation the wizard can read', () => {
  const r = formatCheckResult({ ok: false, failed: [{ name: 'install', command: 'npm ci', exitCode: 1, timedOut: false, tail: 'npm ERR! missing lockfile\nnpm ERR! see log' }] });
  assert.equal(r.exitCode, 1);
  assert.deepEqual(r.lines, ['::error title=install failed::npm ci', 'install failed (exit 1): npm ci', '    npm ERR! missing lockfile', '    npm ERR! see log']);
  const t = formatCheckResult({ ok: false, failed: [{ name: 'test', command: 'npm test', exitCode: null, timedOut: true, tail: '' }] });
  assert.deepEqual(t.lines, ['::error title=test failed::npm test', 'test failed (timed out): npm test']);
  const esc = formatCheckResult({ ok: false, failed: [{ name: 'lint', command: 'echo 100%', exitCode: 2, timedOut: false, tail: '' }] });
  assert.equal(esc.lines[0], '::error title=lint failed::echo 100%25');
});

const ID = ['-c', 'user.name=t', '-c', 'user.email=t@example.com'];
function project(config) {
  const dir = mkdtempSync(join(tmpdir(), 'check-setup-'));
  writeFileSync(join(dir, 'agent.config.json'), JSON.stringify(config));
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
  execFileSync('git', [...ID, 'add', '-A'], { cwd: dir });
  execFileSync('git', [...ID, 'commit', '-qm', 'init'], { cwd: dir });
  execFileSync('git', ['checkout', '-q', '--detach'], { cwd: dir });
  return dir;
}

test('check-setup.mjs exits 0 for passing commands and 1 with an annotation for a failing one, on a detached checkout', () => {
  const pass = spawnSync('node', [CLI, '--project', project({ install: 'true', checks: { test: 'true' } })], { encoding: 'utf8' });
  assert.equal(pass.status, 0);
  assert.match(pass.stdout, /✓ Your install and test commands pass\./);
  const fail = spawnSync('node', [CLI, '--project', project({ install: 'true', checks: { test: 'false' } })], { encoding: 'utf8' });
  assert.equal(fail.status, 1);
  assert.match(fail.stdout, /::error title=test failed::false/);
  const usage = spawnSync('node', [CLI], { encoding: 'utf8' });
  assert.equal(usage.status, 2);
  assert.match(usage.stderr + usage.stdout, /usage: check-setup\.mjs --project <dir>/);
});
```

In `test/bootstrap.test.mjs`, replace the test `renderFiles fills in the owner, skips files that exist, and overwrites only with force` with:

```js
test('renderFiles fills in the owner, skips files that exist, and overwrites only with force', () => {
  const config = { install: 'pnpm install --frozen-lockfile', checks: { test: 'pnpm test' } };
  const files = renderFiles({ owner: 'someone', existing: new Set(['agent.config.json']), config });
  const byPath = Object.fromEntries(files.map((f) => [f.path, f]));
  assert.deepEqual(Object.keys(byPath).sort(), [
    '.github/ISSUE_TEMPLATE/agent-task.md',
    '.github/workflows/agent-check.yml',
    '.github/workflows/agent.yml',
    '.github/workflows/close-merged.yml',
    'agent.config.json',
  ]);
  assert.match(byPath['.github/workflows/agent.yml'].content, /shah21\/agent-morning\/\.github\/workflows\/run-task\.yml@v0\.1\.0/);
  assert.match(byPath['.github/workflows/agent-check.yml'].content, /check-setup\.mjs --project project/);
  assert.doesNotMatch(byPath['.github/workflows/close-merged.yml'].content, /OWNER/);
  assert.equal(byPath['agent.config.json'].skipped, true);
  assert.equal(byPath['.github/workflows/agent.yml'].skipped, false);
  assert.deepEqual(JSON.parse(renderFiles({ owner: 'o', existing: new Set(['agent.config.json']), config, force: true }).find((f) => f.path === 'agent.config.json').content), config);
});
```

Append to `test/templates.test.mjs`:

```js
test('the agent-check caller proves agent.config.json on pull requests, outside the agent queue', () => {
  const y = read('templates/agent-check.yml');
  assert.match(y, /pull_request:\s*\n\s*paths: \[agent\.config\.json\]/);
  assert.doesNotMatch(y, /concurrency:/, 'must not share the agent queue concurrency group');
  assert.doesNotMatch(y, /secrets\./, 'needs no secrets');
  assert.match(y, /contents: read/);
  assert.doesNotMatch(y, /contents: write/);
  assert.match(y, /\n {4}name: agent-check\n/);
  assert.match(y, /repository: shah21\/agent-morning\n\s+ref: v0\.1\.0/);
  assert.match(y, /node \.harness\/harness\/check-setup\.mjs --project project/);
  assert.match(y, /github\.event\.pull_request\.head\.repo\.full_name == github\.repository/);
});
```

- [ ] **Step 2: Run them to verify they fail**

Run: `node --test test/check-setup.test.mjs test/bootstrap.test.mjs test/templates.test.mjs`
Expected: FAIL: missing module, missing file in `renderFiles`, missing template.

- [ ] **Step 3: Create the template, `formatCheckResult`, the CLI, and add the file to `renderFiles` and `bootstrap.mjs`**

In `renderFiles`, the new entry goes after `agent.yml`, with `template('agent-check.yml')`.

- [ ] **Step 4: Run the tests, then the suite**

Run: `node --test test/check-setup.test.mjs test/bootstrap.test.mjs test/templates.test.mjs && npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add templates/agent-check.yml harness/lib/check-setup.mjs harness/check-setup.mjs harness/lib/bootstrap.mjs harness/bootstrap.mjs docs/bootstrap.md test/check-setup.test.mjs test/bootstrap.test.mjs test/templates.test.mjs
git commit -m "feat: agent-check proves agent.config.json on pull requests"
```

---

### Task 7: Page logic shared by the page and the server

**Files:**
- Create: `harness/setup/page/model.mjs` (no imports; runs in the browser and in Node)
- Test: `test/setup-model.test.mjs`

**Interfaces:**
- Produces: `STEPS = ['Project', 'Install & test', 'Claude', 'Review', 'First task']`
- Produces: `ROWS = [['install', 'Install', 'gets the project ready'], ['test', 'Test', 'runs your tests'], ['typecheck', 'Typecheck', ''], ['format', 'Format', ''], ['lint', 'Lint', ''], ['build', 'Build', '']]`
- Produces: `CHECK_ORDER = ['test', 'typecheck', 'format', 'lint', 'build']`
- Produces: `configFromValues(values: Record<string, string>) -> { install?, checks }`: trimmed; `install` only when non-empty; `checks` always present, in `CHECK_ORDER`, empties dropped.
- Produces: `configPreview(values) -> string`: `// Your install and test commands will appear here` when there's no install and no checks, else `JSON.stringify(configFromValues(values), null, 2)`.
- Produces: `canContinue(step, state) -> boolean`. Step 0: `project` present, not `isOrg`, `admin`, and `unpushed === 0` or `pushChoice` set. Step 1: `values.install` and `values.test` non-blank. Step 2: `connected === true`. Step 3: `merged === true`. Step 4: `sampleTask` present and no `issueUrl`.
- Produces: `helperText(files: string[]) -> string`: `Reads {n} setup files, like {files[0]}`; singular `Reads 1 setup file, like {f}`; none: `No setup files found. Type your commands below.`
- Produces: `labelPills(labels) -> { shown: first 3, more: the rest }`
- Produces: `unpushedCopy(n, branch) -> { title, detail }`: `{n} commits on {branch} aren't on GitHub yet` (singular: `1 commit on {branch} isn't on GitHub yet`), detail `Claude works from GitHub, not from this computer. Push them if your project needs them to build or pass its tests.`
- Produces: `prStage(status, waitedSec) -> 'running' | 'passed' | 'failed' | 'stalled' | 'merged'`. `status.merged` wins, then `checks === 'fail'` → failed, then `'pass'` → passed, then anything else after more than 300 s → stalled, else running.
- Produces: `STALLED_COPY = "GitHub hasn't started the check yet. Make sure Actions are turned on in your repo's settings."`
- Produces: `valuesFromProposal(commands: [{ name, command, from }]) -> { values, sources }`

- [ ] **Step 1: Write the failing test**

Create `test/setup-model.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { STEPS, ROWS, configFromValues, configPreview, canContinue, helperText, labelPills, unpushedCopy, prStage, STALLED_COPY, valuesFromProposal } from '../harness/setup/page/model.mjs';

test('the five steps and the command rows match the spec', () => {
  assert.deepEqual(STEPS, ['Project', 'Install & test', 'Claude', 'Review', 'First task']);
  assert.deepEqual(ROWS.map((r) => r[0]), ['install', 'test', 'typecheck', 'format', 'lint', 'build']);
});

test('configFromValues trims, drops empties and orders the checks', () => {
  assert.deepEqual(configFromValues({ lint: 'pnpm lint', install: ' pnpm i ', test: 'pnpm test', build: '  ' }), { install: 'pnpm i', checks: { test: 'pnpm test', lint: 'pnpm lint' } });
  assert.deepEqual(Object.keys(configFromValues({ build: 'b', test: 't', typecheck: 'c' }).checks), ['test', 'typecheck', 'build']);
  assert.deepEqual(configFromValues({ test: 'npm test' }), { checks: { test: 'npm test' } });
});

test('configPreview shows the empty state, then the live file', () => {
  assert.equal(configPreview({}), '// Your install and test commands will appear here');
  assert.equal(configPreview({ install: ' ', test: '' }), '// Your install and test commands will appear here');
  assert.equal(configPreview({ install: 'npm ci', test: 'npm test' }), JSON.stringify({ install: 'npm ci', checks: { test: 'npm test' } }, null, 2));
});

test('canContinue gates each step the way the spec says', () => {
  const project = { admin: true, isOrg: false, unpushed: 0 };
  assert.equal(canContinue(0, { project }), true);
  assert.equal(canContinue(0, {}), false);
  assert.equal(canContinue(0, { project: { ...project, admin: false } }), false);
  assert.equal(canContinue(0, { project: { ...project, isOrg: true } }), false);
  assert.equal(canContinue(0, { project: { ...project, unpushed: 2 } }), false);
  assert.equal(canContinue(0, { project: { ...project, unpushed: 2 }, pushChoice: 'skipped' }), true);
  assert.equal(canContinue(1, { values: { install: 'npm ci', test: ' ' } }), false);
  assert.equal(canContinue(1, { values: { install: 'npm ci', test: 'npm test' } }), true);
  assert.equal(canContinue(2, { connected: false }), false);
  assert.equal(canContinue(2, { connected: true }), true);
  assert.equal(canContinue(3, { merged: false }), false);
  assert.equal(canContinue(3, { merged: true }), true);
  assert.equal(canContinue(4, { sampleTask: { title: 'Add a /health page' } }), true);
  assert.equal(canContinue(4, { sampleTask: { title: 'x' }, issueUrl: 'https://github.com/alice/one/issues/2' }), false);
});

test('copy helpers', () => {
  assert.equal(helperText(['package.json', 'README.md']), 'Reads 2 setup files, like package.json');
  assert.equal(helperText(['Cargo.toml']), 'Reads 1 setup file, like Cargo.toml');
  assert.equal(helperText([]), 'No setup files found. Type your commands below.');
  assert.deepEqual(unpushedCopy(2, 'main'), { title: "2 commits on main aren't on GitHub yet", detail: 'Claude works from GitHub, not from this computer. Push them if your project needs them to build or pass its tests.' });
  assert.equal(unpushedCopy(1, 'main').title, "1 commit on main isn't on GitHub yet");
  const labels = ['agent', 'agent:opus', 'agent:running', 'agent:ready', 'agent:blocked'];
  assert.deepEqual(labelPills(labels), { shown: ['agent', 'agent:opus', 'agent:running'], more: ['agent:ready', 'agent:blocked'] });
});

test('prStage reads the PR status and notices a check that never starts', () => {
  assert.equal(prStage({ checks: 'pending', merged: false }, 10), 'running');
  assert.equal(prStage({ checks: 'pending', merged: false }, 301), 'stalled');
  assert.equal(prStage({ checks: 'none', merged: false }, 301), 'stalled');
  assert.equal(prStage({ checks: 'pass', merged: false }, 400), 'passed');
  assert.equal(prStage({ checks: 'fail', merged: false }, 5), 'failed');
  assert.equal(prStage({ checks: 'fail', merged: true }, 5), 'merged');
  assert.match(STALLED_COPY, /Actions are turned on/);
});

test('valuesFromProposal fills the form and remembers where each command came from', () => {
  const r = valuesFromProposal([{ name: 'install', command: 'uv sync --frozen', from: 'uv.lock' }, { name: 'test', command: 'uv run pytest', from: '' }]);
  assert.deepEqual(r.values, { install: 'uv sync --frozen', test: 'uv run pytest' });
  assert.deepEqual(r.sources, { install: 'uv.lock' });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `node --test test/setup-model.test.mjs`
Expected: FAIL, cannot find module.

- [ ] **Step 3: Implement `harness/setup/page/model.mjs`**

- [ ] **Step 4: Run the test, then the suite**

Run: `node --test test/setup-model.test.mjs && npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add harness/setup/page/model.mjs test/setup-model.test.mjs
git commit -m "feat(setup): page logic for gating, preview and copy"
```

---

### Task 8: What the setup pull request contains

**Files:**
- Create: `harness/setup/pr-content.mjs`
- Test: `test/setup-pr-content.test.mjs`

**Interfaces:**
- Consumes: `renderFiles` (Task 6), `configFromValues` (Task 7).
- Produces: `SETUP_BRANCH = 'agent-morning/setup'`, `FIRST_TASK_PATH = '.agent-morning/plans/first-task.md'`, `PR_TITLE = 'Set up agent-morning'`, `ISSUE_BODY = 'plan: .agent-morning/plans/first-task.md\ntask: 1\n'`.
- Produces: `setupFiles({ owner, values, plan, existing: Set<string> }) -> [{ path, content, status: 'add' | 'update' | 'keep' }]`, in this order: `agent.config.json`, `.github/workflows/agent.yml`, `.github/workflows/agent-check.yml`, `.github/workflows/close-merged.yml`, `.github/ISSUE_TEMPLATE/agent-task.md`, `.agent-morning/plans/first-task.md`.
  - `agent.config.json`: `JSON.stringify(configFromValues(values), null, 2) + '\n'`. The plan: `plan` with exactly one trailing newline. Both are `update` when in `existing`, else `add`.
  - Other files: `renderFiles` content, `keep` when in `existing`, else `add`.
- Produces: `prBody({ files, values, warnings }) -> string`, Markdown:
  - First line: `This pull request sets up agent-morning. Merge it to finish setup.`
  - `## Commands`: a table `| Step | Command |` / `|---|---|`, then one row per command in `ROWS` order, as `` | install | `npm ci` | ``, with `|` inside a command escaped as `\|`.
  - `## Files`: one line per file: `` - `path` (new) ``, `(updated)` or `(kept as it is)`.
  - `## Heads up`, only when there are warnings: `- **{title}.** {detail}` (a title already ending in `.` gets no second one).
  - Last line: `The agent-check run on this pull request runs these commands on GitHub's Linux runners, the same ones tasks use.`

- [ ] **Step 1: Write the failing test**

Create `test/setup-pr-content.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setupFiles, prBody, SETUP_BRANCH, FIRST_TASK_PATH, PR_TITLE, ISSUE_BODY } from '../harness/setup/pr-content.mjs';
import { parseTaskRef } from '../harness/lib/issue.mjs';

const values = { install: 'pnpm install --frozen-lockfile', test: 'pnpm test', lint: 'pnpm lint' };
const plan = '# First task\n\n## Task 1: Add a /health page\n\n**Files:**\n- Create: `app/health/page.tsx`\n\n\n';

test('constants match the spec', () => {
  assert.equal(SETUP_BRANCH, 'agent-morning/setup');
  assert.equal(FIRST_TASK_PATH, '.agent-morning/plans/first-task.md');
  assert.equal(PR_TITLE, 'Set up agent-morning');
  assert.equal(ISSUE_BODY, 'plan: .agent-morning/plans/first-task.md\ntask: 1\n');
});

test('setupFiles lists every file in order, keeps existing workflows and writes the config and plan', () => {
  const files = setupFiles({ owner: 'alice', values, plan, existing: new Set(['.github/workflows/agent.yml', 'agent.config.json']) });
  assert.deepEqual(files.map((f) => [f.path, f.status]), [
    ['agent.config.json', 'update'],
    ['.github/workflows/agent.yml', 'keep'],
    ['.github/workflows/agent-check.yml', 'add'],
    ['.github/workflows/close-merged.yml', 'add'],
    ['.github/ISSUE_TEMPLATE/agent-task.md', 'add'],
    ['.agent-morning/plans/first-task.md', 'add'],
  ]);
  const byPath = Object.fromEntries(files.map((f) => [f.path, f.content]));
  assert.deepEqual(JSON.parse(byPath['agent.config.json']), { install: 'pnpm install --frozen-lockfile', checks: { test: 'pnpm test', lint: 'pnpm lint' } });
  assert.ok(byPath['agent.config.json'].endsWith('}\n'));
  assert.ok(byPath['.agent-morning/plans/first-task.md'].endsWith('page.tsx`\n'));
  assert.match(byPath['.github/workflows/agent-check.yml'], /check-setup\.mjs/);
});

test('prBody lists commands, files and Heads up', () => {
  const files = setupFiles({ owner: 'alice', values: { ...values, build: 'a | b' }, plan, existing: new Set(['.github/workflows/agent.yml']) });
  const body = prBody({ files, values: { ...values, build: 'a | b' }, warnings: [{ title: 'Tests need DATABASE_URL', detail: 'The README says so.' }, { title: 'No lockfile.', detail: 'Add one.' }] });
  assert.equal(body.split('\n')[0], 'This pull request sets up agent-morning. Merge it to finish setup.');
  assert.ok(body.includes('| Step | Command |\n|---|---|\n| install | `pnpm install --frozen-lockfile` |\n| test | `pnpm test` |\n| lint | `pnpm lint` |\n| build | `a \\| b` |'));
  assert.ok(body.includes('- `agent.config.json` (new)'));
  assert.ok(body.includes('- `.github/workflows/agent.yml` (kept as it is)'));
  assert.ok(body.includes('## Heads up\n\n- **Tests need DATABASE_URL.** The README says so.\n- **No lockfile.** Add one.'));
  assert.ok(body.trimEnd().endsWith("The agent-check run on this pull request runs these commands on GitHub's Linux runners, the same ones tasks use."));
  assert.ok(!prBody({ files, values, warnings: [] }).includes('## Heads up'));
});

test('the first-task issue body is one the harness accepts', () => {
  const parsed = parseTaskRef(ISSUE_BODY);
  assert.equal(parsed.plan, '.agent-morning/plans/first-task.md');
  assert.equal(parsed.task, 1);
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `node --test test/setup-pr-content.test.mjs`
Expected: FAIL, cannot find module `harness/setup/pr-content.mjs`.

- [ ] **Step 3: Implement `harness/setup/pr-content.mjs`**

- [ ] **Step 4: Run the test, then the suite**

Run: `node --test test/setup-pr-content.test.mjs && npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add harness/setup/pr-content.mjs test/setup-pr-content.test.mjs
git commit -m "feat(setup): setup pull request files and body"
```

---

### Task 9: GitHub operations

**Files:**
- Create: `harness/setup/github-ops.mjs`
- Test: `test/setup-github.test.mjs`

**Interfaces:**
- Consumes: `ensureLabels`, `setActionsPermissions` (`harness/lib/bootstrap.mjs`); `SETUP_BRANCH`, `PR_TITLE`, `ISSUE_BODY` (Task 8).
- Produces: `applySettings({ repo, gh }) -> Promise<{ labels: { created, existing }, actionsChanged: boolean }>`
- Produces: `pushSetupBranch({ dir, defaultBranch, files }) -> Promise<{ branch }>`. It runs the real `git` (`execFile`) with these steps:
  1. `git -C dir fetch -q origin <defaultBranch>`
  2. `git -C dir worktree add -q --detach <tmp> origin/<defaultBranch>` (tmp from `mkdtemp`)
  3. write every file whose status isn't `keep`
  4. `git -C tmp add -A`, then `git -C tmp commit -q -m "Set up agent-morning"`
  5. `git -C tmp push -q --force origin HEAD:refs/heads/agent-morning/setup`
  6. always, at the end: `git -C dir worktree remove --force <tmp>`, then remove tmp.
  The user's working tree, index and current branch are never touched.
- Produces: `openSetupPr({ gh, repo, defaultBranch, body }) -> Promise<{ number, url }>`. `gh(['pr', 'list', '--repo', repo, '--head', SETUP_BRANCH, '--state', 'open', '--json', 'number,url'])`. With an open PR: `gh(['pr', 'edit', n, '--repo', repo, '--body-file', '-'], { input: body })` and reuse it. Otherwise: `gh(['pr', 'create', '--repo', repo, '--base', defaultBranch, '--head', SETUP_BRANCH, '--title', PR_TITLE, '--body-file', '-'], { input: body })`, whose stdout ends with the PR URL.
- Produces: `prStatus({ gh, repo, number }) -> Promise<{ checks: 'pending' | 'pass' | 'fail', failed: { name, command } | null, merged: boolean, mergedBy: string | null }>`
  - `gh(['pr', 'view', String(number), '--repo', repo, '--json', 'state,mergedBy,headRefOid'])`
  - `gh(['api', 'repos/{repo}/commits/{sha}/check-runs?check_name=agent-check'])`: take the run with the highest `id`. None, or not `completed` → pending. Conclusion `success` → pass. Otherwise fail, and `gh(['api', 'repos/{repo}/check-runs/{id}/annotations'])` gives the first annotation whose title matches `/^(\w+) failed$/` → `{ name, command: message }`, else `{ name: null, command: null }`.
- Produces: `startFirstTask({ gh, repo, title }) -> Promise<{ url }>`: `gh(['issue', 'create', '--repo', repo, '--title', title, '--label', 'agent', '--body-file', '-'], { input: ISSUE_BODY })`, last line of stdout.

- [ ] **Step 1: Write the failing test**

Create `test/setup-github.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { applySettings, pushSetupBranch, openSetupPr, prStatus, startFirstTask } from '../harness/setup/github-ops.mjs';
import { LABELS } from '../harness/lib/bootstrap.mjs';

for (const [k, v] of Object.entries({ GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' })) process.env[k] = v;

function fakeGh(replies = {}) {
  const calls = [];
  const run = async (args, opts = {}) => {
    calls.push({ args, ...opts });
    const key = args.join(' ');
    for (const [pattern, reply] of Object.entries(replies)) {
      if (key.includes(pattern)) {
        if (reply instanceof Error) throw reply;
        return reply;
      }
    }
    return '';
  };
  return { run, calls };
}

function origin() {
  const base = mkdtempSync(join(tmpdir(), 'setup-gh-'));
  const bare = join(base, 'origin.git');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
  const work = join(base, 'work');
  execFileSync('git', ['clone', '-q', bare, work], { stdio: 'pipe' });
  const git = (...a) => execFileSync('git', a, { cwd: work, encoding: 'utf8' });
  writeFileSync(join(work, 'README.md'), '# one\n');
  git('add', '-A');
  git('commit', '-qm', 'init');
  git('push', '-q', 'origin', 'main');
  writeFileSync(join(work, 'local.txt'), 'in progress\n');
  return { bare, work, git, show: (ref) => execFileSync('git', ['--git-dir', bare, 'show', ref], { encoding: 'utf8' }) };
}

const files = (config) => [
  { path: 'agent.config.json', content: `${config}\n`, status: 'add' },
  { path: '.github/workflows/agent.yml', content: 'SHOULD NOT BE WRITTEN', status: 'keep' },
  { path: '.agent-morning/plans/first-task.md', content: '## Task 1: x\n', status: 'add' },
];

test('pushSetupBranch pushes the files from the default branch without touching the working tree', async () => {
  const o = origin();
  await pushSetupBranch({ dir: o.work, defaultBranch: 'main', files: files('{"install":"true"}') });
  assert.equal(o.show('agent-morning/setup:agent.config.json'), '{"install":"true"}\n');
  assert.equal(o.show('agent-morning/setup:.agent-morning/plans/first-task.md'), '## Task 1: x\n');
  assert.throws(() => o.show('agent-morning/setup:.github/workflows/agent.yml'));
  assert.equal(o.git('status', '--porcelain').trim(), '?? local.txt');
  assert.equal(o.git('rev-parse', '--abbrev-ref', 'HEAD').trim(), 'main');
  assert.equal(o.git('worktree', 'list').trim().split('\n').length, 1);
});

test('pushSetupBranch run twice replaces the branch with one fresh commit', async () => {
  const o = origin();
  await pushSetupBranch({ dir: o.work, defaultBranch: 'main', files: files('{"install":"a"}') });
  await pushSetupBranch({ dir: o.work, defaultBranch: 'main', files: files('{"install":"b"}') });
  assert.equal(o.show('agent-morning/setup:agent.config.json'), '{"install":"b"}\n');
  const count = execFileSync('git', ['--git-dir', o.bare, 'rev-list', '--count', 'main..agent-morning/setup'], { encoding: 'utf8' }).trim();
  assert.equal(count, '1');
});

test('applySettings creates the labels and lets Actions open pull requests', async () => {
  const gh = fakeGh({ 'actions/permissions/workflow': JSON.stringify({ default_workflow_permissions: 'read', can_approve_pull_request_reviews: false }) });
  const r = await applySettings({ repo: 'alice/one', gh: gh.run });
  assert.equal(r.labels.created.length, LABELS.length);
  assert.equal(r.actionsChanged, true);
});

test('openSetupPr creates the PR once and reuses an open one on a second run', async () => {
  const fresh = fakeGh({ 'pr list': '[]', 'pr create': 'https://github.com/alice/one/pull/8\n' });
  assert.deepEqual(await openSetupPr({ gh: fresh.run, repo: 'alice/one', defaultBranch: 'main', body: 'BODY' }), { number: 8, url: 'https://github.com/alice/one/pull/8' });
  const create = fresh.calls.find((c) => c.args[1] === 'create');
  assert.deepEqual(create.args, ['pr', 'create', '--repo', 'alice/one', '--base', 'main', '--head', 'agent-morning/setup', '--title', 'Set up agent-morning', '--body-file', '-']);
  assert.equal(create.input, 'BODY');

  const again = fakeGh({ 'pr list': JSON.stringify([{ number: 7, url: 'https://github.com/alice/one/pull/7' }]) });
  assert.deepEqual(await openSetupPr({ gh: again.run, repo: 'alice/one', defaultBranch: 'main', body: 'NEW' }), { number: 7, url: 'https://github.com/alice/one/pull/7' });
  assert.ok(!again.calls.some((c) => c.args[1] === 'create'));
  const edit = again.calls.find((c) => c.args[1] === 'edit');
  assert.equal(edit.input, 'NEW');
});

const view = (state = 'OPEN', mergedBy = null) => JSON.stringify({ state, mergedBy, headRefOid: 'abc' });
const runs = (...list) => JSON.stringify({ check_runs: list });

test('prStatus reports a running, passing and failing check, with the failed command', async () => {
  const status = (replies) => prStatus({ gh: fakeGh({ 'pr view': view(), ...replies }).run, repo: 'alice/one', number: 8 });
  assert.equal((await status({ 'check-runs?check_name=agent-check': runs() })).checks, 'pending');
  assert.equal((await status({ 'check-runs?check_name=agent-check': runs({ id: 5, status: 'in_progress', conclusion: null }) })).checks, 'pending');
  assert.equal((await status({ 'check-runs?check_name=agent-check': runs({ id: 5, status: 'completed', conclusion: 'success' }) })).checks, 'pass');
  const failed = await status({
    'check-runs?check_name=agent-check': runs({ id: 4, status: 'completed', conclusion: 'success' }, { id: 5, status: 'completed', conclusion: 'failure' }),
    'check-runs/5/annotations': JSON.stringify([{ title: 'Node.js 20 is deprecated', message: 'x' }, { title: 'install failed', message: 'npm ci' }]),
  });
  assert.deepEqual(failed, { checks: 'fail', failed: { name: 'install', command: 'npm ci' }, merged: false, mergedBy: null });
  const bare = await status({ 'check-runs?check_name=agent-check': runs({ id: 5, status: 'completed', conclusion: 'cancelled' }), 'check-runs/5/annotations': '[]' });
  assert.deepEqual(bare.failed, { name: null, command: null });
});

test('prStatus notices the merge and who merged it', async () => {
  const gh = fakeGh({ 'pr view': view('MERGED', { login: 'alice' }), 'check-runs?check_name=agent-check': runs({ id: 5, status: 'completed', conclusion: 'success' }) });
  const r = await prStatus({ gh: gh.run, repo: 'alice/one', number: 8 });
  assert.equal(r.merged, true);
  assert.equal(r.mergedBy, 'alice');
});

test('startFirstTask opens the labelled issue that points at the first-task plan', async () => {
  const gh = fakeGh({ 'issue create': 'Creating issue\nhttps://github.com/alice/one/issues/9\n' });
  assert.deepEqual(await startFirstTask({ gh: gh.run, repo: 'alice/one', title: 'Add a /health page' }), { url: 'https://github.com/alice/one/issues/9' });
  assert.deepEqual(gh.calls[0].args, ['issue', 'create', '--repo', 'alice/one', '--title', 'Add a /health page', '--label', 'agent', '--body-file', '-']);
  assert.equal(gh.calls[0].input, 'plan: .agent-morning/plans/first-task.md\ntask: 1\n');
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `node --test test/setup-github.test.mjs`
Expected: FAIL, cannot find module.

- [ ] **Step 3: Implement `harness/setup/github-ops.mjs`**

- [ ] **Step 4: Run the test, then the suite**

Run: `node --test test/setup-github.test.mjs && npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add harness/setup/github-ops.mjs test/setup-github.test.mjs
git commit -m "feat(setup): push the setup branch, open the PR, watch its check and merge"
```

---

### Task 10: The local server

**Files:**
- Create: `harness/setup/server.mjs`
- Test: `test/setup-server.test.mjs`

**Interfaces:**
- Produces: `createSetupServer({ handlers, pageDir, key }) -> http.Server`
  - `GET /setup?k=<key>` → `pageDir/index.html`, `text/html; charset=utf-8`. Wrong or missing key → 403, body `Open the link printed in the terminal.`
  - `GET /setup/<name>` for `name` in `index.html`, `app.js`, `model.mjs`, `style.css` only → that file with its type (`.mjs`/`.js` → `text/javascript`). Anything else → 404.
  - `POST /api/<name>` → `await handlers[name](body)`, answered as JSON 200. The key must be in the `x-setup-key` header, otherwise 403. The body is JSON, at most 262,144 bytes. Above that, the server keeps reading to the end of the body without storing it, then answers 413, so the client sees the status instead of a reset connection. An unknown name → 404. A thrown error → 500 `{ "error": message }`.
  - Every request: `Host` must be `localhost:<port>` or `127.0.0.1:<port>`, and an `Origin` header, if present, must be `http://localhost:<port>` or `http://127.0.0.1:<port>`. Otherwise 403, and no handler runs.
  - Every response: `cache-control: no-store`. HTML responses also get `content-security-policy: default-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:`.
- Produces: `listen(server, { ports = [4321, …, 4330] } = {}) -> Promise<number>`: binds `127.0.0.1` on the first free port (0 means any) and resolves with the real port. When every port is taken, it rejects with `No free port between 4321 and 4330.` (the first and last of `ports`).

- [ ] **Step 1: Write the failing test**

Create `test/setup-server.test.mjs`:

```js
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSetupServer, listen } from '../harness/setup/server.mjs';

const servers = [];
after(() => servers.forEach((s) => { s.closeAllConnections(); s.close(); }));

async function start(handlers = {}) {
  const pageDir = mkdtempSync(join(tmpdir(), 'setup-page-'));
  writeFileSync(join(pageDir, 'index.html'), '<h1>page</h1>');
  writeFileSync(join(pageDir, 'app.js'), '// app');
  writeFileSync(join(pageDir, 'secret.txt'), 'nope');
  const server = createSetupServer({ handlers, pageDir, key: 'k123' });
  servers.push(server);
  const port = await listen(server, { ports: [0] });
  return { server, port, base: `http://127.0.0.1:${port}` };
}

function raw(port, { method = 'GET', path, headers = {}, body }) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

test('the page needs the key from the terminal link', async () => {
  const { base, server } = await start();
  assert.equal(server.address().address, '127.0.0.1');
  const denied = await fetch(`${base}/setup`);
  assert.equal(denied.status, 403);
  assert.equal(await denied.text(), 'Open the link printed in the terminal.');
  const ok = await fetch(`${base}/setup?k=k123`);
  assert.equal(ok.status, 200);
  assert.equal(await ok.text(), '<h1>page</h1>');
  assert.match(ok.headers.get('content-type'), /text\/html/);
  assert.match(ok.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal(ok.headers.get('cache-control'), 'no-store');
});

test('only the page files are served', async () => {
  const { base, port } = await start();
  const app = await fetch(`${base}/setup/app.js`);
  assert.equal(app.status, 200);
  assert.match(app.headers.get('content-type'), /text\/javascript/);
  assert.equal((await fetch(`${base}/setup/secret.txt`)).status, 404);
  assert.equal((await raw(port, { path: '/setup/../server.mjs' })).status, 404);
  assert.equal((await raw(port, { path: '/setup/%2e%2e/server.mjs' })).status, 404);
});

test('API calls need the key header and reach the named handler with the body', async () => {
  const seen = [];
  const { base } = await start({ propose: async (body) => { seen.push(body); return { ok: 1 }; } });
  const denied = await fetch(`${base}/api/propose`, { method: 'POST', body: '{}' });
  assert.equal(denied.status, 403);
  assert.equal(seen.length, 0);
  const ok = await fetch(`${base}/api/propose`, { method: 'POST', headers: { 'x-setup-key': 'k123', 'content-type': 'application/json' }, body: JSON.stringify({ a: 1 }) });
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { ok: 1 });
  assert.deepEqual(seen, [{ a: 1 }]);
});

test('requests from another site or a rebound host name are refused before any handler runs', async () => {
  const seen = [];
  const { port } = await start({ propose: async () => { seen.push(1); return {}; } });
  const evilHost = await raw(port, { method: 'POST', path: '/api/propose', headers: { host: `evil.example:${port}`, 'x-setup-key': 'k123' }, body: '{}' });
  assert.equal(evilHost.status, 403);
  const evilOrigin = await raw(port, { method: 'POST', path: '/api/propose', headers: { origin: 'https://evil.example', 'x-setup-key': 'k123' }, body: '{}' });
  assert.equal(evilOrigin.status, 403);
  const localhost = await raw(port, { method: 'POST', path: '/api/propose', headers: { host: `localhost:${port}`, origin: `http://localhost:${port}`, 'x-setup-key': 'k123' }, body: '{}' });
  assert.equal(localhost.status, 200);
  assert.equal(seen.length, 1);
});

test('unknown handlers, failing handlers and oversized bodies get plain errors', async () => {
  const { base } = await start({ boom: async () => { throw new Error('Push rejected.'); } });
  const h = { 'x-setup-key': 'k123' };
  assert.equal((await fetch(`${base}/api/nope`, { method: 'POST', headers: h, body: '{}' })).status, 404);
  const boom = await fetch(`${base}/api/boom`, { method: 'POST', headers: h, body: '{}' });
  assert.equal(boom.status, 500);
  assert.deepEqual(await boom.json(), { error: 'Push rejected.' });
  const big = await fetch(`${base}/api/boom`, { method: 'POST', headers: h, body: 'x'.repeat(300 * 1024) });
  assert.equal(big.status, 413);
});

test('listen moves on from a taken port and says so when none is free', async () => {
  const blocker = createServer();
  servers.push(blocker);
  await new Promise((r) => blocker.listen(0, '127.0.0.1', r));
  const taken = blocker.address().port;
  const s = createSetupServer({ handlers: {}, pageDir: tmpdir(), key: 'k' });
  servers.push(s);
  const port = await listen(s, { ports: [taken, 0] });
  assert.notEqual(port, taken);
  const s2 = createSetupServer({ handlers: {}, pageDir: tmpdir(), key: 'k' });
  servers.push(s2);
  await assert.rejects(listen(s2, { ports: [taken, taken] }), { message: `No free port between ${taken} and ${taken}.` });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `node --test test/setup-server.test.mjs`
Expected: FAIL, cannot find module.

- [ ] **Step 3: Implement `harness/setup/server.mjs`**

Match file names against the allow-list on the raw path segment before decoding. Never join a request path onto `pageDir`.

- [ ] **Step 4: Run the test, then the suite**

Run: `node --test test/setup-server.test.mjs && npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add harness/setup/server.mjs test/setup-server.test.mjs
git commit -m "feat(setup): local server with key, host and origin checks"
```

---

### Task 11: The page

**Files:**
- Create: `harness/setup/page/index.html`
- Create: `harness/setup/page/style.css`
- Create: `harness/setup/page/app.js`
- Test: `test/setup-page.test.mjs`

**Interfaces:**
- Consumes: `harness/setup/page/model.mjs` (Task 7). The API names from Task 12: `project`, `pushCommits`, `setupFiles`, `propose`, `secret`, `connectClaude`, `openPr`, `prStatus`, `startTask`. All are POST with header `x-setup-key` (the `k` query parameter of the page URL).

Build it from the mock, `docs/specs/onboarding-wizard-mock.html`: the same layout, tokens, type, tooltips and copy, minus everything marked "Mock" (the intro terminal, the stack switcher, the scenario chips). Light and dark through `light-dark()` and `prefers-color-scheme`, phone width through the mock's breakpoints. No inline scripts or styles (the CSP forbids them) and no external scripts. Fonts may load from Google Fonts with system fallbacks.

Behaviour per step, in the spec's copy (`docs/specs/onboarding-wizard.md`, "The flow"):
- **Project:** call `project`. Show the card, or the blocker's title and detail with no Continue. With `unpushed > 0`, show the amber box (`unpushedCopy`) with "Push them" (`pushCommits`) and "Continue without them". Either choice sets `pushChoice`.
- **Install & test:** call `setupFiles` for the names, then `helperText` plus the ⓘ tooltip. "✦ Fill in with Claude" calls `propose`. Show each finding as its row appears, then the form (`ROWS`, "from {file}" from `sources`). Every edit updates the preview (`configPreview`). Below the preview, the files list (from the `openPr` file list shape: `agent.config.json`, the three workflows, the issue template, the plan) and the caption. An error shows its message with a "Try again" button.
- **Claude:** call `secret` on entry. "Connect Claude" calls `connectClaude` and shows `Finish signing in in your browser. If the terminal asks for something, answer it there.` while waiting.
- **Review:** the settings card (`labelPills`, Actions line, Secrets line) and Heads up. "Open pull request" calls `openPr` with `{ values }`, then polls `prStatus` every 5 s and renders `prStage`. `failed` shows `{name} failed on GitHub: {command}` (or `A command failed on GitHub.` without a name), a "View on GitHub ↗" link and "Change the commands" (back to step 2). `stalled` shows `STALLED_COPY`. `merged` shows `✓ PR #{n} merged by {login}` / `agent-morning can now take tasks on {repo}.`
- **First task:** the sample task's `summary`. "Start task" calls `startTask`, then the finish screen, exactly as in the spec.
- Continue is enabled by `canContinue`. Show server data with `textContent`, never `innerHTML`.

- [ ] **Step 1: Write the failing test**

Create `test/setup-page.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (f) => readFileSync(new URL(`../harness/setup/page/${f}`, import.meta.url), 'utf8');

test('the page loads only its own module script and stylesheet', () => {
  const html = read('index.html');
  assert.match(html, /<title>agent-morning setup<\/title>/);
  assert.match(html, /<script type="module" src="app\.js"><\/script>/);
  assert.match(html, /<link rel="stylesheet" href="style\.css">/);
  assert.equal((html.match(/<script/g) ?? []).length, 1, 'no inline scripts');
  assert.doesNotMatch(html, /style="/, 'no inline styles');
  assert.doesNotMatch(html, /Mock/);
});

test('the page carries the spec copy', () => {
  const html = read('index.html') + read('app.js');
  for (const copy of [
    'Connect your Claude account',
    'Tasks use your own Claude plan. Your sign-in is saved privately in your GitHub repo, so no one else sees it, not even this setup.',
    'If you hit your Claude usage limit, the task waits and starts over automatically later.',
    'Add it to your repo',
    'Setup adds the files on the right through a pull request. Merge it on GitHub to finish.',
    "You're set. Give it something to do.",
    'You write a task as a GitHub issue. Claude answers with a pull request.',
    'These files will be added to your repo.',
    "GitHub will notify you as it moves along. You don't need to keep this page open.",
    'Only repo admins can save secrets and let the agent open pull requests.',
  ]) assert.ok(html.includes(copy), copy);
});

test('the script uses the shared model and sends the key with every call', () => {
  const js = read('app.js');
  assert.match(js, /from '\.\/model\.mjs'/);
  assert.match(js, /x-setup-key/);
  assert.match(js, /\/api\//);
  assert.doesNotMatch(js, /innerHTML\s*=\s*[^'"`]/, 'server data goes through textContent');
});

test('the styles support dark mode and phone width', () => {
  const css = read('style.css');
  assert.match(css, /light-dark\(|prefers-color-scheme/);
  assert.match(css, /@media\s*\(max-width:\s*640px\)/);
  assert.match(css, /Inter/);
  assert.match(css, /JetBrains Mono/);
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `node --test test/setup-page.test.mjs`
Expected: FAIL, files missing.

- [ ] **Step 3: Build the page**

- [ ] **Step 4: Run the test, then the suite**

Run: `node --test test/setup-page.test.mjs && npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add harness/setup/page/index.html harness/setup/page/style.css harness/setup/page/app.js test/setup-page.test.mjs
git commit -m "feat(setup): the wizard page"
```

---

### Task 12: API handlers

**Files:**
- Create: `harness/setup/handlers.mjs`
- Test: `test/setup-handlers.test.mjs`

**Interfaces:**
- Consumes: Tasks 2–9 and `LABELS`, `loadConfig`.
- Produces: `createHandlers({ dir, repo: { owner, repo }, gh, git, runClaude, spawn, platform, claudeBin }) -> handlers`. `gh(args, opts?) -> Promise<string>` and `git(args) -> Promise<string>` (run in `dir`) throw on failure. The project is fetched once, on first need, and cached. State kept between calls: the last proposal.

| Handler | Does | Returns |
|---|---|---|
| `project()` | `getProject`, `projectBlocker` | `{ project, blocker, labels: LABELS }` |
| `pushCommits()` | `git(['push', 'origin', defaultBranch])` | `{ pushed: true }` |
| `setupFiles()` | `git(['ls-files'])` → `selectSetupFiles`. Reads no file | `{ files }` |
| `propose()` | ignores its body; selects again from `ls-files`, `readSetupFiles`, `proposeCommands` | `{ proposal, ...valuesFromProposal(proposal.commands) }` |
| `secret()` | `secretExists` | `{ connected }` |
| `connectClaude()` | `connectClaude` | `{ connected }` |
| `openPr({ values })` | needs install and test (`Fill in install and test first.`) and a proposal (`Fill in with Claude first.`); `loadConfig` the config; `applySettings`; `existing` from `git(['ls-tree', '-r', '--name-only', 'origin/' + defaultBranch])`; `setupFiles`; warnings = `codeWarnings` (local `.gitignore`, `package.json`, `vercel.json`, and `defaultBranchStatus`) + the proposal's warnings; `pushSetupBranch`; `openSetupPr` | `{ number, url, files: [{ path, status }], warnings }` |
| `prStatus({ number })` | `prStatus` | its result |
| `startTask()` | needs a proposal; `startFirstTask` with `sampleTask.title` | `{ url }` |

- [ ] **Step 1: Write the failing test**

Create `test/setup-handlers.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHandlers } from '../harness/setup/handlers.mjs';

for (const [k, v] of Object.entries({ GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' })) process.env[k] = v;

function project() {
  const base = mkdtempSync(join(tmpdir(), 'setup-handlers-'));
  const bare = join(base, 'origin.git');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
  const dir = join(base, 'work');
  execFileSync('git', ['clone', '-q', bare, dir], { stdio: 'pipe' });
  const files = {
    'package.json': '{"scripts":{"test":"vitest run"}}',
    'pnpm-lock.yaml': 'lockfileVersion: 9',
    '.env.example': 'STRIPE_KEY=PLACEHOLDER-ENV',
    'src/app.js': 'const SOURCE_CODE = 1;',
  };
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(join(dir, name, '..'), { recursive: true });
    writeFileSync(join(dir, name), content);
  }
  const git = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8' });
  git('add', '-A');
  git('commit', '-qm', 'init');
  git('push', '-q', 'origin', 'main');
  return { dir, bare };
}

const plan = '# First task\n\n## Task 1: Add a /health page\n\n**Files:**\n- Create: `app/health/page.tsx`\n';
const answer = {
  findings: [{ file: 'package.json', text: 'a vitest test script' }],
  commands: [{ name: 'install', command: 'pnpm install --frozen-lockfile', from: 'pnpm-lock.yaml' }, { name: 'test', command: 'pnpm test', from: 'package.json' }],
  warnings: [{ title: 'Tests need STRIPE_KEY', detail: 'A fake value is enough.' }],
  sampleTask: { title: 'Add a /health page', summary: 'Add a /health page. Takes about 10 minutes.', plan },
};

function deps(dir) {
  const ghCalls = [];
  const claudeCalls = [];
  const replies = {
    'actions/permissions/workflow': JSON.stringify({ default_workflow_permissions: 'read', can_approve_pull_request_reviews: true }),
    'check-runs': '[]',
    'api repos/alice/one': JSON.stringify({ full_name: 'alice/one', private: true, default_branch: 'main', owner: { login: 'alice', type: 'User' }, permissions: { admin: true } }),
    'api user': 'alice\n',
    'pr list': '[]',
    'pr create': 'https://github.com/alice/one/pull/3\n',
    'issue create': 'https://github.com/alice/one/issues/4\n',
  };
  const gh = async (args, opts = {}) => {
    ghCalls.push({ args, ...opts });
    const key = args.join(' ');
    for (const [p, r] of Object.entries(replies)) if (key.includes(p)) return r;
    return '';
  };
  const git = async (args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
  const runClaude = async (args, input) => {
    claudeCalls.push({ args, input });
    return { code: 0, stdout: JSON.stringify({ type: 'result', is_error: false, structured_output: answer }) };
  };
  return { ghCalls, claudeCalls, d: { dir, repo: { owner: 'alice', repo: 'one' }, gh, git, runClaude, spawn: () => { throw new Error('no spawn in tests'); }, platform: 'linux', claudeBin: 'claude' } };
}

test('setupFiles lists names without asking Claude anything', async () => {
  const { dir } = project();
  const { d, claudeCalls } = deps(dir);
  const h = createHandlers(d);
  const r = await h.setupFiles();
  assert.deepEqual(r.files, ['package.json', 'pnpm-lock.yaml']);
  assert.equal(claudeCalls.length, 0);
});

test('propose shows Claude only the approved files, whatever the request asks for', async () => {
  const { dir } = project();
  const { d, claudeCalls } = deps(dir);
  const h = createHandlers(d);
  const r = await h.propose({ paths: ['src/app.js', '.env.example'] });
  assert.equal(claudeCalls.length, 1);
  const input = claudeCalls[0].input;
  assert.ok(input.includes('{"scripts":{"test":"vitest run"}}'));
  assert.ok(!input.includes('PLACEHOLDER-ENV'));
  assert.ok(!input.includes('SOURCE_CODE'));
  assert.ok(!input.includes('lockfileVersion'));
  assert.deepEqual(r.values, { install: 'pnpm install --frozen-lockfile', test: 'pnpm test' });
  assert.equal(r.proposal.sampleTask.title, 'Add a /health page');
});

test('openPr refuses without install and test, or before Claude filled anything in', async () => {
  const { dir } = project();
  const h = createHandlers(deps(dir).d);
  await assert.rejects(h.openPr({ values: { install: 'pnpm i', test: '' } }), { message: 'Fill in install and test first.' });
  await assert.rejects(h.openPr({ values: { install: 'pnpm i', test: 'pnpm test' } }), { message: 'Fill in with Claude first.' });
  await assert.rejects(h.startTask(), { message: 'Fill in with Claude first.' });
});

test('openPr applies settings, pushes the branch and opens the PR with the warnings', async () => {
  const { dir, bare } = project();
  const { d, ghCalls } = deps(dir);
  const h = createHandlers(d);
  await h.propose();
  const r = await h.openPr({ values: { install: 'pnpm install --frozen-lockfile', test: 'pnpm test', lint: 'pnpm lint' } });
  assert.equal(r.number, 3);
  assert.equal(r.url, 'https://github.com/alice/one/pull/3');
  assert.deepEqual(r.files.map((f) => f.path), ['agent.config.json', '.github/workflows/agent.yml', '.github/workflows/agent-check.yml', '.github/workflows/close-merged.yml', '.github/ISSUE_TEMPLATE/agent-task.md', '.agent-morning/plans/first-task.md']);
  assert.ok(r.warnings.some((w) => w.title === 'Tests need STRIPE_KEY'));
  const pushed = execFileSync('git', ['--git-dir', bare, 'show', 'agent-morning/setup:agent.config.json'], { encoding: 'utf8' });
  assert.deepEqual(JSON.parse(pushed), { install: 'pnpm install --frozen-lockfile', checks: { test: 'pnpm test', lint: 'pnpm lint' } });
  assert.ok(ghCalls.some((c) => c.args[0] === 'label' && c.args[1] === 'create'));
  const create = ghCalls.find((c) => c.args[0] === 'pr' && c.args[1] === 'create');
  assert.match(create.input, /Tests need STRIPE_KEY/);

  const task = await h.startTask();
  assert.equal(task.url, 'https://github.com/alice/one/issues/4');
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `node --test test/setup-handlers.test.mjs`
Expected: FAIL, cannot find module.

- [ ] **Step 3: Implement `harness/setup/handlers.mjs`**

- [ ] **Step 4: Run the test, then the suite**

Run: `node --test test/setup-handlers.test.mjs && npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add harness/setup/handlers.mjs test/setup-handlers.test.mjs
git commit -m "feat(setup): API handlers that tie the steps together"
```

---

### Task 13: The command, `bin` and docs

**Files:**
- Create: `harness/agent-morning.mjs` (`#!/usr/bin/env node`, dispatches subcommands)
- Create: `harness/setup.mjs` (the `setup` command)
- Modify: `package.json` (add `"bin": { "agent-morning": "harness/agent-morning.mjs" }`; keep `"private": true` until issue #2)
- Modify: `README.md` (a "Set up with the wizard" section near the top: `npx github:shah21/agent-morning setup`, what it does, that it needs `gh` and `claude` signed in)
- Modify: `docs/design.md` (one paragraph: the wizard, and that it writes the same files as `bootstrap.mjs`)
- Test: `test/setup-cli.test.mjs`

**Interfaces:**
- Consumes: `preflight` (Task 1), `createSetupServer`/`listen` (Task 10), `createHandlers` (Task 12), `claudeArgs` (Task 3).
- `agent-morning.mjs`: `setup` runs `harness/setup.mjs`. Anything else prints `usage: agent-morning setup` to stderr and exits 2.
- `setup.mjs`:
  1. `preflight` with a real `exec` (`execFile`, never throws, 127 on `ENOENT`) and `process.versions.node`. Print each line. On failure, exit 1.
  2. `createHandlers` with real `gh` and `git` (run in the repo root). `runClaude` spawns `claude` with the given args in a fresh empty temp dir, the prompt on stdin, and stdout collected. `spawn` is `node:child_process` `spawn`, with `process.platform` and `claude` as the binary.
  3. A 32-byte random hex key, `createSetupServer` with `pageDir` = `harness/setup/page`, then `listen`.
  4. Print an empty line, `Setup is running at http://localhost:{port}/setup?k={key}` and `Ctrl+C to stop`. Unless `AGENT_MORNING_NO_OPEN=1`, open the URL with `open` (macOS) or `xdg-open` (Linux). If that fails, ignore it: the URL is printed.

- [ ] **Step 1: Write the failing test**

Create `test/setup-cli.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';

const BIN = new URL('../harness/agent-morning.mjs', import.meta.url).pathname;
const run = (args, cwd) => spawnSync('node', [BIN, ...args], { cwd, encoding: 'utf8', env: { ...process.env, AGENT_MORNING_NO_OPEN: '1' } });

test('package.json exposes the agent-morning command', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.deepEqual(pkg.bin, { 'agent-morning': 'harness/agent-morning.mjs' });
  assert.ok(readFileSync(BIN, 'utf8').startsWith('#!/usr/bin/env node\n'));
});

test('an unknown subcommand prints the usage', () => {
  const r = run(['launch'], tmpdir());
  assert.equal(r.status, 2);
  assert.match(r.stderr, /usage: agent-morning setup/);
});

test('setup outside a project stops with the fix line', () => {
  const r = run(['setup'], mkdtempSync(join(tmpdir(), 'setup-cli-')));
  assert.equal(r.status, 1);
  assert.match(r.stdout, /✗ Run this inside your project folder\.\n {2}cd path\/to\/your-project && npx agent-morning setup/);
});

test('setup in a repository with no GitHub remote says how to put it on GitHub', () => {
  const dir = mkdtempSync(join(tmpdir(), 'setup-cli-'));
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
  const r = run(['setup'], dir);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /✗ This project isn't on GitHub yet\. Put it there first:\n {2}gh repo create --source \. --private --push\nThen run setup again\./);
});

test('the README shows the one-line start', () => {
  assert.match(readFileSync(new URL('../README.md', import.meta.url), 'utf8'), /npx github:shah21\/agent-morning setup/);
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `node --test test/setup-cli.test.mjs`
Expected: FAIL.

- [ ] **Step 3: Implement both scripts, then update `package.json`, the README and `docs/design.md`**

`chmod +x harness/agent-morning.mjs` and commit the mode.

- [ ] **Step 4: Run the test, then the suite**

Run: `node --test test/setup-cli.test.mjs && npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add harness/agent-morning.mjs harness/setup.mjs package.json README.md docs/design.md test/setup-cli.test.mjs
git commit -m "feat: agent-morning setup command"
```

---

### Task 14: Release and end-to-end run (hand task)

Interactive: it moves a tag, changes protected paths, and spends the owner's Claude usage. Ask before each outward-facing step.

**Files:**
- Modify: `templates/agent.yml`, `templates/close-merged.yml`, `templates/agent-check.yml`, `templates/runner.yml` (pins `v0.1.0` → `v0.2.0`)
- Modify: `.github/workflows/agent.yml`, `.github/workflows/agent-close-merged.yml` (pins)
- Modify: `test/bootstrap.test.mjs`, `test/templates.test.mjs` (pinned-version assertions)

- [ ] **Step 1: Bump every pin.** `grep -rn "v0\.1\.0" templates .github test` should come back empty afterwards, except history in docs. Then `npm test` passes.
- [ ] **Step 2: Open the issue and PR, merge after review, then tag `v0.2.0` on `main` and push the tag** (ask first).
- [ ] **Step 3: End-to-end on a throwaway private repository** with a small Node project and one passing test. Run `npx github:shah21/agent-morning#v0.2.0 setup` in it and go through every step. Check:
  - the terminal shows the four `✓` lines and the URL
  - step 2 lists setup files by name before the click; after the click, the form and preview fill in
  - step 3: the token never appears on screen, and `gh secret list` shows `CLAUDE_CODE_OAUTH_TOKEN`
  - step 4: the PR opens, `agent-check` passes, and the merge is detected on its own
  - step 5: the issue is created with the `agent` label, and the task runs to a PR or a clear BLOCKED comment
  - a second run with a broken test command shows the failing command in step 4, and reuses the PR
  - light mode, dark mode and phone width look like the mock
- [ ] **Step 4: Delete the throwaway repository** (ask first) and record anything surprising in `docs/specs/onboarding-wizard.md`.

## Self-review

- **Spec coverage:** terminal start (1, 13); Project step and blockers (4, 7, 11); consent and names-only selection (2, 12); Claude with no tools (3); live preview and gating (7, 11); token pipe (5); proven on GitHub (6, 9); settings card, Heads up and PR (4, 8, 9, 12); first task and finish screen (8, 9, 11); same outputs as bootstrap (6, 8); distribution (13; publishing stays #2); light/dark/phone (11, 14).
- **Types:** `values` (a record of command name → string) runs from the page through `openPr` to `configFromValues`. `Proposal.commands` is converted once by `valuesFromProposal`. The `prStatus` shape feeds `prStage`. The check run name `agent-check` matches between Tasks 6 and 9.
- **Proportion:** the tests are most of the plan. No implementation bodies, except the workflow YAML (configuration whose exact text the review must see) and the shell lines the spike settled.
