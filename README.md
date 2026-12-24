# NightShift Omega GitHub Issue Agent

A conservative, unattended GitHub issue-to-pull-request worker. It polls only open issues with an explicit opt-in label, screens them for unsafe requests, gives each accepted issue a stable Omega workflow thread, creates an isolated branch/worktree, uses an Omega-native coding worker for read-only triage and implementation, runs repository checks, pushes the branch, and opens or reuses a pull request. It never merges or closes a pull request.

## Runtime and Omega APIs

This standalone TypeScript project uses the published `@future-agi/omega-core` and `@future-agi/omega-memory` packages (currently locked at `1.9.0`), not a sibling Omega source checkout. The implementation uses documented Omega workflow steps and explicit `workflowEdge` links, `createWorkflowCheckpointer` with `SqliteWorkflowRunStore`, a persistent `FileOmegaDurableTaskJournalStore` for tool effects, and `SqliteMemoryStore` for screened learnings. The checkpoint and journal state live under `STATE_DIR`.

Each issue thread ID is stable for a repository/issue pair. Completed supersteps are checkpointed; Omega's tool journal replays completed tool results after restart. Read-only or explicitly idempotent effects may be repeated if interrupted in flight. Other interrupted effects fail closed; a workflow returned as failed is marked `agent-skipped` with the safe reason `workflow_failed`. The Omega coding-worker handoff is marked idempotent and receives a stable session ID; its structured-output API is documented below.

The workflow uses explicit role handoffs, not an `AgentSpec` multi-agent team: Omega runs the read-only triage tool step, hands accepted work to the Omega-native coding worker, then runs supervisor-owned review, checks, commit, push, and PR steps. The worker is instructed not to commit, push, or perform PR actions; only this application's supervisor steps implement push and PR creation, and the code has no merge action. This is the supported tool-step workflow pattern used here.

## Runtime behavior

1. Poll open issues with the configured ready label. Issues containing credential-like text or unsafe risk patterns are skipped before their content is checkpointed. The Omega worker must separately accept the read-only triage request.
2. Create or resume `autofix/issue-N` in a dedicated Git worktree. The Omega worker receives the issue, a stable idempotency key, prior safe learnings, and the worktree path.
3. Review changed paths and file contents. Refuse protected paths, symlinks, large/binary files, and probable secrets. Run configured or detected checks without GitHub token variables and with a reduced environment.
4. Commit only after review and passing checks, push the issue branch, then create or reuse the open PR for that branch. The code has no merge operation.
5. Record safe skips with reason codes and the skipped label. A returned failed workflow is marked for manual review; transient polling/worker failures are logged without raw error output and retried on the next poll if the issue remains opted in.

Omega's checkpoint database can contain issue text and workflow state. Its tool journal is a separate JSONL-backed Omega store. The learning store is SQLite and stores only screened, reusable learnings returned after a PR opens. None of these application files is encrypted by this app; put `STATE_DIR` on encrypted, access-controlled persistent storage and protect backups.

## Scheduling

Omega also documents durable-task schedules (`runDueOmegaDurableTaskSchedules`). This standalone app deliberately uses a simple long-running poll loop: the service owns a GitHub issue queue, already has a process supervisor, and supports a one-poll mode. Omega's schedule runner is not configured or claimed as active here. Keep `npm start` running under a service/container supervisor and set `POLL_INTERVAL_SECONDS`, or invoke `npm start -- --once` from an external scheduler for a single poll. Omega workflow checkpoints and the tool journal persist either way.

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

For a model-only check, run `node src/main.mjs --diagnose-model` from this directory with `OMEGA_MODEL` and the provider credential already configured in the environment. The diagnostic uses a synthetic prompt and no tools, does not load GitHub configuration or poll issues, and roots its sandbox in the system temp directory rather than a repository. It emits only `success` or a safe failure category (`authentication`, `credit_limit`, `model_unavailable`, `rate_limited`, `timeout`, `network_error`, `unsupported_output`, or `provider_error`); it never logs the prompt, provider error, headers, or credential values. For the OpenRouter route, set `OMEGA_MODEL` to `openrouter:openai/gpt-6-luna` before running the command.

This change reuses the existing `LocalSandbox` setup and does not add a hardened OS/network boundary. The toolset is configured for unattended coding, and shell commands may have broader host access than Omega's root-bound file tools; run the service in a restricted container/VM and treat issue text as untrusted. The worker adds no new shell or network confinement; shell command access follows the existing local sandbox settings. Do not put secrets in a prompt, issue, source file, `.env` example, log, or PR.

## Configuration

Set configuration in the process environment or service manager. Do not commit real credentials; `.env` and `.env.*` are ignored (except `.env.example`).

| Variable | Required | Default / purpose |
| --- | --- | --- |
| `GITHUB_REPOSITORY` | Yes | GitHub `owner/repo` to poll and update. |
| `REPOSITORY_PATH` | No | Local clone to use; defaults to the process working directory. |
| `STATE_DIR` | No | Durable Omega checkpoints, tool journal, learnings, worktrees, and logs; defaults to `.nightshift-agent`. Keep it persistent and access-controlled. |
| `OMEGA_MODEL` | No | Omega `vendor:model` provider route; defaults to `openai:gpt-4o-mini`. The provider reads its vendor credential from the process environment. |
| `AGENT_ISSUE_LABEL` | No | Opt-in queue label; default `agent-ready`. |
| `AGENT_SKIPPED_LABEL` | No | Manual-review label; default `agent-skipped`. |
| `AGENT_PR_LABEL` | No | Successful issue label; default `agent-pr-open`. |
| `GITHUB_BASE_BRANCH` | No | Explicit PR base; otherwise obtained from `gh repo view`. |
| `CHECKS_JSON` | No | JSON array of command argument arrays, e.g. `[["npm.cmd","test"]]`. If absent, detect common package test/lint/typecheck, Cargo, Go, and pytest checks. No detected checks causes a safe skip. |
| `POLL_INTERVAL_SECONDS` | No | Delay between polls; default `300`. |
| `MAX_ISSUES_PER_POLL` | No | Maximum ready issues per poll; default `5`. |
| `COMMAND_TIMEOUT_SECONDS` | No | Worker/GitHub/Git command timeout; default `1800`. |
| `CHECK_TIMEOUT_SECONDS` | No | Per-check timeout; default `1800`. |
| `GH_COMMAND`, `GIT_COMMAND`, `GIT_REMOTE` | No | Executable/remote overrides; defaults to `gh`, `git`, and `origin`. |

GitHub CLI credentials are read by `gh` from its normal credential provider (or a runtime `GH_TOKEN`/`GITHUB_TOKEN` supplied by the host). Those variables are not forwarded to the coding worker's command sandbox or check commands and are never logged. Omega's selected model provider reads its own vendor credential from the host process environment; the credential is not included in the worker prompt or sandbox environment.

PowerShell example (non-secret settings only):

```powershell
$env:GITHUB_REPOSITORY = 'owner/repo'
$env:REPOSITORY_PATH = 'D:\repos\project'
$env:STATE_DIR = 'D:\agent-state\project'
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
- If no safe check command is discovered or a check fails, the issue receives `agent-skipped` with a reason code and no PR is opened. Protected paths (including `.github/workflows` and environment/credential files), symlinks, oversized/binary changes, and probable secrets are rejected before commit.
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
