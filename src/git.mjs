import { access, mkdir } from "node:fs/promises";
import path from "node:path";
import { runCommand } from "./process.mjs";

const branchFor = (number) => `autofix/issue-${number}`;
const repositoryPart = /^[A-Za-z0-9_.-]+$/;

function githubRepositoryFromRemote(remote) {
  if (typeof remote !== "string") return null;
  const value = remote.trim();
  const scp = /^(?:[^@/:]+@)?github\.com:([^/]+)\/([^/]+)$/i.exec(value);
  let owner;
  let repository;
  if (scp) {
    [, owner, repository] = scp;
  } else {
    let parsed;
    try {
      parsed = new URL(value);
    } catch {
      return null;
    }
    if (!["http:", "https:", "ssh:", "git:"].includes(parsed.protocol)
      || parsed.hostname.toLowerCase() !== "github.com" || parsed.search || parsed.hash) return null;
    let pathname;
    try {
      pathname = decodeURIComponent(parsed.pathname);
    } catch {
      return null;
    }
    const parts = pathname.replace(/^\/+|\/+$/g, "").split("/");
    if (parts.length !== 2) return null;
    [owner, repository] = parts;
  }
  repository = repository.replace(/\.git$/i, "");
  if (!repositoryPart.test(owner) || !repositoryPart.test(repository)) return null;
  return `${owner}/${repository}`.toLowerCase();
}

function clientRepositoryMismatch() {
  const error = new Error("Client checkout remotes do not match CLIENT_GITHUB_REPOSITORY.");
  error.code = "client_repository_mismatch";
  return error;
}

export function createGit(config, executeCommand = runCommand) {
  const git = (args, cwd = config.repositoryPath, options = {}) => executeCommand(config.gitCommand, args, {
    cwd,
    timeoutMs: options.timeoutMs || config.commandTimeoutMs,
    env: options.env || process.env
  });
  const verifyCheckout = async (cwd) => {
    const expected = typeof config.repository === "string" ? config.repository.trim().toLowerCase() : "";
    if (!/^[a-z0-9_.-]+\/[a-z0-9_.-]+$/.test(expected)) throw clientRepositoryMismatch();
    try {
      const fetchOutput = await git(["remote", "get-url", "--all", config.gitRemote], cwd);
      const pushOutput = await git(["remote", "get-url", "--push", "--all", config.gitRemote], cwd);
      const remotes = [fetchOutput, pushOutput]
        .flatMap((output) => String(output).split(/\r?\n/))
        .map((remote) => remote.trim())
        .filter(Boolean);
      if (remotes.length === 0 || remotes.some((remote) => githubRepositoryFromRemote(remote) !== expected)) {
        throw clientRepositoryMismatch();
      }
    } catch {
      throw clientRepositoryMismatch();
    }
    return true;
  };

  return {
    branchFor,

    async verifyClientRepository() {
      return verifyCheckout(config.repositoryPath);
    },

    async createIssueWorktree(issueNumber, baseBranch) {
      const branch = branchFor(issueNumber);
      const worktree = path.join(config.worktreesDir, `issue-${issueNumber}`);
      await mkdir(config.worktreesDir, { recursive: true, mode: 0o700 });
      await git(["fetch", config.gitRemote, baseBranch, "--quiet"]);

      let worktreeExists = true;
      try {
        await access(worktree);
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
        worktreeExists = false;
      }
      if (worktreeExists) {
        const current = await git(["rev-parse", "--abbrev-ref", "HEAD"], worktree);
        if (current !== branch) throw new Error("Existing worktree path belongs to another branch");
        await verifyCheckout(worktree);
        return { branch, worktree };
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
