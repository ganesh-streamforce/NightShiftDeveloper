import { spawn } from "node:child_process";

const outputLimit = 2_000_000;

function quoteCmdArgument(value) {
  const argument = String(value);
  if (/[&|<>^%!\r\n]/.test(argument)) {
    throw new Error("Windows command argument contains unsupported shell metacharacters");
  }
  return `"${argument.replaceAll('"', '""')}"`;
}

export function windowsCommandArguments(command, args = []) {
  const commandText = String(command);
  const quotedCommand = quoteCmdArgument(commandText);
  const quotedArgs = args.map(quoteCmdArgument);
  if (/\s/.test(commandText)) {
    return ["/d", "/s", "/c", `"${[quotedCommand, ...quotedArgs].join(" ")}"`];
  }
  return ["/d", "/c", [commandText, ...quotedArgs].join(" ")];
}

export function isolatedCheckEnvironment(stateDir) {
  const safeNames = ["PATH", "PATHEXT", "SYSTEMROOT", "WINDIR", "COMSPEC", "TEMP", "TMP"];
  const env = {};
  for (const name of safeNames) {
    const key = Object.keys(process.env).find((candidate) => candidate.toUpperCase() === name);
    if (key && process.env[key] !== undefined) env[key] = process.env[key];
  }
  const home = `${stateDir}/check-home`;
  env.HOME = home;
  env.USERPROFILE = home;
  env.CI = "1";
  return env;
}

export function runCommand(command, args = [], options = {}) {
  const { cwd, env = process.env, timeoutMs = 30000, input, captureOutput = true, trimOutput = true } = options;
  let executable = command;
  let executableArgs = args;
  const windowsBatchCommand = process.platform === "win32" && /\.(?:cmd|bat)$/i.test(command);
  if (windowsBatchCommand) {
    executable = process.env.ComSpec || "cmd.exe";
    executableArgs = windowsCommandArguments(command, args);
  }

  return new Promise((resolve, reject) => {
    const child = spawn(executable, executableArgs, {
      cwd,
      env,
      shell: false,
      windowsVerbatimArguments: windowsBatchCommand,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"]
    });
    let stdout = "";
    let outputBytes = 0;
    let timedOut = false;
    let settled = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), 3000).unref();
    }, timeoutMs);

    const collect = (chunk) => {
      outputBytes += chunk.length;
      if (outputBytes > outputLimit) {
        child.kill("SIGTERM");
        return;
      }
      if (captureOutput) stdout += chunk.toString("utf8");
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", (chunk) => {
      outputBytes += chunk.length;
      if (outputBytes > outputLimit) child.kill("SIGTERM");
    });
    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`Could not start ${command}: ${error.code || "spawn_error"}`));
    });
    child.on("close", (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (timedOut || outputBytes > outputLimit || code !== 0) {
        const reason = timedOut ? "timeout" : outputBytes > outputLimit ? "output_limit" : `exit_${code ?? signal}`;
        reject(new Error(`${command} failed: ${reason}`));
        return;
      }
      resolve(trimOutput ? stdout.trim() : stdout);
    });
    child.stdin.on("error", () => {});
    if (input !== undefined) child.stdin.end(input);
    else child.stdin.end();
  });
}
