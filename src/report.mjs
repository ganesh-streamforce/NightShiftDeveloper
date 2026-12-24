import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { safeSummary } from "./safety.mjs";

const validIssueNumber = (value) => Number.isSafeInteger(Number(value)) && Number(value) > 0;
const safeReason = (value) => typeof value === "string" && /^[a-z0-9_]{1,64}$/.test(value) ? value : "unspecified";
const markdownText = (value, limit = 240) => {
  const text = safeSummary(value, limit).replace(/\s+/g, " ");
  return text ? text.replace(/[\\`*_{}\[\]()#+.!|<>]/g, "\\$&") : "Title withheld by safety filter";
};
const issueLink = (repository, number) => `https://github.com/${repository}/issues/${number}`;
const validPullRequestUrl = (value) => typeof value === "string"
  && /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pull\/\d+$/.test(value);

function timestamp(value) {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function formatTimestamp(value) {
  return new Date(value).toISOString().slice(0, 16).replace("T", " ") + " UTC";
}

function formatDuration(milliseconds) {
  const totalMinutes = Math.max(0, Math.floor(milliseconds / 60_000));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (totalMinutes === 0) return `${Math.floor(Math.max(0, milliseconds) / 1000)}s`;
  return hours ? `${hours}h ${String(minutes).padStart(2, "0")}m` : `${minutes}m`;
}

async function readEvents(logsDir, endTime, repository) {
  let names;
  try {
    names = await readdir(logsDir);
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }

  const events = [];
  for (const name of names.filter((entry) => entry.endsWith(".jsonl")).sort()) {
    let contents;
    try {
      contents = await readFile(path.join(logsDir, name), "utf8");
    } catch {
      continue;
    }
    const fileEvents = [];
    for (const line of contents.split(/\r?\n/)) {
      if (!line) continue;
      try {
        const event = JSON.parse(line);
        const time = timestamp(event.timestamp);
        if (time !== null && time <= endTime && typeof event.event === "string") fileEvents.push({ ...event, _time: time });
      } catch {}
    }
    const started = fileEvents.find((event) => event.event === "service_started");
    const loggedRepository = started?.client_repository || started?.repository;
    if (typeof loggedRepository === "string" && loggedRepository.toLowerCase() === repository.toLowerCase()) {
      events.push(...fileEvents);
    }
  }
  return events.sort((left, right) => left._time - right._time);
}

function serviceUptime(events, startTime, endTime) {
  const runs = new Map();
  for (const event of events) {
    if (!event.run_id || !["service_started", "service_stopped"].includes(event.event)) continue;
    const run = runs.get(event.run_id) || {};
    if (event.event === "service_started") run.started = Math.min(run.started ?? Infinity, event._time);
    else run.stopped = Math.max(run.stopped ?? -Infinity, event._time);
    runs.set(event.run_id, run);
  }

  const intervals = [...runs.values()]
    .filter((run) => Number.isFinite(run.started))
    .map((run) => [Math.max(startTime, run.started), Math.min(endTime, run.stopped ?? endTime)])
    .filter(([start, end]) => end > start)
    .sort((left, right) => left[0] - right[0]);
  let uptime = 0;
  let intervalStart = null;
  let intervalEnd = null;
  for (const [start, end] of intervals) {
    if (intervalStart === null) {
      intervalStart = start;
      intervalEnd = end;
    } else if (start <= intervalEnd) {
      intervalEnd = Math.max(intervalEnd, end);
    } else {
      uptime += intervalEnd - intervalStart;
      intervalStart = start;
      intervalEnd = end;
    }
  }
  if (intervalStart !== null) uptime += intervalEnd - intervalStart;
  return { uptime, starts: intervals.length };
}

function collectIssues(events) {
  const issues = new Map();
  const getIssue = (event) => {
    if (!validIssueNumber(event.issue_number)) return null;
    const number = Number(event.issue_number);
    const issue = issues.get(number) || { number, title: "", stages: {}, outcome: "incomplete", prOpened: false, workflowFailed: false, wasSkipped: false };
    if (typeof event.issue_title === "string" && event.issue_title) issue.title = event.issue_title;
    issues.set(number, issue);
    return issue;
  };

  for (const event of events) {
    const issue = getIssue(event);
    if (!issue) continue;
    if (event.event === "stage_finished" && typeof event.stage === "string") {
      issue.stages[event.stage] = { status: String(event.status || "unknown"), reason: safeReason(event.reason_code) };
      if (event.stage === "finish") {
        if (event.status === "opened") {
          issue.prOpened = true;
          issue.outcome = "open_pr";
          if (validPullRequestUrl(event.pull_request_url)) issue.pullRequestUrl = event.pull_request_url;
          if (typeof event.summary === "string") issue.summary = event.summary;
        } else if (event.status === "skipped") {
          issue.wasSkipped = true;
          if (!issue.prOpened && !issue.workflowFailed) issue.outcome = "skipped";
          issue.reason = safeReason(event.reason_code);
        }
      }
      if (event.stage === "pull_request" && event.status === "opened") {
        issue.prOpened = true;
        issue.outcome = "open_pr";
        if (validPullRequestUrl(event.pull_request_url)) issue.pullRequestUrl = event.pull_request_url;
        if (typeof event.summary === "string") issue.summary = event.summary;
      }
      if (event.stage === "checks" && event.status !== "passed") issue.reason = safeReason(event.reason_code);
    } else if (event.event === "issue_skipped") {
      issue.wasSkipped = true;
      if (!issue.prOpened && !issue.workflowFailed) issue.outcome = "skipped";
      issue.reason = safeReason(event.reason_code);
    } else if (event.event === "issue_workflow_finished" && event.status === "failed") {
      issue.workflowFailed = true;
      issue.outcome = "failed";
      issue.reason = safeReason(event.reason_code);
    } else if (["pull_request_opened", "pull_request_reconciled"].includes(event.event)) {
      issue.prOpened = true;
      issue.outcome = "open_pr";
      issue.pullRequestUrl = validPullRequestUrl(event.pull_request_url) ? event.pull_request_url : "";
      if (typeof event.summary === "string") issue.summary = event.summary;
    }
  }
  return [...issues.values()].sort((left, right) => left.number - right.number);
}

export function renderMorningReport({ repository, events, now = new Date(), lookbackHours = 6 }) {
  const endTime = now.getTime();
  const startTime = endTime - lookbackHours * 60 * 60 * 1000;
  const windowEvents = events.filter((event) => event._time >= startTime && event._time <= endTime);
  const polls = windowEvents.filter((event) => event.event === "poll_completed");
  const pollFailures = windowEvents.filter((event) => event.event === "poll_failed");
  const issues = collectIssues(windowEvents);
  const opened = issues.filter((issue) => issue.prOpened || issue.outcome === "open_pr");
  const skipped = issues.filter((issue) => issue.wasSkipped && !issue.prOpened && !issue.workflowFailed);
  const failed = issues.filter((issue) => issue.workflowFailed || issue.outcome === "failed");
  const incomplete = issues.filter((issue) => issue.outcome === "incomplete");
  const completedChecks = windowEvents.filter((event) => event.event === "stage_finished" && event.stage === "checks" && event.status === "passed").length;
  const sonarEvents = windowEvents.filter((event) => ["sonarqube_quality_gate", "sonar_quality_gate"].includes(event.event));
  const sonarStatus = sonarEvents.at(-1)?.status;
  const uptime = serviceUptime(events, startTime, endTime);
  const readyObservations = polls.reduce((total, event) => total + (Number.isSafeInteger(event.issue_count) ? event.issue_count : 0), 0);
  const failures = [...skipped, ...failed];
  const pollFailureReasons = [...new Set(pollFailures.map((event) => safeReason(event.reason_code)))];

  const issueLine = (issue) => {
    const label = issue.title
      ? `Issue #${issue.number} — ${markdownText(issue.title)}`
      : `Issue #${issue.number}`;
    return `[${label}](${issueLink(repository, issue.number)})`;
  };
  const lines = [
    `# Morning handover — ${markdownText(repository, 120)}`,
    "",
    `**Window:** ${formatTimestamp(startTime)} to ${formatTimestamp(endTime)} (last ${lookbackHours} hours)  `,
    `**Service uptime:** ${formatDuration(uptime.uptime)} across ${uptime.starts} service run${uptime.starts === 1 ? "" : "s"}  `,
    `**Activity:** ${polls.length} completed poll${polls.length === 1 ? "" : "s"}; ${readyObservations} ready-issue observation${readyObservations === 1 ? "" : "s"}; ${issues.length} unique issue${issues.length === 1 ? "" : "s"} touched  `,
    `**Outcome:** ${opened.length} pull request${opened.length === 1 ? "" : "s"} opened or reconciled; ${skipped.length} issue${skipped.length === 1 ? "" : "s"} skipped; ${failed.length} workflow failure${failed.length === 1 ? "" : "s"}  `,
    "",
    "## What went well"
  ];

  if (opened.length) {
    for (const issue of opened) {
      const pr = validPullRequestUrl(issue.pullRequestUrl)
        ? ` — [Review pull request](${issue.pullRequestUrl})`
        : " — a pull request was opened/reconciled; URL not present in the log";
      const checks = issue.stages.checks?.status === "passed" ? " — automated checks passed" : "";
      const workflowFailure = issue.workflowFailed ? ` — final workflow bookkeeping failed (${safeReason(issue.reason)})` : "";
      const summary = issue.summary ? ` — ${markdownText(issue.summary, 300)}` : "";
      lines.push(`- ${issueLine(issue)}${pr}${checks}${summary}${workflowFailure}`);
    }
  } else if (completedChecks) {
    lines.push(`- Automated checks passed for ${completedChecks} issue run${completedChecks === 1 ? "" : "s"}.`);
  } else if (polls.length && readyObservations === 0) {
    lines.push(`- The service completed ${polls.length} queue poll${polls.length === 1 ? "" : "s"} without finding ready issues.`);
  } else if (!polls.length && !issues.length) {
    lines.push("- No issue activity was recorded in this reporting window.");
  } else {
    lines.push("- No pull request or passed check was recorded in this window.");
  }

  lines.push("", "## What failed");
  if (failures.length || pollFailures.length) {
    for (const issue of failures) {
      const reason = safeReason(issue.reason || (issue.outcome === "failed" ? "workflow_failed" : "manual_review_required"));
      lines.push(`- ${issueLine(issue)} — ${issue.outcome === "failed" ? "workflow failed" : "skipped for review"} (${reason}).`);
    }
    for (const reason of pollFailureReasons) {
      const count = pollFailures.filter((event) => safeReason(event.reason_code) === reason).length;
      lines.push(`- ${count} poll failure${count === 1 ? "" : "s"}: ${reason}.`);
    }
  } else {
    lines.push("- No poll or issue-workflow failures were recorded.");
  }

  lines.push("", "## What might have been missed");
  if (readyObservations === 0 && polls.length) {
    lines.push("- No issues with the opt-in ready label were visible to the agent; unlabeled issues are intentionally out of scope.");
  } else if (incomplete.length) {
    lines.push(`- ${incomplete.length} issue workflow${incomplete.length === 1 ? " was" : "s were"} started without a recorded final outcome; check the run log and resume or review manually.`);
  } else {
    lines.push("- The report is based on sanitized run events; it does not include issue bodies or raw worker output.");
  }
  lines.push(`- SonarQube quality gate: ${sonarStatus ? markdownText(String(sonarStatus), 40) : "not reported by this run"}.`);

  lines.push("", "## What needs your attention");
  if (opened.length) {
    lines.push(`- Review ${opened.length} pull request${opened.length === 1 ? "" : "s"} created or reconciled in this window; verify its current GitHub state. This agent never merges PRs.`);
  }
  if (skipped.length) lines.push(`- Manually review ${skipped.length} skipped issue${skipped.length === 1 ? "" : "s"} before re-queuing any of them.`);
  if (failed.length || pollFailures.length) lines.push("- Investigate the failure reason codes above before relying on another unattended run.");
  if (incomplete.length) lines.push("- Inspect incomplete issue workflows and resume or mark them for manual review.");
  if (!opened.length && !skipped.length && !failed.length && !pollFailures.length && !incomplete.length) {
    lines.push("- No issue-specific follow-up was recorded.");
  }
  lines.push("", "_Generated from sanitized service logs. Review the linked PRs and issue threads for full context._");

  const stats = {
    polls: polls.length,
    readyObservations,
    issues: issues.length,
    opened: opened.length,
    skipped: skipped.length,
    failed: failed.length,
    incomplete: incomplete.length,
    pollFailures: pollFailures.length,
    completedChecks,
    uptimeMs: uptime.uptime
  };
  return { markdown: lines.join("\n"), stats };
}

export async function generateMorningReport({ logsDir, reportsDir, repository, now = new Date(), lookbackHours = 6 }) {
  const events = await readEvents(logsDir, now.getTime(), repository);
  const { markdown, stats } = renderMorningReport({ repository, events, now, lookbackHours });
  await mkdir(reportsDir, { recursive: true, mode: 0o700 });
  const fileName = `morning-report-${now.toISOString().replaceAll(":", "-")}.md`;
  const file = path.join(reportsDir, fileName);
  await writeFile(file, markdown, { encoding: "utf8", mode: 0o600 });
  return { file, markdown, stats };
}
