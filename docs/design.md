# agent-morning: design

agent-morning runs pre-planned coding tasks unattended on GitHub Actions with Claude Code, and hands back either a pull request with verified evidence or a clear explanation of why it stopped.

```
Evening:  label task issues "agent"
Night:    harness → Claude Code → harness re-runs the checks → gate
Morning:  a PR per task (READY_FOR_QA)  or  an issue comment (BLOCKED)
```

## Principles

- **Correctness over completion.** `BLOCKED` is a valid, successful outcome.
- **Deterministic checks are authoritative.** The harness re-runs every check itself; the agent's report is a claim, not evidence.
- **No auto-merge, no deploy.** The pull request is the handoff to human review.
- **Everything earns its way in.** Features stay small and optional.

## Scope

In scope: one task per run, taken from a plan file committed to the project; tasks queued as GitHub issues run one at a time; dependent tasks stack; a fixed report format and a deterministic gate; a PR or an issue comment as output.

Not in scope: turning specs into plans (a human does that with Claude before anything runs unattended), inline specs in issues, automatic retries of blocked tasks, merging, deploying.

## Repositories

All work artefacts live in the project repository. This repository holds only machinery and knows nothing about any project.

| In the project repository | In agent-morning |
|---|---|
| Plans, task issues, labels, comments | Reusable workflows (`run-task.yml`, `run-debug.yml`, `close-merged.yml`, `run-shared.yml`) |
| Agent branches and PRs | `harness/` (Node ≥ 22, no dependencies) |
| `agent.config.json` | Fixed agent prompts (`harness/*-prompt.md`, `harness/prompt.md`) |
| `.github/workflows/agent.yml`, `close-merged.yml` (short callers) | `templates/` (callers, config, issue templates) |
| Secret `CLAUDE_CODE_OAUTH_TOKEN` (optional `_2`) | Its own CI: unit and fake-agent pipeline tests |

The repository is public and holds no secrets, so callers need no access setup. Projects pin a release tag.

## Setup wizard

`agent-morning setup` (`harness/setup.mjs`) serves a local page on `127.0.0.1` that takes a developer from a GitHub repository to a queued first task. It writes the same files and settings as `harness/bootstrap.mjs` (plus a first-task plan), through a setup pull request whose `agent-check` run proves the install and check commands on GitHub's runners before anything merges. Claude proposes the commands with no tools, from setup files the wizard reads itself behind a block list; the Claude token goes from `claude setup-token` to the repo secret through a shell pipe Node never reads.

## Task issues

An issue body names one task:

```
plan: docs/plans/example.md
task: 3
```

Before any agent work, the plan must exist on the base branch and contain a `## Task 3:` heading; otherwise the task ends `BLOCKED: bad task reference`. A task should be about 30 minutes of agent work, touch a handful of files, and carry its own verification steps.

### Labels

| Label | Meaning | Set by |
|---|---|---|
| `agent` | Queued | Human |
| `agent:opus` | Use Opus instead of the default model | Human (optional) |
| `agent:running` | A run is working on it | Harness |
| `agent:ready` | Ended `READY_FOR_QA`; PR open | Harness |
| `agent:blocked` | Ended `BLOCKED`; see the comment | Harness |
| `agent:waiting` | Every Claude account is out of usage; resumes on schedule | Harness |
| `debug`, `agent:debug-done` | Debug run queued, finished | Human, harness |
| `agent:review-open` | The review loop left findings open | Harness |
| `review`, `agent:review-done` | Reserved for review runs (not released yet) | Human, harness |

Retry a task: remove the outcome label and add `agent` again.

## Project configuration

`agent.config.json` at the project root. Only `install` and `checks` are required.

```json
{
  "install": "pnpm install --frozen-lockfile",
  "setup": "docker compose up -d --wait db",
  "checks": { "test": "pnpm test", "lint": "pnpm lint", "typecheck": "pnpm exec tsc --noEmit", "build": "pnpm build" },
  "env": { "DATABASE_URL": "postgres://localhost/test" },
  "model": "sonnet",
  "maxTurns": 150,
  "timeouts": { "install": "15m", "setup": "5m", "claude": "45m", "check": "10m" },
  "protectedPaths": [".github/**", "agent.config.json"],
  "testGlobs": ["**/*.test.ts", "**/*.test.tsx", "**/*.spec.ts", "e2e/**"],
  "artifacts": ["playwright-report/**"],
  "forbiddenTrailers": []
}
```

