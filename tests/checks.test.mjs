import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { access, mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { reviewChanges, detectChecks, runChecks } from "../src/checks.mjs";
import { runCommand } from "../src/process.mjs";

async function createCommittedRepository() {
  const directory = await mkdtemp(path.join(os.tmpdir(), "nightshift-checks-test-"));
  await runCommand("git", ["init"], { cwd: directory });
  await runCommand("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--allow-empty", "-m", "initial"], { cwd: directory });
  return directory;
}

test("change review blocks secret-bearing and protected-path changes", async () => {
  const directory = await createCommittedRepository();
  try {
    await writeFile(path.join(directory, "source.js"), 'const token = "ghp_abcdefghijklmnopqrstuvwxyz123456";');
    assert.deepEqual(await reviewChanges("git", directory), {
      status: "skipped",
      reasonCode: "possible_secret_or_binary"
    });

    await rm(path.join(directory, "source.js"));
    await mkdir(path.join(directory, ".github", "workflows"), { recursive: true });
    await writeFile(path.join(directory, ".github", "workflows", "release.yml"), "name: release\n");
    assert.deepEqual(await reviewChanges("git", directory), {
      status: "skipped",
      reasonCode: "protected_path_changed"
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("an explicitly empty check allowlist does not run arbitrary commands", async () => {
  assert.deepEqual(await detectChecks(os.tmpdir(), []), []);
});

test("runChecks installs locked npm dependencies in the client worktree and removes them afterward", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "nightshift-check-deps-test-"));
  const stateDir = path.join(directory, "state");
  const calls = [];
  try {
    await writeFile(path.join(directory, "package.json"), JSON.stringify({ scripts: { lint: "eslint ." } }));
    await writeFile(path.join(directory, "package-lock.json"), JSON.stringify({ lockfileVersion: 3, packages: {} }));

    const result = await runChecks({ checks: null, stateDir, checkTimeoutMs: 1000 }, directory, async (command, args) => {
      calls.push([command, args]);
      if (args[0] === "ci") await mkdir(path.join(directory, "node_modules"));
    });

    const manager = process.platform === "win32" ? "npm.cmd" : "npm";
    assert.deepEqual(result, { status: "passed", checkCount: 1 });
    assert.deepEqual(calls, [
      [manager, ["ci", "--ignore-scripts", "--no-audit", "--no-fund"]],
      [manager, ["run", "lint"]]
    ]);
    await assert.rejects(access(path.join(directory, "node_modules")), { code: "ENOENT" });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
