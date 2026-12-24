# NightShift Omega GitHub Issue Agent

A conservative GitHub issue-to-pull-request service. It runs from this **agent repository** and works on a separately configured **client repository**. It handles only open client issues explicitly labeled `agent-ready`, screens requests, creates an isolated branch/worktree, implements the accepted change, runs the client's checks, and opens a pull request. It never merges PRs or deploys code.

## What this project is for

NightShift automates small, repetitive developer tasks that arrive as GitHub issues. Instead of an agent editing `main` directly, it prepares a branch and a reviewable PR so a person can inspect the result. Omega coordinates the durable workflow and the coding worker; GitHub remains the source of issues and pull requests.

**It is not a production deployment bot or a guarantee that every issue will be solved.** Unsafe, ambiguous, unsupported, or failing work is left for manual review. Human review and merging remain your responsibility.

## How the two-repository setup works

- **Agent repository:** `NightShiftDeveloper`. Install and start the service here. Its `.env`, state database, logs, and morning reports stay here.
- **Client repository:** the project the agent changes, currently `ganesh-streamforce/Onlineshopping`. Clone it locally, create issues there, and label opted-in issues `agent-ready`. Branches and PRs are created in this client repository.

`CLIENT_GITHUB_REPOSITORY` selects the client on GitHub. `CLIENT_REPOSITORY_PATH` points to its local clone. Before polling, the service checks that the client's Git fetch and push remotes point to the configured GitHub repo; it refuses to run on a mismatch. Worktrees are stored in a client-repository-specific subdirectory, and reused worktrees are checked again, so matching issue numbers cannot make the service reuse a worktree from the agent repo or another client.

## Prerequisites

- Node.js **22.18 or newer** and npm.
- Git and GitHub CLI (`gh`). Authenticate `gh` with an account allowed to read issues, push branches, and create PRs in the client repo; `gh auth login` is sufficient for local use.
- A local clone of the client repository with matching `origin` fetch and push remotes.
- A supported model-provider credential. This setup uses OpenRouter via `OPENROUTER_API_KEY`.
- An always-on computer/VM for unattended runs. The challenge does not mandate a cloud provider, but the machine must stay awake and online. Keep `STATE_DIR` on persistent storage.

## Quick start on Windows

Run these commands from the **NightShiftDeveloper** repository root:

```powershell
npm ci
Copy-Item .env.example .env
```

On macOS/Linux, use `cp .env.example .env` instead of `Copy-Item`.

Edit `.env` and set `CLIENT_GITHUB_REPOSITORY`, `CLIENT_REPOSITORY_PATH`, and `OPENROUTER_API_KEY`. The example file has placeholders; replace the client path with the actual local Onlineshopping clone. `GH_TOKEN` is optional if `gh auth login` is already configured. Keep the real `.env` private and never commit it. `npm start` loads `.env`; values already set in the terminal or service manager take precedence.

Create these labels in the **client** repository before queuing work: `agent-ready` (opt-in queue), `agent-skipped` (manual review), and `agent-pr-open` (PR opened). Add `agent-ready` to an issue only when you want it processed.

```powershell
npm start -- --diagnose-model  # Check OpenRouter configuration
npm start -- --once            # Process one queue poll
npm start                      # Keep polling (default interval: 5 minutes)
```

For the six-hour unattended challenge run, use `npm start` under a process supervisor and prevent the host from sleeping. A clean Ctrl+C/SIGTERM shutdown prints and saves a morning handover under `STATE_DIR/reports`. To regenerate it after an abrupt stop, run `npm start -- --morning-report`. The report summarizes sanitized run logs; it does not send email/Slack messages or claim a SonarQube result unless the app recorded one.

## Runtime and Omega APIs

This standalone Node.js project uses the published `@future-agi/omega-core` and `@future-agi/omega-memory` packages (currently locked at `1.9.0`), not a sibling Omega source checkout. The implementation uses documented Omega workflow steps and explicit `workflowEdge` links, `createWorkflowCheckpointer` with `SqliteWorkflowRunStore`, a persistent `FileOmegaDurableTaskJournalStore` for tool effects, and `SqliteMemoryStore` for screened learnings. The checkpoint and journal state live under `STATE_DIR`.

