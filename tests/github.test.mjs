import test from "node:test";
import assert from "node:assert/strict";
import { createGitHub } from "../src/github.mjs";

const config = {
  ghCommand: "gh",
  repositoryPath: "C:/repo",
  repository: "owner/project",
  commandTimeoutMs: 1000
};

test("pull request creation is idempotent and never invokes a merge operation", async () => {
  const calls = [];
  const github = createGitHub(config, async (_command, args) => {
    calls.push(args);
    if (args[0] === "pr" && args[1] === "list") return "[]";
    if (args[0] === "pr" && args[1] === "create") return "https://github.com/owner/project/pull/12";
    throw new Error("unexpected command");
  });
  const pullRequest = await github.openPullRequest({
    issue: { number: 12, title: "Fix edge case" },
    branch: "autofix/issue-12",
    base: "main",
    summary: "Handle empty input"
  });
  assert.deepEqual(pullRequest, { url: "https://github.com/owner/project/pull/12", state: "OPEN" });
  assert.deepEqual(calls.map((args) => args.slice(0, 2)), [["pr", "list"], ["pr", "create"]]);
  assert.equal(calls.some((args) => args.includes("merge")), false);
});

test("existing open requests are reused without creating another pull request", async () => {
  const calls = [];
  const github = createGitHub(config, async (_command, args) => {
    calls.push(args);
    return JSON.stringify([{ number: 12, url: "https://github.com/owner/project/pull/12", state: "OPEN" }]);
  });
  const pullRequest = await github.openPullRequest({
    issue: { number: 12, title: "Fix edge case" },
    branch: "autofix/issue-12",
    base: "main",
    summary: "Handle empty input"
  });
  assert.equal(pullRequest.number, 12);
  assert.equal(calls.length, 1);
});
