import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { containsCredential, issueRiskCode, safeIssueForWorkflow } from "../src/safety.mjs";
import { createFullAccessAgentToolkit } from "@future-agi/omega-core";
import {
  classifyOmegaDiagnosticError,
  codingWorkerSandboxEnvironment,
  omegaModelFromEnvironment,
  runOmegaCodingWorker,
  runOmegaModelDiagnostic,
  validateImplementationResponse,
  validateTriageResponse
} from "../src/worker.mjs";

test("credential-like issues are refused before persistence or worker handoff", () => {
  const issue = { number: 1, title: "Fix auth", body: "Use API_KEY=very-secret-value-now" };
  assert.equal(containsCredential(issue.body), true);
  assert.deepEqual(safeIssueForWorkflow(issue), { ok: false, reasonCode: "issue_may_contain_secret" });
});

test("high-risk requests are marked for manual review", () => {
  assert.equal(issueRiskCode({ title: "Deploy to production", body: "" }), "unsafe_request_pattern");
  assert.equal(issueRiskCode({ title: "Fix a null pointer", body: "Add a regression test." }), null);
});

test("worker response parsing only trusts constrained result fields", () => {
  assert.deepEqual(validateTriageResponse({ decision: "skip", reason: "contains credential: abc" }), {
    decision: "skip",
    reasonCode: "worker_declined"
  });
  assert.throws(() => validateTriageResponse({ decision: "maybe" }), /decision/);
  assert.deepEqual(validateImplementationResponse({
    status: "complete",
    summary: "Fixed the edge case",
    learnings: ["The parser accepts empty strings", 42]
  }), {
    status: "complete",
    summary: "Fixed the edge case",
    learnings: ["The parser accepts empty strings"]
  });
});

test("Omega-native triage uses structured output and exposes no tools", async () => {
  const request = {
    mode: "triage",
    idempotencyKey: "sample/project#7:triage",
    instructions: "Read only. Decide whether this is safe.",
    issue: { number: 7, title: "Fix boundary case", body: "Handle empty input." },
    priorLearnings: []
  };
  let appOptions;
  let runInput;
  let sandboxEnvironment;
  let selectedModel;
  let disposed = false;
  const response = await runOmegaCodingWorker({ commandTimeoutMs: 1000 }, request, process.cwd(), {
    environment: {
      OMEGA_MODEL: "  openai:gpt-4.1-mini  ",
      OPENAI_API_KEY: "test-only-placeholder",
      GH_TOKEN: "test-only-placeholder"
    },
    providerFactory(model) {
      selectedModel = model;
      return { id: model };
    },
    toolkitFactory(options) {
      assert.deepEqual(options, {
        fullAccess: true,
        enableForge: false,
        enableCompose: false,
        enableToolSearch: false,
        defaultTimeoutMs: 1000
      });
      return createFullAccessAgentToolkit(options);
    },
    defineAgent(definition) { return definition; },
    appFactory(options) {
      appOptions = options;
      return {
        async runJson(prompt, runOptions) {
          runInput = { prompt, runOptions };
          return { value: { decision: "safe" } };
        }
      };
    },
    async sandboxFactory(root, env) {
      assert.equal(root, process.cwd());
      sandboxEnvironment = env;
      return { async dispose() { disposed = true; } };
    }
  });

  assert.deepEqual(response, { decision: "safe" });
  assert.equal(selectedModel, "openai:gpt-4.1-mini");
  assert.equal(appOptions.agents[0].model, "openai:gpt-4.1-mini");
  assert.deepEqual(appOptions.agents[0].tools, []);
  assert.equal(appOptions.agents[0].memory, false);
  assert.equal(runInput.runOptions.output.properties.decision.enum.includes("safe"), true);
  assert.equal(runInput.runOptions.maxRepairs, 0);
  assert.match(runInput.runOptions.sessionId, /^nightshift-/);
  assert.equal(runInput.runOptions.signal instanceof AbortSignal, true);
  assert.match(runInput.prompt, /untrusted data/);
  assert.match(runInput.prompt, /Handle empty input/);
  assert.equal(sandboxEnvironment.OPENAI_API_KEY, undefined);
  assert.equal(sandboxEnvironment.GH_TOKEN, undefined);
  assert.deepEqual(sandboxEnvironment, {});
  assert.equal(disposed, true);
});

test("implementation receives the existing issue context and only Omega coding tools", async () => {
  const request = {
    mode: "implement",
    idempotencyKey: "sample/project#7:implement",
    instructions: "Implement the accepted issue.",
    issue: { number: 7, title: "Fix boundary case", body: "Handle empty input." },
    branch: "autofix/issue-7",
    worktreePath: "C:/agent/worktrees/issue-7",
    priorLearnings: ["Keep the parser backward-compatible."]
  };
  let appOptions;
  let runInput;
  const workerOutput = { status: "complete", summary: "Fixed the boundary", learnings: ["Added empty-input handling."] };
  const response = await runOmegaCodingWorker({ commandTimeoutMs: 2000 }, request, process.cwd(), {
    environment: {},
    providerFactory(model) { return { id: model }; },
    toolkitFactory: (options) => createFullAccessAgentToolkit(options),
    defineAgent(definition) { return definition; },
    appFactory(options) {
      appOptions = options;
      return { async runJson(prompt, runOptions) {
        runInput = { prompt, runOptions };
        return { value: workerOutput };
      } };
    },
    async sandboxFactory(root) { return { root, async dispose() {} }; }
  });

  assert.deepEqual(response, workerOutput);
  assert.deepEqual(appOptions.agents[0].tools, [
    "file_list", "file_read", "file_write", "file_delete", "file_move",
    "grep", "find_files", "edit_file", "terminal_exec", "shell"
  ]);
  assert.match(runInput.prompt, /autofix\/issue-7/);
  assert.match(runInput.prompt, /C:\/agent\/worktrees\/issue-7/);
  assert.match(runInput.prompt, /Keep the parser backward-compatible/);
  assert.deepEqual(runInput.runOptions.output.properties.status.enum, ["complete", "skip"]);
});

