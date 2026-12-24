import { access, mkdir, readFile, lstat, rm } from "node:fs/promises";
import path from "node:path";
import { runCommand, isolatedCheckEnvironment } from "./process.mjs";
import { containsCredential } from "./safety.mjs";

const blockedPath = /^(?:\.git(?:\/|$)|\.github\/workflows(?:\/|$)|\.env(?:\.|$)|.*(?:credential|secret|private[-_]?key).*)/i;

export async function detectChecks(worktree, configured) {
  if (configured !== null) return configured;
  const checks = [];
  const manifestPath = path.join(worktree, "package.json");
  try {
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    const scripts = manifest.scripts || {};
    const manager = await access(path.join(worktree, "pnpm-lock.yaml")).then(() => process.platform === "win32" ? "pnpm.cmd" : "pnpm").catch(async () =>
      await access(path.join(worktree, "yarn.lock")).then(() => process.platform === "win32" ? "yarn.cmd" : "yarn").catch(() => process.platform === "win32" ? "npm.cmd" : "npm")
    );
    for (const name of ["test", "lint", "typecheck"]) {
      if (typeof scripts[name] === "string") checks.push([manager, "run", name]);
    }
  } catch (error) {
    if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
  }
  try {
    await access(path.join(worktree, "Cargo.toml"));
    checks.push(["cargo", "test"]);
  } catch {}
  try {
    await access(path.join(worktree, "go.mod"));
    checks.push(["go", "test", "./..."]);
  } catch {}
  try {
    await access(path.join(worktree, "pyproject.toml"));
    const testDir = path.join(worktree, "tests");
    await access(testDir);
    checks.push([process.platform === "win32" ? "python.exe" : "python3", "-m", "pytest"]);
  } catch {}
  return checks;
}

export async function reviewChanges(gitCommand, worktree) {
  const status = await runCommand(gitCommand, ["status", "--porcelain=v1", "-z", "--untracked-files=all"], { cwd: worktree, trimOutput: false });
  const entries = status.split("\0").filter(Boolean);
  const files = entries.map((entry) => entry.slice(3));
  if (files.length === 0) return { status: "skipped", reasonCode: "no_changes" };

  for (const name of files) {
    const normalized = name.replaceAll("\\", "/");
    if (blockedPath.test(normalized) || path.isAbsolute(name) || name.split(/[\\/]/).includes("..")) {
      return { status: "skipped", reasonCode: "protected_path_changed" };
    }
    const fullPath = path.resolve(worktree, name);
    const relative = path.relative(path.resolve(worktree), fullPath);
    if (relative.startsWith("..") || path.isAbsolute(relative)) {
      return { status: "skipped", reasonCode: "path_outside_worktree" };
    }
    try {
      const info = await lstat(fullPath);
      if (!info.isFile() || info.isSymbolicLink() || info.size > 1_000_000) {
        return { status: "skipped", reasonCode: "unsupported_file_change" };
      }
      const contents = await readFile(fullPath);
      if (contents.includes(0) || containsCredential(contents.toString("utf8"))) {
        return { status: "skipped", reasonCode: "possible_secret_or_binary" };
      }
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  return { status: "passed", files };
}

async function nodeDependencyInstallCommand(worktree) {
  try {
    const nodeModules = await lstat(path.join(worktree, "node_modules"));
    if (!nodeModules.isDirectory() || nodeModules.isSymbolicLink()) return { unsupported: true };
    return null;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }

  const hasPnpmLock = await access(path.join(worktree, "pnpm-lock.yaml")).then(() => true).catch(() => false);
  if (hasPnpmLock) return {
    command: process.platform === "win32" ? "pnpm.cmd" : "pnpm",
    args: ["install", "--frozen-lockfile", "--ignore-scripts"]
  };
  const hasYarnLock = await access(path.join(worktree, "yarn.lock")).then(() => true).catch(() => false);
  if (hasYarnLock) return {
    command: process.platform === "win32" ? "yarn.cmd" : "yarn",
    args: ["install", "--frozen-lockfile", "--ignore-scripts"]
  };
  const hasNpmLock = await access(path.join(worktree, "package-lock.json")).then(() => true).catch(() => false)
    || await access(path.join(worktree, "npm-shrinkwrap.json")).then(() => true).catch(() => false);
  if (hasNpmLock) return {
    command: process.platform === "win32" ? "npm.cmd" : "npm",
    args: ["ci", "--ignore-scripts", "--no-audit", "--no-fund"]
  };
  return null;
}

export async function runChecks(config, worktree, executeCommand = runCommand) {
  const commands = await detectChecks(worktree, config.checks);
  if (commands.length === 0) return { status: "skipped", reasonCode: "no_test_commands_detected" };
  await mkdir(path.join(config.stateDir, "check-home"), { recursive: true, mode: 0o700 });
  const env = isolatedCheckEnvironment(config.stateDir);
  let installAttempted = false;
  let result = { status: "passed", checkCount: commands.length };
  try {
    const usesNodePackageManager = commands.some(([command]) => /^(?:npm|pnpm|yarn)(?:\.cmd)?$/i.test(command));
    if (usesNodePackageManager) {
      const install = await nodeDependencyInstallCommand(worktree);
      if (install?.unsupported) throw new Error("Node dependencies must be a real directory");
      if (install) {
        installAttempted = true;
        await executeCommand(install.command, install.args, {
          cwd: worktree,
          env,
          timeoutMs: config.checkTimeoutMs
        });
      }
    }
    for (const command of commands) {
      await executeCommand(command[0], command.slice(1), {
        cwd: worktree,
        env,
        timeoutMs: config.checkTimeoutMs
      });
    }
  } catch {
    result = { status: "failed", reasonCode: "checks_failed" };
  }
  if (installAttempted) {
    try {
      await rm(path.join(worktree, "node_modules"), { recursive: true, force: true });
    } catch {
      result = { status: "failed", reasonCode: "checks_failed" };
    }
  }
  return result;
}
