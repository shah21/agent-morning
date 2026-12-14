# Onboarding wizard

Mock: `onboarding-wizard-mock.html` (next to this file; open it in a browser).

## Intent

Make adopting agent-morning feel like signing up for a product. The wizard is a local web page that walks a developer from "I have a repo" to "my first task is queued", in plain words, without learning how the harness works first.

## Goals

- One command, run inside the project: `npx agent-morning setup`.
- Works for any stack without per-language code: Claude proposes the install and check commands.
- The commands are proven on GitHub before the user merges anything.
- Ends with a queued first task and a link to its issue.
- Before anything is pushed, the user sees every file and GitHub setting setup changes.

## Non-goals

- No hosted service. Nothing runs on a server we operate.
- No setup for a folder that isn't already a project on GitHub.
- No new harness runtime behaviour. The wizard produces the same files and settings as `harness/bootstrap.mjs`.

## Anti-goals (failure even if it works)

- The wizard, or anyone but GitHub, sees the Claude token.
- Claude reads a secret, a git-ignored file, or source code.
- Jargon the user has to look up on the main path. Secondary detail goes behind ⓘ tooltips.

## Approach

A local page started from the terminal. It uses the user's own `gh` and `claude` sign-ins, inspects the repository, asks Claude for the commands, and opens a setup pull request whose checks prove them.

Alternatives not taken: a hosted wizard (a token would pass through our server); queueing an agent task that sets itself up (no feedback on the first experience, and the token and settings still need a human); a local test run of the commands (it runs on macOS while tasks run on Linux, so it misses the failures that matter).

## Rules

- **Inside a project only.** Outside a git repository, or without a GitHub remote, the command stops with a fix line.
- **Personal repositories only.** An organisation-owned repository stops at step 1 with a message.
- **Stack-agnostic.** No per-language detectors. Claude reads setup files and proposes commands.
- **Consent first.** Claude reads nothing until the user clicks "Fill in with Claude".
- **Names, not contents, pick the files.** The wizard builds the list of files Claude may read from `git ls-files` names only, matched against a fixed list of well-known setup files: manifests, lockfiles, CI config, Makefile, Dockerfile and compose files, README and CONTRIBUTING, toolchain files, host config such as `vercel.json`. `.env*` is never read, `.env.example` included. Claude never asks for more files.
- **Proven on GitHub.** The setup pull request runs the proposed install and check commands on GitHub Actions, the same Linux runners tasks use. A failure shows in the Review step before merging, naming the command, with a way back to step 2.
- **Warnings, never blockers.** Project warnings appear as a "Heads up" list in the Review step and in the setup PR body: `.gitignore` hiding `.env.example`, a host building every agent branch, generated types a check needs, env vars the build needs, services the tests need, a missing lockfile, a red default branch.
- **The workflow source is fixed.** Generated workflows call the public `shah21/agent-morning` pinned to the release tag the wizard ships with.
- **One sample task.** During setup Claude writes a small plan for the stack at `.agent-morning/plans/first-task.md` (one `## Task 1:` with a `**Files:**` list), and the setup PR adds it.
- **The wizard ends at the issue link.** It doesn't wait for the task.
- **Continue is gated per step:** install and test filled; Claude connected; setup PR merged.
- **Style:** minimalist. Neutral greys, black (white in dark mode) as the only accent, colour only for status. Inter and JetBrains Mono. Tooltips size to their text.

## The flow

Five steps after a terminal start. Progress bar: **Project · Install & test · Claude · Review · First task.**

### Terminal start

`npx agent-morning setup` checks, in order, and stops with a fix line on the first failure:

- inside a git repository: otherwise `✗ Run this inside your project folder.` plus `cd path/to/your-project && npx agent-morning setup`
- the repository has a GitHub remote: otherwise `✗ This project isn't on GitHub yet. Put it there first:` plus `gh repo create --source . --private --push` and `Then run setup again.`
- `node`, `gh` (signed in) and `claude` (signed in) are present

