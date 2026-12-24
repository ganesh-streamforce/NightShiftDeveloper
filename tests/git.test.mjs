import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createGit } from "../src/git.mjs";
import { runCommand } from "../src/process.mjs";

test("client checkout verification accepts matching fetch and push URLs", async () => {
  const calls = [];
  const git = createGit({
    repository: "client/project",
    repositoryPath: "C:/client/project",
    commandTimeoutMs: 1000,
    gitCommand: "git",
    gitRemote: "origin"
  }, async (_command, args) => {
    calls.push(args);
    if (args.includes("--push")) return "ssh://git@github.com/CLIENT/PROJECT.git\n";
    return "https://github.com/client/project.git\n";
  });

  assert.equal(await git.verifyClientRepository(), true);
  assert.deepEqual(calls, [
    ["remote", "get-url", "--all", "origin"],
    ["remote", "get-url", "--push", "--all", "origin"]
  ]);
});

test("client checkout verification refuses hosting or mismatched push remotes before Git changes", async () => {
  const calls = [];
  const git = createGit({
    repository: "client/project",
    repositoryPath: "C:/hosting/service",
    commandTimeoutMs: 1000,
    gitCommand: "git",
    gitRemote: "origin"
  }, async (_command, args) => {
    calls.push(args);
    return "https://github.com/hosting/service.git\n";
  });

  await assert.rejects(git.verifyClientRepository(), (error) => error.code === "client_repository_mismatch");
  assert.equal(calls.length, 2);
  assert.equal(calls.some((args) => args[0] === "fetch" || args[0] === "worktree"), false);
});

test("an existing issue worktree from a different repository is rejected", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "nightshift-wrong-worktree-test-"));
  const worktreesDir = path.join(directory, "worktrees");
  const wrongWorktree = path.join(worktreesDir, "issue-8");
  const calls = [];
  try {
    await mkdir(wrongWorktree, { recursive: true });
    const git = createGit({
      repository: "client/project",
      repositoryPath: path.join(directory, "client"),
      worktreesDir,
      commandTimeoutMs: 1000,
      gitCommand: "git",
      gitRemote: "origin"
    }, async (_command, args, options) => {
      calls.push({ args, cwd: options.cwd });
      if (args[0] === "fetch") return "";
      if (args[0] === "rev-parse") return "autofix/issue-8";
      if (args[0] === "remote") return "https://github.com/hosting/agent.git";
      return "";
    });

    await assert.rejects(git.createIssueWorktree(8, "main"), (error) => error.code === "client_repository_mismatch");
    assert.equal(calls.some(({ args }) => args[0] === "worktree"), false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("issue branch planning, commit retry, and push arguments are idempotent", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "nightshift-git-test-"));
  const repositoryPath = path.join(directory, "repo");
  const worktreesDir = path.join(directory, "worktrees");
  await mkdir(repositoryPath);
  try {
    await runCommand("git", ["init", "-b", "main"], { cwd: repositoryPath });
    await writeFile(path.join(repositoryPath, "README.md"), "test repository\n");
    await runCommand("git", ["add", "README.md"], { cwd: repositoryPath });
    await runCommand("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-m", "initial"], { cwd: repositoryPath });

    const calls = [];
    const executeCommand = async (command, args, options) => {
      calls.push(args);
      if (args[0] === "fetch" || args[0] === "branch" || args[0] === "ls-remote") return "";
      if (args[0] === "worktree") {
        const worktreePath = args[args.indexOf("-b") + 2];
        await mkdir(worktreePath, { recursive: true });
        return "";
      }
      if (args[0] === "push") return "";
      return runCommand(command, args, options);
    };
    const git = createGit({
      repositoryPath,
      worktreesDir,
      commandTimeoutMs: 10000,
      gitCommand: "git",
      gitRemote: "origin"
    }, executeCommand);

    const created = await git.createIssueWorktree(42, "main");
    assert.equal(created.branch, "autofix/issue-42");
    assert.equal(created.worktree, path.join(worktreesDir, "issue-42"));
    assert.ok(calls.some((args) => args[0] === "worktree" && args.includes("origin/main")));

    await writeFile(path.join(repositoryPath, "fix.txt"), "safe change\n");
    assert.deepEqual(await git.commitIssue(repositoryPath, 42), { status: "committed", reasonCode: "" });
    assert.deepEqual(await git.commitIssue(repositoryPath, 42), { status: "committed", reasonCode: "" });
    assert.deepEqual(await git.pushBranch(created.branch, repositoryPath), { status: "pushed", reasonCode: "" });
    assert.deepEqual(calls.at(-1), ["push", "-u", "origin", "autofix/issue-42"]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
