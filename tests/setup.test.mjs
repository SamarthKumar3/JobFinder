import test from "node:test";
import assert from "node:assert/strict";
import { runCommand } from "../scripts/run-command.mjs";
import { mkdtemp, writeFile, unlink, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
test(
  "Windows batch launchers preserve spaces in paths and arguments",
  { skip: process.platform !== "win32" },
  async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "jobfinder setup-"));
    const file = path.join(dir, "test command.cmd");
    const previousPath = process.env.PATH;
    try {
      await writeFile(
        file,
        '@echo off\r\nif "%~1"=="two words" (exit /b 0) else (exit /b 19)\r\n',
      );
      assert.equal(
        (
          await runCommand(file, ["two words"], {
            timeoutMs: 3000,
            label: "batch quoting",
            quiet: true,
          })
        ).code,
        0,
      );
      process.env.PATH = dir + path.delimiter + previousPath;
      assert.equal(
        (
          await runCommand(path.basename(file), ["two words"], {
            timeoutMs: 3000,
            label: "batch PATH resolution",
            quiet: true,
          })
        ).code,
        0,
      );
    } finally {
      process.env.PATH = previousPath;
      await unlink(file);
      await rmdir(dir);
    }
  },
);
test("setup propagates successful and failed command exits", async () => {
  assert.equal(
    (
      await runCommand(process.execPath, ["-e", "process.exit(0)"], {
        timeoutMs: 3000,
        label: "success",
        quiet: true,
      })
    ).code,
    0,
  );
  assert.equal(
    (
      await runCommand(process.execPath, ["-e", "process.exit(23)"], {
        timeoutMs: 3000,
        label: "failure",
        quiet: true,
      })
    ).code,
    23,
  );
});
test("a stuck setup stage times out instead of waiting indefinitely", async () => {
  const started = Date.now();
  const result = await runCommand(
    process.execPath,
    ["-e", "setInterval(()=>{},1000)"],
    { timeoutMs: 150, label: "stalled stage", quiet: true },
  );
  assert.equal(result.timedOut, true);
  assert.equal(result.code, 124);
  assert.ok(Date.now() - started < 3000);
});
test("setup reports missing executables as failures", async () => {
  assert.notEqual(
    (
      await runCommand("jobfinder-nonexistent-command", [], {
        timeoutMs: 3000,
        label: "missing",
        quiet: true,
      })
    ).code,
    0,
  );
});
