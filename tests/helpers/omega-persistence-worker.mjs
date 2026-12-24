import { appendFile } from "node:fs/promises";
import * as core from "@future-agi/omega-core";

const [databasePath, journalPath, callsPath, mode, threadId] = process.argv.slice(2);
const recordCall = (name) => appendFile(callsPath, `${name}\n`);
const tools = [
  core.tool({
    name: "resume_preflight",
    description: "Record a completed read-only stage.",
    inputSchema: {},
    execute: async () => {
      await recordCall("preflight");
      return { ready: true };
    }
  }),
  core.tool({
    name: "resume_coding",
    description: "Simulate an idempotent coding handoff interrupted by process exit.",
    inputSchema: {},
    annotations: { idempotent: true },
    execute: async () => {
      await recordCall("coding");
      if (mode === "crash") {
        process.stdout.write("coding-started\n");
        await new Promise(() => {});
      }
      return { status: "complete" };
    }
  }),
  core.tool({
    name: "resume_validation",
    description: "Record successful validation.",
    inputSchema: {},
    execute: async () => {
      await recordCall("validation");
      return { status: "passed" };
    }
  })
];
const workflow = core.defineWorkflow({
  id: "resume-test",
  name: "Issue workflow resume test",
  steps: [
    core.inputStep(),
    core.toolStep("preflight", "resume_preflight", { arguments: {} }),
    core.toolStep("coding", "resume_coding", { arguments: {} }),
    core.toolStep("validation", "resume_validation", { arguments: {} }),
    core.outputStep("final", { inputFrom: "nodes.validation.content" })
  ],
  edges: [
    core.workflowEdge("input", "preflight"),
    core.workflowEdge("preflight", "coding"),
    core.workflowEdge("coding", "validation"),
    core.workflowEdge("validation", "final")
  ]
}).workflow;

const store = await core.SqliteWorkflowRunStore.open(databasePath);
core.setDefaultToolJournal({
  store: new core.FileOmegaDurableTaskJournalStore(journalPath),
  runId: threadId
});
const checkpointer = core.createWorkflowCheckpointer({ store });
try {
  const result = await core.createOmega({ tools }).runWorkflow(
    workflow,
    { issue: 18 },
    { threadId, checkpointer }
  );
  process.stdout.write(`${JSON.stringify({
    status: result.status,
    steps: result.steps?.map(({ id, status, error }) => ({ id, status, error }))
  })}\n`);
} finally {
  store.close();
}
