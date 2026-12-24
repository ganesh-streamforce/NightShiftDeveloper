import test from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../src/config.mjs";

const baseEnv = {
  GITHUB_REPOSITORY: "sample/project",
  CHECKS_JSON: "[[\"node\",\"--test\"]]"
};

test("config requires a repository and initializes Omega workflow storage", () => {
  assert.throws(() => loadConfig({ ...baseEnv, GITHUB_REPOSITORY: "" }), /GITHUB_REPOSITORY/);
  const config = loadConfig(baseEnv);
  assert.equal(config.repository, "sample/project");
  assert.match(config.runStorePath, /omega-workflows\.sqlite$/);
});

test("config parses explicit checks and uses safe defaults", () => {
  const config = loadConfig(baseEnv, "C:/work/project");
  assert.equal(config.repository, "sample/project");
  assert.deepEqual(config.checks, [["node", "--test"]]);
  assert.equal(config.queueLabel, "agent-ready");
  assert.equal(config.pollIntervalMs, 300_000);
  assert.equal(config.githubBaseBranch, null);
});

test("config refuses malformed commands instead of invoking a shell string", () => {
  assert.throws(() => loadConfig({ ...baseEnv, CHECKS_JSON: "npm test && echo unsafe" }), /valid JSON/);
  assert.throws(() => loadConfig({ ...baseEnv, CHECKS_JSON: "[\"npm test\"]" }), /argument arrays/);
});
