import { runCommand } from "./process.mjs";
import { safeSummary } from "./safety.mjs";

export function createGitHub(config, executeCommand = runCommand) {
  const gh = (args) => executeCommand(config.ghCommand, args, {
    cwd: config.repositoryPath,
    timeoutMs: config.commandTimeoutMs
  });

  return {
    async listReadyIssues() {
      const output = await gh([
        "issue", "list", "--repo", config.repository, "--state", "open",
        "--limit", "100", "--label", config.queueLabel,
        "--json", "number,title,body,url,labels"
      ]);
      const issues = JSON.parse(output);
      if (!Array.isArray(issues)) throw new Error("GitHub issue list response was not an array");
      return issues.slice(0, config.maxIssuesPerPoll);
    },

    async defaultBranch() {
      if (config.githubBaseBranch) return config.githubBaseBranch;
      const output = await gh(["repo", "view", config.repository, "--json", "defaultBranchRef"]);
      const branch = JSON.parse(output)?.defaultBranchRef?.name;
      if (!branch) throw new Error("Could not determine repository default branch");
      return branch;
    },

    async findPullRequest(branch) {
      const output = await gh([
        "pr", "list", "--repo", config.repository, "--head", branch,
        "--state", "all", "--json", "number,url,state"
      ]);
      const matches = JSON.parse(output);
      if (!Array.isArray(matches)) return null;
      return matches.find((pullRequest) => pullRequest.state === "OPEN") || matches[0] || null;
    },

    async openPullRequest({ issue, branch, base, summary }) {
      const existing = await this.findPullRequest(branch);
      if (existing?.state === "OPEN") return existing;
      if (existing) return { status: "skipped", reasonCode: "existing_closed_pull_request" };
      const title = safeSummary(issue.title, 180) || `Fix issue #${issue.number}`;
      const body = [
        `Resolves #${issue.number}.`,
        "",
        safeSummary(summary, 500) || "Implemented by the NightShift Omega issue agent.",
        "",
        "Automated checks passed. This agent does not merge pull requests."
      ].join("\n");
      const output = await gh([
        "pr", "create", "--repo", config.repository, "--head", branch,
        "--base", base, "--title", title, "--body", body
      ]);
      const url = output.split(/\s+/).find((part) => /^https:\/\/github\.com\//.test(part));
      if (!url) throw new Error("GitHub CLI did not return a pull request URL");
      return { url, state: "OPEN" };
    },

    async markSkipped(issueNumber, reasonCode) {
      await gh([
        "issue", "comment", String(issueNumber), "--repo", config.repository,
        "--body", `Automation skipped this issue for manual review (${reasonCode}). No pull request was opened.`
      ]);
      await gh([
        "issue", "edit", String(issueNumber), "--repo", config.repository,
        "--remove-label", config.queueLabel, "--add-label", config.skippedLabel
      ]);
    },

    async markPullRequestOpened(issueNumber, pullRequestUrl) {
      await gh([
        "issue", "edit", String(issueNumber), "--repo", config.repository,
        "--remove-label", config.queueLabel, "--add-label", config.pullRequestLabel
      ]);
      await gh([
        "issue", "comment", String(issueNumber), "--repo", config.repository,
        "--body", `Automated pull request opened: ${pullRequestUrl}. It has not been merged.`
      ]);
    }
  };
}