Then it serves the page on `http://localhost:4321/setup?k={key}` (a random key, so other sites can't drive the local server), opens the browser, and prints `Ctrl+C to stop`.

### 1 · Project

Title: "Set up agent-morning on {repo}". Subtitle: "You're signed in to GitHub as {login}."

A card shows the GitHub mark, `owner/repo`, the local folder and branch, and a "Private" or "Public" tag. Its footer shows two checks: "Repo is on GitHub" and "You're an admin" (ⓘ "Only repo admins can save secrets and let the agent open pull requests."). No stack label: Claude hasn't read anything yet.

If the default branch has local commits that aren't pushed, an amber box says "{n} commits on main aren't on GitHub yet" / "Claude works from GitHub, not from this computer. Push them if your project needs them to build or pass its tests." with "Push them" and "Continue without them".

Not an admin, or an organisation-owned repository: the step stops with an explanation.

### 2 · Install & test

Title: "How should agent-morning install and test {repo}?" (the repo name never wraps). Subtitle: "Claude runs these on GitHub Actions for every task, to install your project and make sure its changes don't break anything."

1. A box with **"✦ Fill in with Claude"** and "Reads {n} setup files, like {first file}" ⓘ "Claude never reads `.env*` files, keys, or anything git ignores." Clicking it is the consent.
2. While Claude reads, each file appears with one plain finding ("README.md · says to copy .env.example to .env.local").
3. The form appears: one row per command (Install, Test, then Typecheck, Format, Lint, Build when found), each editable, each with "from {file}".
4. Continue enables when install and test are non-empty.

"Enter them manually" (skip Claude, empty form) and "+ Add a command" are designed but may ship later.

A live `agent.config.json` preview on the right updates on every edit. Empty state: `// Your install and test commands will appear here`. Caption: "These files will be added to your repo.", and after the merge "Added to your repo · PR #n" linked to the setup PR. Long lines in the preview wrap. Below it, the other files the PR adds: `.github/workflows/agent.yml`, `.github/workflows/agent-check.yml` (proves the commands on every pull request that changes `agent.config.json`, the setup PR included), `.github/workflows/close-merged.yml`, `.github/ISSUE_TEMPLATE/agent-task.md`, `.agent-morning/plans/first-task.md`.

### 3 · Claude

Title: "Connect your Claude account". Subtitle: "Tasks use your own Claude plan. Your sign-in is saved privately in your GitHub repo, so no one else sees it, not even this setup."

"Connect Claude" runs `claude setup-token` (browser sign-in) and stores the token as the repository secret `CLAUDE_CODE_OAUTH_TOKEN`. While it runs, the page shows "Finish in your browser and terminal" with three steps: "Sign in to Claude in the browser tab that just opened." / "If the browser shows a code, copy it and paste it into your **terminal**, the window where you ran setup. Press Enter. Don't paste it here." / "Come back to this page. Setup saves your sign-in to GitHub by itself. You never see or paste the token." and "No browser tab opened? Copy the link shown in your terminal." Then "✓ Connected · Saved privately in your repo." Callout: "If you hit your Claude usage limit, the task waits and starts over automatically later." If the secret already exists, the step shows it as connected.

### 4 · Review

Title: "Add it to your repo". Subtitle: "Setup adds the files on the right through a pull request. Merge it on GitHub to finish."

"Open pull request" pushes the branch `agent-morning/setup` and opens PR #n. Then "Running your install and test commands on GitHub…" ⓘ "Checks your commands work on GitHub before Claude relies on them. No Claude usage.", then "✓ Your commands pass on GitHub" (or the failing command and a way back to step 2), a "Review and merge on GitHub ↗" button, and "Waiting for the merge…". The wizard detects the merge itself, then shows "✓ PR #n merged by {login}" / "agent-morning can now take tasks on {repo}."

A card lists every GitHub setting setup changes:

- **Labels:** the labels in `LABELS` (`harness/lib/bootstrap.mjs`) as pills: the first three and "+N more" (tooltip lists the rest). Line: "Add `agent` to an issue to start a task. The rest show its status."
- **Actions:** "Allowed to open pull requests" ⓘ "Tasks run on GitHub Actions in your repo."
- **Secrets:** `CLAUDE_CODE_OAUTH_TOKEN`, "saved in the Claude step".

Below it, the "Heads up" list, marked "also in the pull request".

### 5 · First task

Title: "You're set. Give it something to do." Subtitle: "You write a task as a GitHub issue. Claude answers with a pull request." Below it, the label "Your first test task" and the stack-specific one-liner as plain text, such as "Add a /health page". There is nothing to choose.

"Start task" creates the issue with body `plan: .agent-morning/plans/first-task.md` and `task: 1`, labelled `agent`. The finish screen shows the issue link with "Copy link" and "Open issue", "GitHub will notify you as it moves along. You don't need to keep this page open.", a live "Progress" timeline (Waiting · tasks run one at a time / Working · Claude writes the change and runs your checks / Done · a pull request to review), and "You can close this tab and press Ctrl+C in the terminal. Next time, skip setup: add the `agent` label to any issue." While the page is open it polls the issue every 10 seconds ("Updates live while this page is open") and moves the timeline by its labels: `agent:running` is Working, `agent:ready` or a PR on `agent/issue-<n>` is Done with "PR #n · {title} is ready to review", `agent:blocked` is Blocked with a link to the issue's last comment. Polling stops at Done or Blocked. There is no button after "Start task".

## Constraints

- **The token is never visible.** It goes from `claude setup-token` to `gh secret set CLAUDE_CODE_OAUTH_TOKEN` through a shell pipe that extracts it from the command's output. Node starts the pipe and sees only its exit status. Never printed, logged, held in page state, or sent to the browser. A spike (2026-12-13, CLI 2.1.346) proved this on the real output: run `claude setup-token` under `script -q /dev/null` so it gets a terminal, with `stty cols 400` first so the token stays on one line; a Perl filter shows the output on `/dev/tty` until the token starts, hides the rest, strips terminal escape codes, takes exactly one match of `sk-ant-oat01-[A-Za-z0-9_-]{80,}` (108 characters today) and writes only that to `gh secret set`; it exits non-zero when there is no single match, and `pipefail` makes the pipe fail. The sign-in can need typing, so the pipe runs in the terminal the wizard was started from.
- **Consent is enforced in code, not by prompt.** Claude gets no file tools. The wizard reads the approved files itself and puts their contents in the prompt. Every read is checked against a block list no approval can override: `.env*`, key files, anything `git check-ignore` reports, paths outside the repository (symlinks included), binary and oversized files. Tests cover the block list.
- **Same outputs as bootstrap.** Reuse `renderFiles`, `ensureLabels`, `setActionsPermissions` and the secret step.
- **Distribution.** The package publishes to npm as `agent-morning` with a `bin`, so `npx agent-morning setup` works.
- No private names in fixtures or copy.
- Node ≥ 22, no new runtime dependencies unless justified.
- Light and dark mode; works at phone width.

## Left to the builder

- Server and page tech (plain Node `http` and a static page is enough), and a port fallback if 4321 is taken.
- How Claude is invoked (`claude -p` with tools disabled and structured output, or the SDK) and the prompt.
- How the setup PR's check run is triggered (a job in the PR's workflow, or a one-off workflow).
- Detecting the merge (polling `gh pr view`), and the PR title and body.
- Copy for errors not covered above (not an admin, organisation repository, push rejected, `gh` not signed in).
- What happens when the repository already has some of the files.
- Whether setup files are read from the local checkout or the default branch on GitHub.
- When labels and the Actions setting are applied (before the PR, or on merge).
- Which warnings come from code and which from Claude's reading of the setup files.
- Monorepos (one config at the root, or a stop message).

## Later

- A new-project flow: scaffold with one passing test, `gh repo create` defaulting to private.
- Organisation-owned repositories (an Actions policy check, and a `debug` gate that doesn't compare the sender with the owner).
- A shared runner option.
- Host warnings beyond Vercel (Netlify, Cloudflare Pages).
- "Describe a feature": Claude turns a description into a plan and tasks.
