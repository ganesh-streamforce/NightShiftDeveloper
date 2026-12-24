import { createHash } from "node:crypto";
import { SqliteMemoryStore } from "@future-agi/omega-core";
import { createMemoryRecord } from "@future-agi/omega-memory";
import { containsCredential, safeSummary } from "./safety.mjs";

export async function createLearningMemory(filePath, repository) {
  const ownerId = createHash("sha256").update(repository).digest("hex").slice(0, 24);
  const store = await SqliteMemoryStore.open(filePath, { lexical: true });
  return {
    async recall(issue) {
      const results = await store.search({
        text: `${issue.title}\n${issue.body}`.slice(0, 4000),
        scopes: ["user"],
        ownerId,
        limit: 3
      });
      return results.map((result) => result.record.content)
        .filter((content) => typeof content === "string" && content && !containsCredential(content))
        .map((content) => safeSummary(content, 500))
        .filter(Boolean);
    },

    async remember(issueNumber, learning) {
      const content = safeSummary(learning, 500);
      if (!content || containsCredential(content)) return false;
      const existing = await store.search({ text: content, scopes: ["user"], ownerId, limit: 3 });
      if (existing.some((result) => result.record.content === content)) return false;
      await store.put(createMemoryRecord({
        content,
        scope: "user",
        ownerId,
        tags: ["nightshift-agent", `issue-${issueNumber}`],
        importance: 0.4
      }));
      return true;
    },

    close() {
      store.close();
    }
  };
}
