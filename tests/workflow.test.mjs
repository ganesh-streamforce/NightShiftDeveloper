import test from "node:test";
import assert from "node:assert/strict";
import { createIssueWorkflow } from "../src/workflow.mjs";

const fakeCore = {
  tool: (specification) => specification,
  defineWorkflow: (specification) => ({ workflow: specification }),
  inputStep: () => ({ kind: "input" }),
  toolStep: (id, toolName, options) => ({ kind: "tool", id, toolName, options }),
  outputStep: (id, options) => ({ kind: "output", id, options }),
  workflowEdge: (source, target) => ({ source, target })
};

const noOpHandlers = Object.fromEntries([
  "preflight", "triage", "branch", "implement", "review", "checks",
  "commit", "push", "openPullRequest", "finish", "remember"
].map((name) => [name, async () => ({ status: "ready" })]));

test("workflow checkpoints issue stages in order and ends by reporting, not merging", () => {
  const { workflow, tools } = createIssueWorkflow(fakeCore, noOpHandlers);
  const toolIds = workflow.steps.filter((step) => step.kind === "tool").map((step) => step.id);
  assert.deepEqual(workflow.edges.map((edge) => `${edge.source}->${edge.target}`), [
    "input->preflight", "preflight->triage", "triage->branch", "branch->implement",
    "implement->review", "review->checks", "checks->commit", "commit->push",
    "push->pull_request", "pull_request->finish", "finish->remember", "remember->final"
  ]);
  assert.deepEqual(toolIds, [
    "preflight", "triage", "branch", "implement", "review", "checks",
    "commit", "push", "pull_request", "finish", "remember"
  ]);
  assert.equal(tools.find((tool) => tool.name === "omega_triage").annotations.readOnly, true);
  assert.equal(tools.find((tool) => tool.name === "omega_implement").annotations.idempotent, true);
  assert.equal(tools.find((tool) => tool.name === "open_issue_pull_request").annotations.idempotent, true);
  assert.equal(tools.find((tool) => tool.name === "run_repository_checks").annotations, undefined);
  assert.ok(tools.some((tool) => tool.name === "push_issue_branch"));
  assert.ok(tools.some((tool) => tool.name === "open_issue_pull_request"));
  const finishStep = workflow.steps.find((step) => step.id === "finish");
  assert.equal(finishStep.options.arguments.summary, "{{nodes.implement.content.summary}}");
  const finishTool = tools.find((tool) => tool.name === "finish_issue_run");
  assert.equal(finishTool.inputSchema.summary, "string");
  assert.equal(JSON.stringify(workflow).toLowerCase().includes("merge"), false);
});
