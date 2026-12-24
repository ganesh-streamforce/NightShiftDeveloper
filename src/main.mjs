import { mkdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import { createOmega, createWorkflowCheckpointer, defineWorkflow, FileOmegaDurableTaskJournalStore, inputStep, outputStep, setDefaultToolJournal, tool, toolStep, workflowEdge, SqliteWorkflowRunStore } from "@future-agi/omega-core";
import { ConfigurationError, loadConfig } from "./config.mjs";
import { createGit } from "./git.mjs";
import { createGitHub } from "./github.mjs";
import { createLearningMemory } from "./memory.mjs";
import { createRunLogger } from "./logging.mjs";
import { safeIssueForWorkflow } from "./safety.mjs";
import { createIssueHandlers, createIssueWorkflow } from "./workflow.mjs";
import { runOmegaModelDiagnostic } from "./worker.mjs";

const delay = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
const safeReasonCode = (error) => typeof error?.code === "string" && /^[a-z0-9_]{1,64}$/.test(error.code)
  ? error.code
  : "external_or_workflow_error";
const repositoryKey = (repository) => createHash("sha256").update(repository).digest("hex").slice(0, 16);

async function runService({ once }) {
  const config = loadConfig();
  await mkdir(config.stateDir, { recursive: true, mode: 0o700 });
  const logger = await createRunLogger(config.logsDir);
  const github = createGitHub(config);
  const git = createGit(config);
  const memory = await createLearningMemory(config.memoryPath, config.repository);
  const store = await SqliteWorkflowRunStore.open(config.runStorePath);
  const checkpointer = createWorkflowCheckpointer({ store, maxCheckpoints: 50 });
  const threadPrefix = repositoryKey(config.repository);
  const toolJournal = {
    store: new FileOmegaDurableTaskJournalStore(path.join(config.stateDir, "omega-tool-journal.json")),
    runId: `nightshift-${threadPrefix}`
  };
  setDefaultToolJournal(toolJournal);
  const runId = logger.file.split(/[\\/]/).at(-1);
  const handlers = createIssueHandlers({ config, git, github, memory, logger, runId });
  const workflow = createIssueWorkflow({ defineWorkflow, inputStep, outputStep, tool, toolStep, workflowEdge }, handlers);
  const app = createOmega({ tools: workflow.tools });

  await logger.write("service_started", { repository: config.repository, once });
  try {
    do {
      try {
        const issues = await github.listReadyIssues();
        await logger.write("poll_completed", { issue_count: issues.length });
        for (const rawIssue of issues) {
          const screened = safeIssueForWorkflow(rawIssue);
          if (!screened.ok) {
            await github.markSkipped(rawIssue.number, screened.reasonCode);
            await logger.write("issue_skipped", { issue_number: rawIssue.number, reason_code: screened.reasonCode });
            continue;
          }
          const issue = screened.issue;
          const branch = git.branchFor(issue.number);
          const existingPr = await github.findPullRequest(branch);
          if (existingPr) {
            if (existingPr.state === "OPEN") {
              await github.markPullRequestOpened(issue.number, existingPr.url);
              await logger.write("pull_request_reconciled", { issue_number: issue.number, pull_request_url: existingPr.url });
            } else {
              await github.markSkipped(issue.number, "existing_closed_pull_request");
              await logger.write("issue_skipped", { issue_number: issue.number, reason_code: "existing_closed_pull_request" });
            }
            continue;
          }
          const priorLearnings = await memory.recall(issue);
          const threadId = `nightshift-${threadPrefix}-issue-${issue.number}`;
          await logger.write("issue_started", { issue_number: issue.number, thread_id: threadId });
          const result = await app.runWorkflow(workflow.workflow, {
            issueJson: JSON.stringify(issue),
            priorLearningsJson: JSON.stringify(priorLearnings)
          }, { threadId, checkpointer });
          if (result.status === "failed") {
            await github.markSkipped(issue.number, "workflow_failed");
            await logger.write("issue_skipped", { issue_number: issue.number, reason_code: "workflow_failed" });
          }
          await logger.write("issue_workflow_finished", {
            issue_number: issue.number,
            thread_id: threadId,
            status: result.status || "unknown",
            ...(result.status === "failed" ? { reason_code: "workflow_failed" } : {})
          });
        }
      } catch (error) {
        await logger.write("poll_failed", { reason_code: safeReasonCode(error) });
      }
      if (once) break;
      await delay(config.pollIntervalMs);
    } while (true);
  } finally {
    await logger.write("service_stopped", {});
    memory.close();
    store.close();
  }
}

const args = process.argv.slice(2);
const usage = `Usage: node src/main.mjs [options]

By default, poll for ready GitHub issues continuously.

Options:
  --once             Poll once, then exit
  --diagnose-model   Check the configured Omega model provider
  -h, --help         Show this help message
`;

if (args.includes("--help") || args.includes("-h")) {
  process.stdout.write(usage);
} else if (args.includes("--diagnose-model")) {
  const diagnosticCategories = new Set([
    "authentication", "credit_limit", "model_unavailable", "rate_limited", "timeout", "network_error", "unsupported_output", "provider_error"
  ]);
  const report = (result) => {
    const category = result?.ok
      ? "success"
      : diagnosticCategories.has(result?.category) ? result.category : "provider_error";
    process.stdout.write(`Omega model diagnostic: ${category}\n`);
    if (category !== "success") process.exitCode = 1;
  };
  runOmegaModelDiagnostic().then(report).catch(() => report({ ok: false, category: "provider_error" }));
} else {
  runService({ once: args.includes("--once") }).catch((error) => {
    if (error instanceof ConfigurationError) {
      process.stderr.write(`Configuration error: ${error.message}\n`);
    } else {
      process.stderr.write("NightShift agent stopped during startup. Verify local Omega storage, the GitHub CLI, the Omega model provider, and Git setup; raw diagnostics are withheld.\n");
    }
    process.exitCode = 1;
  });
}