Each issue thread ID is stable for a repository/issue pair. Completed supersteps are checkpointed; Omega's tool journal replays completed tool results after restart. Read-only or explicitly idempotent effects may be repeated if interrupted in flight. Other interrupted effects fail closed; a workflow returned as failed is marked `agent-skipped` with the safe reason `workflow_failed`. The Omega coding-worker handoff is marked idempotent and receives a stable session ID; its structured-output API is documented below.

The workflow uses explicit role handoffs, not an `AgentSpec` multi-agent team: Omega runs the read-only triage tool step, hands accepted work to the Omega-native coding worker, then runs supervisor-owned review, checks, commit, push, and PR steps. The worker is instructed not to commit, push, or perform PR actions; only this application's supervisor steps implement push and PR creation, and the code has no merge action. This is the supported tool-step workflow pattern used here.

## Runtime behavior

1. Poll open issues in the configured client repository with the `agent-ready` label. Issues containing credential-like text or unsafe risk patterns are skipped before their content is checkpointed. The Omega worker must separately accept the read-only triage request.
2. In the verified client checkout, create or resume `autofix/issue-N` in a dedicated Git worktree. The Omega worker receives the issue, a stable idempotency key, prior safe learnings, and the worktree path.
3. Review changed paths and file contents. Refuse protected paths, symlinks, large/binary files, and probable secrets. Run configured or detected checks without GitHub token variables and with a reduced environment.
4. Commit only after review and passing checks in the client worktree, push the issue branch to the verified client remote, then create or reuse the open PR in the configured client repository. The code has no merge operation.
5. Record safe skips with reason codes and the skipped label. A returned failed workflow is marked for manual review; transient polling/worker failures are logged without raw error output and retried on the next poll if the issue remains opted in.

Omega's checkpoint database can contain issue text and workflow state. Its tool journal is a separate JSONL-backed Omega store. The learning store is SQLite and stores only screened, reusable learnings returned after a PR opens. None of these application files is encrypted by this app; put `STATE_DIR` on encrypted, access-controlled persistent storage and protect backups.

## Scheduling

Omega also documents durable-task schedules (`runDueOmegaDurableTaskSchedules`). This standalone app deliberately uses a simple long-running poll loop: the service owns a GitHub issue queue, already has a process supervisor, and supports a one-poll mode. Omega's schedule runner is not configured or claimed as active here. Keep `npm start` running under a service/container supervisor and set `POLL_INTERVAL_SECONDS`, or invoke `npm start -- --once` from an external scheduler for a single poll. On a clean shutdown the service prints and saves a morning handover; `npm start -- --morning-report` regenerates it from recent sanitized logs after an abrupt stop. Reports are written under `STATE_DIR/reports` and cover the last `MORNING_REPORT_HOURS` (default 6). Omega workflow checkpoints and the tool journal persist either way.

## Install

Requirements: Node.js 22.18 or later, npm, Git, GitHub CLI (`gh`), and a supported Omega model provider configured in the service environment. From this repository root:

```sh
npm ci
npm test
```

`package-lock.json` pins the official Omega npm packages; no local Omega clone or pnpm setup is required. Install and authenticate `gh` using its normal credential manager (`gh auth login`, then `gh auth setup-git`) and verify it with `gh auth status`. Give the service account only the repository permissions needed to read issues, push branches, and open pull requests.

Create these labels in the target repository before starting:

- `agent-ready` — explicit opt-in queue; only issues with this label are considered.
- `agent-skipped` — issues requiring manual review.
- `agent-pr-open` — successful issues with a pull request open.

## Omega coding worker

The runtime worker uses Omega's documented `createProviderFromModel`, `createOmega`, `createFullAccessAgentToolkit`, `LocalSandbox`, and `app.runJson` APIs. `OMEGA_MODEL` selects the `vendor:model` route and defaults to `openai:gpt-4o-mini`. Omega reads the selected provider's credential from its vendor-specific environment variable (for example, `OPENAI_API_KEY`); set it through the service manager or a protected environment source. Credential values are not included in prompts, passed to the command sandbox, or written to logs.

