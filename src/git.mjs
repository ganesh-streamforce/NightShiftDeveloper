import { access, mkdir } from "node:fs/promises";
import path from "node:path";
import { runCommand } from "./process.mjs";

const branchFor = (number) => `autofix/issue-${number}`;

export function createGit(config, executeCommand = runCommand) {
  const git = (args, cwd = config.repositoryPath, options = {}) => executeCommand(config.gitCommand, args, {
    cwd,
    timeoutMs: options.timeoutMs || config.commandTimeoutMs,
    env: options.env || process.env
  });

  return {
    branchFor,

    async createIssueWorktree(issueNumber, baseBranch) {
      const branch = branchFor(issueNumber);
      const worktree = path.join(config.worktreesDir, `issue-${issueNumber}`);
      await mkdir(config.worktreesDir, { recursive: true, mode: 0o700 });
      await git(["fetch", config.gitRemote, baseBranch, "--quiet"]);

      try {
        await access(worktree);
        const current = await git(["rev-parse", "--abbrev-ref", "HEAD"], worktree);
        if (current !== branch) throw new Error("Existing worktree path belongs to another branch");
        return { branch, worktree };
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }

      const localBranch = await git(["branch", "--list", branch]);
      if (localBranch.trim()) {
        await git(["worktree", "add", worktree, branch]);
      } else {
        const remoteBranch = await git(["ls-remote", "--heads", config.gitRemote, `refs/heads/${branch}`]);
        if (remoteBranch.trim()) {
          await git(["fetch", config.gitRemote, branch, "--quiet"]);
          await git(["worktree", "add", "--track", "-b", branch, worktree, `${config.gitRemote}/${branch}`]);
        } else {
          await git(["worktree", "add", "-b", branch, worktree, `${config.gitRemote}/${baseBranch}`]);
        }
      }
      return { branch, worktree };
    },

    async commitIssue(worktree, issueNumber) {
      await git(["add", "--all"], worktree);
      const staged = await git(["diff", "--cached", "--name-only"], worktree);
      if (!staged.trim()) {
        const subject = await git(["log", "-1", "--format=%s"], worktree);
        return subject === `Fix issue #${issueNumber}`
          ? { status: "committed", reasonCode: "" }
          : { status: "skipped", reasonCode: "no_changes_to_commit" };
      }
      await git([
        "-c", "user.name=NightShift Issue Agent",
        "-c", "user.email=nightshift-agent@users.noreply.github.com",
        "commit", "-m", `Fix issue #${issueNumber}`
      ], worktree);
      return { status: "committed", reasonCode: "" };
    },

    async pushBranch(branch, worktree) {
      await git(["push", "-u", config.gitRemote, branch], worktree);
      return { status: "pushed", reasonCode: "" };
    }
  };
}
