import test from "node:test";
import assert from "node:assert/strict";
import { isolatedCheckEnvironment, runCommand } from "../src/process.mjs";

test("test command environment excludes application credentials", () => {
  const original = process.env.GITHUB_TOKEN;
  process.env.GITHUB_TOKEN = "must-not-be-forwarded";
  try {
    const env = isolatedCheckEnvironment("/tmp/nightshift-state");
    assert.equal(env.GITHUB_TOKEN, undefined);
    assert.equal(env.HOME, "/tmp/nightshift-state/check-home");
  } finally {
    if (original === undefined) delete process.env.GITHUB_TOKEN;
    else process.env.GITHUB_TOKEN = original;
  }
});

test("command runner captures stdout and reports failures without stderr contents", async () => {
  const output = await runCommand(process.execPath, ["-e", "process.stdout.write('ok')"]);
  assert.equal(output, "ok");
  await assert.rejects(
    runCommand(process.execPath, ["-e", "process.stderr.write('sensitive'); process.exit(7)"]),
    (error) => error.message.includes("exit_7") && !error.message.includes("sensitive")
  );
});
