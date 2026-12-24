import { createHash } from "node:crypto";
import path from "node:path";

export class ConfigurationError extends Error {
  constructor(message) {
    super(message);
    this.name = "ConfigurationError";
    this.code = "configuration_error";
  }
}

function parseJson(name, raw, fallback) {
  if (raw === undefined || raw === "") return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    throw new ConfigurationError(`${name} must be valid JSON`);
  }
}

function positiveInteger(name, value, fallback) {
  if (value === undefined || value === "") return fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new ConfigurationError(`${name} must be a positive integer`);
  }
  return parsed;
}

export function loadConfig(env = process.env, cwd = process.cwd()) {
  const repository = env.CLIENT_GITHUB_REPOSITORY?.trim();
  if (!repository || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) {
    throw new ConfigurationError("CLIENT_GITHUB_REPOSITORY must be owner/name");
  }

  const checks = parseJson("CHECKS_JSON", env.CHECKS_JSON, null);
  if (checks !== null && (!Array.isArray(checks) || checks.some((entry) =>
    !Array.isArray(entry) || entry.length === 0 || entry.some((part) => typeof part !== "string")
  ))) {
    throw new ConfigurationError("CHECKS_JSON must be an array of non-empty command argument arrays");
  }

  const repositoryPath = path.resolve(env.CLIENT_REPOSITORY_PATH || env.REPOSITORY_PATH || cwd);
  const stateDir = path.resolve(env.STATE_DIR || path.join(cwd, ".nightshift-agent"));
  const repositorySlug = repository.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const repositoryKey = createHash("sha256").update(repository.toLowerCase()).digest("hex").slice(0, 12);
  return {
    repository,
    repositoryPath,
    stateDir,
    worktreesDir: path.join(stateDir, "worktrees", `${repositorySlug}-${repositoryKey}`),
    runStorePath: path.join(stateDir, "omega-workflows.sqlite"),
    memoryPath: path.join(stateDir, "learnings.json"),
    logsDir: path.join(stateDir, "logs"),
    reportsDir: path.join(stateDir, "reports"),
    morningReportHours: positiveInteger("MORNING_REPORT_HOURS", env.MORNING_REPORT_HOURS, 6),
    queueLabel: env.AGENT_ISSUE_LABEL || "agent-ready",
    skippedLabel: env.AGENT_SKIPPED_LABEL || "agent-skipped",
    pullRequestLabel: env.AGENT_PR_LABEL || "agent-pr-open",
    checks,
    gitCommand: env.GIT_COMMAND || "git",
    gitRemote: env.GIT_REMOTE || "origin",
    ghCommand: env.GH_COMMAND || "gh",
    pollIntervalMs: positiveInteger("POLL_INTERVAL_SECONDS", env.POLL_INTERVAL_SECONDS, 300) * 1000,
    maxIssuesPerPoll: positiveInteger("MAX_ISSUES_PER_POLL", env.MAX_ISSUES_PER_POLL, 5),
    commandTimeoutMs: positiveInteger("COMMAND_TIMEOUT_SECONDS", env.COMMAND_TIMEOUT_SECONDS, 1800) * 1000,
    checkTimeoutMs: positiveInteger("CHECK_TIMEOUT_SECONDS", env.CHECK_TIMEOUT_SECONDS, 1800) * 1000,
    githubBaseBranch: env.GITHUB_BASE_BRANCH?.trim() || null
  };
}
