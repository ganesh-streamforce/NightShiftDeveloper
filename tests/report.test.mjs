import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { generateMorningReport, renderMorningReport } from "../src/report.mjs";

const now = new Date("2026-12-24T12:00:00.000Z");

function reportEvents() {
  return [
    { timestamp: "2026-12-24T06:00:00.000Z", event: "service_started", run_id: "run-1", client_repository: "example/store" },
    { timestamp: "2026-12-24T07:00:00.000Z", event: "poll_completed", run_id: "run-1", issue_count: 1 },
    { timestamp: "2026-12-24T07:01:00.000Z", event: "issue_started", run_id: "run-1", issue_number: 7, issue_title: "Create [responsive] login page" },
    { timestamp: "2026-12-24T07:10:00.000Z", event: "stage_finished", run_id: "run-1", issue_number: 7, stage: "checks", status: "passed" },
    { timestamp: "2026-12-24T07:12:00.000Z", event: "pull_request_opened", run_id: "run-1", issue_number: 7, issue_title: "Create [responsive] login page", pull_request_url: "https://github.com/example/store/pull/18", summary: "Built a responsive login form." },
    { timestamp: "2026-12-24T08:00:00.000Z", event: "issue_skipped", run_id: "run-1", issue_number: 8, reason_code: "checks_failed", issue_body: "This private body must never appear in a report." },
    { timestamp: "2026-12-24T08:05:00.000Z", event: "poll_failed", run_id: "run-1", reason_code: "network_error" },
    { timestamp: "2026-12-24T12:00:00.000Z", event: "service_stopped", run_id: "run-1" }
  ].map((event) => ({ ...event, _time: Date.parse(event.timestamp) }));
}

test("morning report gives a factual handover with PRs, blockers, gaps, and uptime", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "nightshift-report-test-"));
  const logsDir = path.join(directory, "logs");
  const reportsDir = path.join(directory, "reports");
  try {
    await mkdir(logsDir);
    await writeFile(path.join(logsDir, "run-1.jsonl"), reportEvents().map(({ _time, ...event }) => JSON.stringify(event)).join("\n"));
    const result = await generateMorningReport({ logsDir, reportsDir, repository: "example/store", now, lookbackHours: 6 });
    const saved = await readFile(result.file, "utf8");

    assert.equal(result.stats.polls, 1);
    assert.equal(result.stats.opened, 1);
    assert.equal(result.stats.skipped, 1);
    assert.equal(result.stats.pollFailures, 1);
    assert.equal(result.stats.uptimeMs, 6 * 60 * 60 * 1000);
    assert.match(saved, /What went well/);
    assert.match(saved, /Review pull request/);
    assert.match(saved, /automated checks passed/);
    assert.match(saved, /https:\/\/github\.com\/example\/store\/pull\/18/);
    assert.match(saved, /checks_failed/);
    assert.match(saved, /network_error/);
    assert.match(saved, /SonarQube quality gate: not reported by this run/);
    assert.doesNotMatch(saved, /This private body must never appear/);
    assert.equal(saved, result.markdown);
    await access(reportsDir);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("morning report preserves an opened PR when final workflow bookkeeping fails", () => {
  const events = [
    { event: "issue_started", issue_number: 9, issue_title: "Fix login links", _time: now.getTime() - 5000 },
    { event: "stage_finished", issue_number: 9, stage: "checks", status: "passed", _time: now.getTime() - 4000 },
    { event: "stage_finished", issue_number: 9, stage: "pull_request", status: "opened", pull_request_url: "https://github.com/example/store/pull/19", _time: now.getTime() - 3000 },
    { event: "issue_skipped", issue_number: 9, reason_code: "workflow_failed", _time: now.getTime() - 2000 },
    { event: "issue_workflow_finished", issue_number: 9, status: "failed", reason_code: "workflow_failed", _time: now.getTime() - 1000 }
  ];
  const result = renderMorningReport({ repository: "example/store", events, now, lookbackHours: 6 });

  assert.equal(result.stats.opened, 1);
  assert.equal(result.stats.skipped, 0);
  assert.equal(result.stats.failed, 1);
  assert.match(result.markdown, /https:\/\/github\.com\/example\/store\/pull\/19/);
  assert.match(result.markdown, /final workflow bookkeeping failed/);
});

test("morning report states clearly when the ready queue was empty", () => {
  const events = [
    { event: "poll_completed", issue_count: 0, _time: now.getTime() - 1 },
    { event: "service_started", run_id: "empty-run", _time: now.getTime() - 1000 },
    { event: "service_stopped", run_id: "empty-run", _time: now.getTime() }
  ];
  const result = renderMorningReport({ repository: "example/store", events, now, lookbackHours: 6 });
  assert.match(result.markdown, /without finding ready issues/);
  assert.match(result.markdown, /unlabeled issues are intentionally out of scope/);
});