The values shown for `model`, `maxTurns`, `timeouts` and `testGlobs` are the defaults. `.github/**` and `agent.config.json` are always protected. `env` holds non-secret values only, because the file is committed. Optional blocks: `target` (target repositories), `debug` (debug runs), `review` (review loop). The README documents each field.

## Run flow

The caller workflow starts on `issues: labeled` (`agent`), on `workflow_dispatch` and on a schedule. Each run handles exactly one task: the oldest queued issue, ordered by plan, then task number. After finishing, a run re-dispatches the workflow if tasks remain, so GitHub discarding pending runs loses nothing.

1. **Pick and claim** the next issue (`agent` → `agent:running`).
2. **Parse** the issue body.
3. **Upstream check.** If a lower task of the same plan is `agent:blocked`, this one ends `BLOCKED: upstream task N blocked`.
4. **Choose the base.** The head branch of the open agent PR for the same plan with the highest lower task number, otherwise the default branch. The PR targets that base, so its diff holds only this task.
5. **Prepare.** Check out the base without persisted credentials, create `agent/issue-<n>`, run `install`, then `setup` if configured.
6. **Baseline.** Run every check before the agent starts. A failure ends the task `BLOCKED: base is red`, naming the check; the agent does not run.
7. **Account probe.** Each configured Claude account gets one cheap turn. If all are out of usage, the issue becomes `agent:waiting` and the queue pauses.
8. **Agent.** Claude Code runs headless with the fixed prompt, the task reference and a report path outside the checkout. It implements the task, commits locally and writes the report. If an account runs out mid-task, the attempt is discarded and the task restarts on the next account.
9. **Verify.** The harness runs `setup` again, re-runs every check and inspects the diff against the base.
10. **Review loop** (optional, see below).
11. **Gate.** Decide the outcome.
12. **Publish.** `READY_FOR_QA`: push the branch and open a PR titled `Task <n>: <task title>` with the report, the real check results, plan conformance and `Closes #<issue>`; label `agent:ready`. `BLOCKED`: comment with the blocker, evidence, the required action, the failing check output and the run link; push the branch only if it has commits; label `agent:blocked`.
13. **Artifacts.** Always upload the report, check logs and the agent transcript, plus files matching `artifacts` (capped at 50 MB and 2,000 files).

The publish job runs whenever an issue was selected, even if the run failed or timed out. Nobody wakes up to silence.

### Agent rules

- Implement only the referenced task; no unrelated refactoring.
- Run the task's verification steps and the project checks before reporting.
- Wrap test and build commands in a timeout; never start servers or watchers that don't exit.
- Never delete, skip or weaken tests; never edit protected paths.
- If the plan doesn't match the code, or the task can't be done safely, stop and report `BLOCKED` with evidence.
- Commit locally; never push or open PRs.

## Report and gate

The agent writes a fixed report: `STATUS`, `TASK`, `SUMMARY`, `CHANGED_FILES`, `CHECKS`, `SELF_REVIEW`, `KNOWN_ISSUES`, and, when blocked, `BLOCKER`, `EVIDENCE`, `REQUIRED_HUMAN_ACTION`.

The gate evaluates in order; the first match wins:

| # | Condition | Outcome |
|---|---|---|
| 1 | The agent timed out, crashed or failed to authenticate | `BLOCKED (agent)` |
| 2 | Report missing, unparsable or incomplete | `BLOCKED (harness)` |
| 3 | Report says `BLOCKED` | `BLOCKED` with the agent's blocker |
| 4 | No commits on the branch | `BLOCKED (gate)` |
| 5 | The diff touches a protected path, moves a submodule pointer it may not, deletes or renames an existing test, or a commit carries a forbidden trailer | `BLOCKED (gate)` |
| 6 | A real check fails | `BLOCKED (gate)`, noting where the report claimed PASS |
| 7 | Otherwise | `READY_FOR_QA` |

Warnings in the PR body, never blocking: the report's checks disagree with real results that all passed; `CHANGED_FILES` differs from the diff; a dependency manifest or lockfile changed.

## Features