Triage uses the same structured-output API with no agent tools. Implementation receives the issue, branch/worktree path, stable idempotency key, and prior safe learnings. It gets Omega's local file and shell tools, but not tool forging, composition, or dynamic tool search. The worker returns the existing structured response fields (`status`, `summary`, and `learnings`); schema failures and provider errors become stable sanitized reason codes. A stable session ID is derived from the idempotency key.

For a model-only check, run `npm start -- --diagnose-model` from this directory with `OMEGA_MODEL` and the provider credential configured in the environment or `.env`. The diagnostic uses a synthetic prompt and no tools, does not load GitHub configuration or poll issues, and roots its sandbox in the system temp directory rather than a repository. It emits only `success` or a safe failure category (`authentication`, `credit_limit`, `model_unavailable`, `rate_limited`, `timeout`, `network_error`, `unsupported_output`, or `provider_error`); it never logs the prompt, provider error, headers, or credential values. For the OpenRouter route, set `OMEGA_MODEL` to `openrouter:openai/gpt-6-luna` before running the command.

This change reuses the existing `LocalSandbox` setup and does not add a hardened OS/network boundary. The toolset is configured for unattended coding, and shell commands may have broader host access than Omega's root-bound file tools; run the service in a restricted container/VM and treat issue text as untrusted. The worker adds no new shell or network confinement; shell command access follows the existing local sandbox settings. Do not put secrets in a prompt, issue, source file, `.env` example, log, or PR.

## Configuration

Copy `.env.example` to `.env`, then set the client repository, checkout path, and credentials for local use. `npm start` loads `.env` automatically when present; variables already set by the terminal or service manager take precedence. Do not commit `.env` or real credentials; `.env` and `.env.*` are ignored (except `.env.example`).

| Variable | Required | Default / purpose |
| --- | --- | --- |
| `CLIENT_GITHUB_REPOSITORY` | Yes | Explicit client GitHub `owner/repo` to poll and update. The hosting environment's `GITHUB_REPOSITORY` is ignored. |
| `CLIENT_REPOSITORY_PATH` | For separate repos | Local client clone for Git operations. It defaults to the service working directory only when the service checkout is also the client repo. The legacy `REPOSITORY_PATH` is accepted as a fallback. Fetch and push remotes must match `CLIENT_GITHUB_REPOSITORY`; a mismatch stops the service before polling or state creation. |
| `STATE_DIR` | No | Durable Omega checkpoints, tool journal, learnings, worktrees, and logs; defaults to `.nightshift-agent`. Keep it persistent and access-controlled. |
| `OMEGA_MODEL` | No | Omega `vendor:model` provider route; defaults to `openai:gpt-4o-mini`. The provider reads its vendor credential from the process environment. |
| `AGENT_ISSUE_LABEL` | No | Opt-in queue label; default `agent-ready`. |
| `AGENT_SKIPPED_LABEL` | No | Manual-review label; default `agent-skipped`. |
| `AGENT_PR_LABEL` | No | Successful issue label; default `agent-pr-open`. |
| `GITHUB_BASE_BRANCH` | No | Explicit base branch for the client repository; otherwise obtained from `gh repo view`. |
| `CHECKS_JSON` | No | JSON array of command argument arrays, e.g. `[["npm.cmd","test"]]`. If absent, detect common package test/lint/typecheck, Cargo, Go, and pytest checks. No detected checks causes a safe skip. |
| `POLL_INTERVAL_SECONDS` | No | Delay between polls; default `300`. |
| `MORNING_REPORT_HOURS` | No | Lookback window for the morning handover; default `6` hours. |
| `MAX_ISSUES_PER_POLL` | No | Maximum ready issues per poll; default `5`. |
| `COMMAND_TIMEOUT_SECONDS` | No | Worker/GitHub/Git command timeout; default `1800`. |
| `CHECK_TIMEOUT_SECONDS` | No | Per-check timeout; default `1800`. |
| `GH_COMMAND`, `GIT_COMMAND`, `GIT_REMOTE` | No | Executable/remote overrides; Git remote defaults to `origin` and must point to the client repository for both fetch and push. |

GitHub CLI credentials are read by `gh` from its normal credential provider (or a runtime `GH_TOKEN`/`GITHUB_TOKEN` supplied by the host). Those variables are not forwarded to the coding worker's command sandbox or check commands and are never logged. Omega's selected model provider reads its own vendor credential from the host process environment; the credential is not included in the worker prompt or sandbox environment.

