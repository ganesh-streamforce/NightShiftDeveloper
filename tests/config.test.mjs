import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { loadConfig } from "../src/config.mjs";

const baseEnv = {
  CLIENT_GITHUB_REPOSITORY: "sample/project",
  CHECKS_JSON: "[[\"node\",\"--test\"]]"
};

test("client repository is explicit and hosting repository environment is ignored", () => {
  assert.throws(() => loadConfig({ GITHUB_REPOSITORY: "hosting/service" }), /CLIENT_GITHUB_REPOSITORY/);
  assert.throws(() => loadConfig({ ...baseEnv, CLIENT_GITHUB_REPOSITORY: "" }), /CLIENT_GITHUB_REPOSITORY/);
  const config = loadConfig({ ...baseEnv, GITHUB_REPOSITORY: "hosting/service" });
  assert.equal(config.repository, "sample/project");
  assert.match(config.runStorePath, /omega-workflows\.sqlite$/);
});

test("service state can stay in the hosting checkout while Git uses the client checkout", () => {
  const hostPath = path.join(os.tmpdir(), "nightshift-hosting-checkout");
  const clientPath = path.join(os.tmpdir(), "nightshift-client-checkout");
  const config = loadConfig({ ...baseEnv, CLIENT_REPOSITORY_PATH: clientPath }, hostPath);
  assert.equal(config.repositoryPath, path.resolve(clientPath));
  assert.equal(config.stateDir, path.resolve(hostPath, ".nightshift-agent"));
});

test("worktree storage is namespaced by client repository", () => {
  const hostPath = path.join(os.tmpdir(), "nightshift-hosting-checkout");
  const stateDir = path.join(hostPath, "shared-state");
  const first = loadConfig({ ...baseEnv, STATE_DIR: stateDir }, hostPath);
  const second = loadConfig({ ...baseEnv, CLIENT_GITHUB_REPOSITORY: "another/store", STATE_DIR: stateDir }, hostPath);
  assert.notEqual(first.worktreesDir, second.worktreesDir);
  assert.match(first.worktreesDir, /sample-project-[a-f0-9]{12}$/);
});

test("config parses explicit checks and uses safe defaults", () => {
  const config = loadConfig(baseEnv, "C:/work/project");
  assert.equal(config.repository, "sample/project");
  assert.deepEqual(config.checks, [["node", "--test"]]);
  assert.equal(config.queueLabel, "agent-ready");
  assert.equal(config.morningReportHours, 6);
  assert.match(config.reportsDir, /reports$/);
  assert.equal(config.pollIntervalMs, 300_000);
  assert.equal(config.githubBaseBranch, null);
});

test("morning report lookback can be configured as a positive integer", () => {
  assert.equal(loadConfig({ ...baseEnv, MORNING_REPORT_HOURS: "8" }).morningReportHours, 8);
  assert.throws(() => loadConfig({ ...baseEnv, MORNING_REPORT_HOURS: "0" }), /MORNING_REPORT_HOURS/);
});

test("config refuses malformed commands instead of invoking a shell string", () => {
  assert.throws(() => loadConfig({ ...baseEnv, CHECKS_JSON: "npm test && echo unsafe" }), /valid JSON/);
  assert.throws(() => loadConfig({ ...baseEnv, CHECKS_JSON: "[\"npm test\"]" }), /argument arrays/);
});
