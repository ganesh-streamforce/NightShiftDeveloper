import { mkdir, appendFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";

export async function createRunLogger(logsDir, now = new Date()) {
  await mkdir(logsDir, { recursive: true, mode: 0o700 });
  const runId = `${now.toISOString().replaceAll(":", "-")}-${randomUUID()}`;
  const file = path.join(logsDir, `run-${runId}.jsonl`);

  return {
    file,
    runId,
    async write(event, fields = {}) {
      const row = {
        timestamp: new Date().toISOString(),
        event,
        run_id: runId,
        ...fields
      };
      await appendFile(file, `${JSON.stringify(row)}\n`, { encoding: "utf8", mode: 0o600 });
    }
  };
}