test("model configuration comes from OMEGA_MODEL and credential values stay out of the worker environment", () => {
  assert.equal(omegaModelFromEnvironment({}), "openai:gpt-4o-mini");
  assert.equal(omegaModelFromEnvironment({ OMEGA_MODEL: "  anthropic:claude-sonnet-4-6  " }), "anthropic:claude-sonnet-4-6");
  assert.deepEqual(codingWorkerSandboxEnvironment({
    GITHUB_TOKEN: "test-only-placeholder",
    GH_TOKEN: "test-only-placeholder",
    OPENAI_API_KEY: "test-only-placeholder",
    OMEGA_MODEL: "openai:gpt-4o-mini"
  }), {});
});

test("model-only diagnostic uses the Omega worker without tools or repository access", async () => {
  let appOptions;
  let runInput;
  let sandboxRoot;
  let sandboxEnvironment;
  const result = await runOmegaModelDiagnostic({
    environment: {
      OMEGA_MODEL: "openrouter:openai/gpt-6-luna",
      OPENROUTER_API_KEY: "test-only-placeholder"
    },
    providerFactory(model) { return { id: model }; },
    toolkitFactory: (options) => createFullAccessAgentToolkit(options),
    defineAgent(definition) { return definition; },
    appFactory(options) {
      appOptions = options;
      return { async runJson(prompt, runOptions) {
        runInput = { prompt, runOptions };
        return { value: { status: "ok" } };
      } };
    },
    async sandboxFactory(root, env) {
      sandboxRoot = root;
      sandboxEnvironment = env;
      return { async dispose() {} };
    }
  });

  assert.deepEqual(result, { ok: true, category: "success" });
  assert.notEqual(sandboxRoot, process.cwd());
  assert.deepEqual(appOptions.agents[0].tools, []);
  assert.equal(appOptions.agents[0].model, "openrouter:openai/gpt-6-luna");
  assert.deepEqual(sandboxEnvironment, {});
  assert.deepEqual(runInput.runOptions.output.properties.status.enum, ["ok"]);
  assert.match(runInput.prompt, /model-only connectivity diagnostic/);
  assert.doesNotMatch(runInput.prompt, /test-only-placeholder/);
});

test("model diagnostic errors map only to safe categories", () => {
  const examples = [
    [{ name: "ModelProviderHttpError", status: 401, message: "authorization header: private-value" }, "authentication"],
    [{ name: "ModelProviderHttpError", status: 402, message: "private billing details" }, "credit_limit"],
    [{ name: "ModelProviderHttpError", status: 404, message: "private body" }, "model_unavailable"],
    [{ status: 400, code: "model_not_found", message: "private body" }, "model_unavailable"],
    [{ name: "ModelProviderHttpError", status: 429, message: "private body" }, "rate_limited"],
    [{ name: "ModelProviderHttpError", status: 504, message: "private body" }, "timeout"],
    [{ code: "ENOTFOUND", message: "private hostname" }, "network_error"],
    [{ cause: { errno: "ECONNRESET", message: "private transport details" } }, "network_error"],
    [{ name: "OmegaStructuredOutputError", message: "prompt and private output" }, "unsupported_output"],
    [{ name: "Error", message: "Unknown model vendor with private config text" }, "provider_error"],
    [{ name: "Error", message: "unclassified private provider response" }, "provider_error"]
  ];
  for (const [error, expected] of examples) {
    assert.equal(classifyOmegaDiagnosticError(error), expected);
  }
});

test("diagnostic CLI does not require GitHub config and prints only a safe model category", () => {
  const environment = Object.fromEntries(Object.entries({
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot || process.env.SYSTEMROOT,
    WINDIR: process.env.WINDIR,
    TEMP: process.env.TEMP,
    TMP: process.env.TMP,
    OMEGA_MODEL: "nightshift-invalid-vendor:fake-model"
  }).filter(([, value]) => value !== undefined));
  const execution = spawnSync(process.execPath, ["src/main.mjs", "--diagnose-model"], {
    cwd: process.cwd(),
    env: environment,
    encoding: "utf8",
    timeout: 10_000
  });

  assert.equal(execution.error, undefined);
  assert.equal(execution.status, 1);
  assert.equal(execution.stdout, "Omega model diagnostic: provider_error\n");
  assert.equal(execution.stderr, "");
});

test("Omega worker failures are sanitized and malformed structured results are rejected", async () => {
  const request = {
    mode: "triage",
    idempotencyKey: "sample/project#8:triage",
    instructions: "Read only.",
    issue: { number: 8, title: "Fix safe issue", body: "" },
    priorLearnings: []
  };
  const workerOptions = {
    defineAgent(definition) { return definition; },
    toolkitFactory: (options) => createFullAccessAgentToolkit(options),
    async sandboxFactory() { return { async dispose() {} }; }
  };
  await assert.rejects(
    runOmegaCodingWorker({ commandTimeoutMs: 1000 }, request, process.cwd(), {
      ...workerOptions,
      providerFactory() { throw new Error("private provider output"); }
    }),
    (error) => error.code === "omega_worker_failed" && !error.message.includes("private provider output")
  );
  await assert.rejects(
    runOmegaCodingWorker({ commandTimeoutMs: 1000 }, request, process.cwd(), {
      ...workerOptions,
      providerFactory(model) { return { id: model }; },
      appFactory() { return { async runJson() { return { value: [] }; } }; }
    }),
    (error) => error.code === "omega_output_invalid"
  );
});