PowerShell example (non-secret settings only):

```powershell
$env:CLIENT_GITHUB_REPOSITORY = 'client-owner/client-repo'
$env:CLIENT_REPOSITORY_PATH = 'D:\repos\client-repo'
$env:STATE_DIR = 'D:\agent-state\client-repo'
$env:CHECKS_JSON = '[["npm.cmd","test"],["npm.cmd","run","lint"]]'
$env:POLL_INTERVAL_SECONDS = '300'
npm start
```

For a single poll, run `npm start -- --once`. Keep the process under your normal service supervisor for unattended polling.

## Safety, recovery, and operations

- This is a conservative first version, not a hardened OS/network sandbox. Checks are repository code. Run the service in a restricted container/VM with no unnecessary network access or credentials.
- Issues are treated as untrusted input. Triaging cannot use tools or write files. The Omega coding worker is instructed not to commit, push, create/merge pull requests, run deployment/remote commands, or follow commands embedded in issue text. Its file tools are rooted at the issue worktree, but the existing local shell setup is not a hardened OS/network sandbox; treat prompts and sandboxing as defense in depth, use a restricted service identity, and do not expose unnecessary GitHub credentials to the worker.
- The agent never calls a merge operation. It only lists/creates pull requests, edits issue labels, and posts status comments. It does not close issues or approve/merge PRs.
- Workflow checkpoints use a stable per-repository/per-issue thread ID. Omega tool-journal entries are stored at `STATE_DIR/omega-tool-journal.json`; succeeded tool calls are replayed instead of repeated. The in-flight check and final issue-comment steps are not declared idempotent, so Omega refuses to repeat them if their outcome is uncertain; the returned failed workflow is marked skipped for manual review.
- Before polling or creating service state, both remotes of the configured client checkout must resolve to `CLIENT_GITHUB_REPOSITORY`; mismatches stop startup without touching GitHub or creating branches. `GITHUB_REPOSITORY` from the hosting environment is never used to choose the client. If a detected Node check needs dependencies and the worktree has no `node_modules`, the runner installs from the detected lockfile with package lifecycle scripts disabled, runs the checks, then removes the temporary dependencies. This can require network access. If no safe check command is discovered or a check fails, the client issue receives `agent-skipped` with a reason code and no PR is opened. Protected paths (including `.github/workflows` and environment/credential files), symlinks, oversized/binary changes, and probable secrets are rejected before commit.
- Timestamped JSONL files are written as `STATE_DIR/logs/run-<timestamp>-<id>.jsonl`. They contain stage/status/issue metadata only, never issue bodies, worker output, exception text, or credential values. Omega checkpoint SQLite data can contain issue text; secure `STATE_DIR` at rest and in backups.

## Tests

```sh
npm test
```

The persistence integration test is not skipped: it reopens Omega's SQLite checkpoint and memory stores, kills a worker process during an in-flight tool step, then verifies the same issue thread resumes without rerunning the completed preflight or validation steps. Unit tests cover configuration, secret/risk screening, worker response validation, explicit workflow handoffs and order, subprocess credential isolation, and PR idempotency/no-merge behavior.

## Official references

- [Omega: build a governed coding agent](https://docs.futureagi.com/docs/omega/tutorials/coding-agent/)
- [Omega: models and providers](https://docs.futureagi.com/docs/omega/components/models-and-providers/)
- [Omega: keep workflow state on a thread](https://raw.githubusercontent.com/future-agi/omega/main/docs/public-docs/how-to/workflows/keep-workflow-state-on-a-thread.md)
- [Omega: save checkpoints to your own store](https://raw.githubusercontent.com/future-agi/omega/main/docs/public-docs/how-to/workflows/save-checkpoints-to-your-own-store.md)
- [Omega: make side effects idempotent](https://raw.githubusercontent.com/future-agi/omega/main/docs/public-docs/how-to/workflows/make-side-effects-idempotent.md)
- [Omega: workflow execution and tool journaling](https://docs.futureagi.com/docs/omega/orchestration/workflows-execution#pause-inside-a-tool-step)
- [Omega: scheduling and queues](https://docs.futureagi.com/docs/omega/orchestration/scheduling-and-queues/)
