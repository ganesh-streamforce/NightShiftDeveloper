import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { once as onceEvent } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import * as core from "@future-agi/omega-core";
import * as memory from "@future-agi/omega-memory";
test("Omega workflow state and durable memory survive reopening their stores", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "omega-agent-test-"));
  const databasePath = path.join(directory, "runs.sqlite");
  const memoryPath = path.join(directory, "memory.json");
  const threadId = "nightshift-test-issue-17";
  let runStore;
  let memoryStore;
  try {
    const workflow = core.defineWorkflow({
      id: "persistence-test",
      name: "Persistence test",
      steps: [core.inputStep(), core.outputStep("final", { inputFrom: "input.value" })]
    }).workflow;
    runStore = await core.SqliteWorkflowRunStore.open(databasePath);
    const checkpointer = core.createWorkflowCheckpointer({ store: runStore });
    const firstApp = core.createOmega();
    const firstRun = await firstApp.runWorkflow(workflow, { value: "saved" }, { threadId, checkpointer });
    assert.equal(firstRun.status, "succeeded");
    runStore.close();

    runStore = await core.SqliteWorkflowRunStore.open(databasePath);
    const reopenedCheckpointer = core.createWorkflowCheckpointer({ store: runStore });
    const restored = await core.createOmega().getWorkflowState(threadId, { checkpointer: reopenedCheckpointer });
    assert.ok(restored);
    assert.equal(restored.runId, firstRun.id);
    runStore.close();
    runStore = null;

    memoryStore = await core.SqliteMemoryStore.open(memoryPath, { lexical: true });
    await memoryStore.put(memory.createMemoryRecord({
      content: "Regression tests in this repository use the built-in test runner",
      scope: "user",
      ownerId: "nightshift-agent-test",
      tags: ["test"],
      importance: 0.4
    }));
    memoryStore.close();
    memoryStore = await core.SqliteMemoryStore.open(memoryPath, { lexical: true });
    const results = await memoryStore.search({
      text: "repository regression tests",
      scopes: ["user"],
      ownerId: "nightshift-agent-test",
      limit: 1
    });
    assert.equal(results[0]?.record.content, "Regression tests in this repository use the built-in test runner");
  } finally {
    runStore?.close();
    memoryStore?.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("Omega resumes a crashed issue thread without repeating completed tool steps", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "omega-resume-test-"));
  const databasePath = path.join(directory, "runs.sqlite");
  const journalPath = path.join(directory, "tool-journal.json");
  const callsPath = path.join(directory, "calls.txt");
  const threadId = "nightshift-test-issue-18";
  const workerPath = fileURLToPath(new URL("./helpers/omega-persistence-worker.mjs", import.meta.url));
  const workerArgs = [databasePath, journalPath, callsPath];
  let crashedWorker;
  try {
    crashedWorker = spawn(process.execPath, [workerPath, ...workerArgs, "crash", threadId], {
      stdio: ["ignore", "pipe", "ignore"]
    });
    crashedWorker.stdout.setEncoding("utf8");
    let stdout = "";
    const closed = onceEvent(crashedWorker, "close");
    const started = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("coding tool did not start before the test timeout")), 10_000);
      crashedWorker.stdout.on("data", (chunk) => {
        stdout += chunk;
        if (stdout.includes("coding-started")) {
          clearTimeout(timeout);
          resolve();
        }
      });
      crashedWorker.once("error", (error) => {
        clearTimeout(timeout);
        reject(error);
      });
      crashedWorker.once("close", (code) => {
        if (!stdout.includes("coding-started")) {
          clearTimeout(timeout);
          reject(new Error(`worker exited before interruption point (${code})`));
        }
      });
    });
    await started;
    crashedWorker.kill("SIGKILL");
    await closed;
    crashedWorker = null;

    const resumedWorker = spawn(process.execPath, [workerPath, ...workerArgs, "resume", threadId], {
      stdio: ["ignore", "pipe", "ignore"]
    });
    resumedWorker.stdout.setEncoding("utf8");
    let resumedOutput = "";
    resumedWorker.stdout.on("data", (chunk) => { resumedOutput += chunk; });
    const [exitCode] = await onceEvent(resumedWorker, "close");
    assert.equal(exitCode, 0);
    assert.match(resumedOutput, /"status":"succeeded"/);

    const calls = (await readFile(callsPath, "utf8")).trim().split("\n");
    assert.equal(calls.filter((call) => call === "preflight").length, 1);
    assert.equal(calls.filter((call) => call === "coding").length, 2, JSON.stringify({ calls, resumedOutput }));
    assert.equal(calls.filter((call) => call === "validation").length, 1);
  } finally {
    if (crashedWorker && crashedWorker.exitCode === null) crashedWorker.kill("SIGKILL");
    await rm(directory, { recursive: true, force: true });
  }
});
