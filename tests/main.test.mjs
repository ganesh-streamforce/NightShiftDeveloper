import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import os from "node:os";
import path from "node:path";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("npm start loads the optional local .env file", async () => {
  const packageJson = JSON.parse(await readFile(path.join(projectRoot, "package.json"), "utf8"));
  assert.match(packageJson.scripts.start, /--env-file-if-exists=\.env/);
});

test("--morning-report prints a report from persisted logs without client Git access", async () => {
  const stateDir = await mkdtemp(path.join(os.tmpdir(), "nightshift-morning-cli-test-"));
  try {
    const logsDir = path.join(stateDir, "logs");
    await mkdir(logsDir);
    const time = new Date().toISOString();
    await writeFile(path.join(logsDir, "run.jsonl"), [
      { timestamp: time, event: "service_started", run_id: "report-cli-test", client_repository: "sample/project" },
      { timestamp: time, event: "poll_completed", run_id: "report-cli-test", issue_count: 0 },
      { timestamp: time, event: "service_stopped", run_id: "report-cli-test" }
    ].map((event) => JSON.stringify(event)).join("\n") + "\n");
    const env = {
      ...process.env,
      CLIENT_GITHUB_REPOSITORY: "sample/project",
      STATE_DIR: stateDir,
      MORNING_REPORT_HOURS: "6"
    };
    delete env.CLIENT_REPOSITORY_PATH;
    const result = spawnSync(process.execPath, ["src/main.mjs", "--morning-report"], {
      cwd: projectRoot,
      encoding: "utf8",
      env
    });

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /without finding ready issues/);
    assert.ok(result.stdout.includes(`Saved report: ${path.join("reports", "morning-report-")}`));
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});

for (const flag of ["--help", "-h"]) {
  test(`CLI ${flag} prints usage without requiring GitHub configuration`, () => {
    const env = { ...process.env };
    delete env.GITHUB_REPOSITORY;
    const result = spawnSync(process.execPath, ["src/main.mjs", flag], {
      cwd: projectRoot,
      encoding: "utf8",
      env
    });

    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.match(result.stdout, /Usage: npm start -- \[options\]/);
    assert.match(result.stdout, /npm start loads \.env when present; terminal variables take precedence/);
    assert.match(result.stdout, /--once\s+Poll once, then exit/);
    assert.match(result.stdout, /--diagnose-model\s+Check the configured Omega model provider/);
    assert.match(result.stdout, /--morning-report\s+Generate a report from recent sanitized run logs/);
  });
}
