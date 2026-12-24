import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

for (const flag of ["--help", "-h"]) {
  test(`CLI ${flag} prints usage without requiring GitHub configuration`, () => {
    const env = { ...process.env };
    delete env.GITHUB_REPOSITORY;
    const result = spawnSync(process.execPath, ["src/main.mjs", flag], {
      cwd: projectRoot,
      encoding: "utf8",
      env
    });

    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.match(result.stdout, /Usage: node src\/main\.mjs \[options\]/);
    assert.match(result.stdout, /By default, poll for ready GitHub issues continuously\./);
    assert.match(result.stdout, /--once\s+Poll once, then exit/);
    assert.match(result.stdout, /--diagnose-model\s+Check the configured Omega model provider/);
  });
}