- **Stacked tasks.** Dependent tasks build on each other's PRs. `close-merged.yml` closes a task's issue when its PR merges into any base, and `harness/merge-stack.mjs` merges a stack bottom-up, retargeting each PR to the default branch and deleting branches only at the end.
- **Services and artifacts.** An optional `setup` command starts what the checks need (a database, a browser) and runs twice, so it must be safe to repeat. `artifacts` globs collect test reports and screenshots into the run artifact.
- **Target repositories.** A task can change another repository, such as a superproject with private submodules that must not contain harness files. Each changed repository gets a draft PR on the same branch name; submodules are pushed first. A `base: <branch>` line in the issue starts from that branch.
- **Debug runs.** A `debug` label queues a read-only investigation. The agent follows a systematic-debugging method and answers with one comment: the problem, reproduction, evidence, ranked hypotheses tagged `CONFIRMED`, `INFERENCE` or `UNKNOWN`, and the root cause or honest unknowns. Read-only is enforced: any change to the checkout is reverted and reported.
- **Review loop.** With a `review` block, every `READY_FOR_QA` task is reviewed before it is published. A fresh reviewer follows the project's own review skill, a fresh verifier tries to refute each high and medium finding, and a fresh fixer handles confirmed ones, after which the checks run again. It stops when nothing confirmed is left, at the round limit, or when a fix breaks a check or a rule (the fix is reverted). The task stays `READY_FOR_QA` either way, and open findings are listed in the PR.
- **Second account.** `CLAUDE_CODE_OAUTH_TOKEN_2` adds a fallback account for usage limits.
- **Shared runner.** One public runner repository can run tasks for many private projects at no hosted-runner cost, with encrypted handoffs and constant public names. See `docs/shared-runner.md`.
- **Bootstrap.** `harness/bootstrap.mjs` connects a project: it writes the caller workflows, the issue template and `agent.config.json`, creates the labels, lets Actions open PRs, has `gh` ask for the Claude token, and runs every check in a fresh clone. See `docs/bootstrap.md`.

## Timeouts and models

| Layer | Default | On hit |
|---|---|---|
| Run job | 150 min | Killed; publish still reports `BLOCKED` |
| Install | 15 min | `BLOCKED (harness)` |
| Setup | 5 min | `BLOCKED (harness)` |
| Agent | 45 min and `maxTurns` 150 | Killed; commits kept for inspection; `BLOCKED (agent)` |
| Each check | 10 min | The check fails |

The default model is `sonnet`; the `agent:opus` label overrides it per issue. One task runs at a time per project (`concurrency: agent-<repo>`, no cancelling).

## Security

Each run is split into jobs on separate fresh VMs:

| Job | Holds | Does |
|---|---|---|
| `select` | `issues: write` | Picks and claims the next issue |
| `run` | `contents: read` and the Claude token | Install, baseline, agent, verify, gate; uploads the verdict, logs and a git bundle |
| `publish` | `contents`, `pull-requests`, `issues`, `actions: write` | Fetches the bundle into a fresh repository, pushes with hooks disabled, opens the PR or comments |

- The agent never shares a machine with a write-capable token. Hosted runners give the job `sudo`, so isolation comes from separate VMs, not environment filtering.
- Inside `run`, the agent gets an allowlisted environment and no GitHub token.
- `publish` runs a fresh checkout of the harness at the pinned ref and treats the verdict as data. If `run` failed, it publishes a fallback `BLOCKED (harness)`.
- Protected paths stop the agent from changing CI or its own gate configuration.
- Only same-repository `agent/issue-<n>` PRs can become a stacking base.

**Known limit.** An adversarial agent with root on the `run` VM could forge a `READY_FOR_QA` verdict. The worst outcome is a PR that misstates its check results: it can't obtain a write token, merge, or touch other repositories.

**Known limitation.** PRs opened with `GITHUB_TOKEN` don't trigger the project's other workflows.

## Testing

1. **Unit** (`node:test`, no Claude): issue and report parsing, base selection, every gate row, config validation.
2. **Pipeline with fake agents** (no Claude): scripted agents run against fixture projects. Scenarios include an honest success, a false PASS claim, a deleted test, an edit to `.github/`, a hang, a missing report, a red base, a blocked upstream, and the debug and review variants.

Both run in CI on every push (`npm test`). A release is tagged after a real end-to-end run in a throwaway repository.
