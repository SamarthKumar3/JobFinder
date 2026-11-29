import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { existsSync } from "node:fs";

// Dependency-free bootstrap runner; terminate only the child tree we own.
export function runCommand(
  command,
  args,
  { timeoutMs, label, quiet = false } = {},
) {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0)
    throw new Error("A positive command timeout is required");
  return new Promise((resolve) => {
    const started = Date.now();
    let executable = command,
      parameters = args;
    const batch = process.platform === "win32" && /\.(cmd|bat)$/i.test(command);
    if (batch) {
      // An absolute batch path is needed for npm's %~dp0 lookup.
      const candidates = [
        path.resolve(command),
        ...(process.env.PATH || "")
          .split(path.delimiter)
          .map((dir) => path.join(dir.replace(/^"|"$/g, ""), command)),
      ];
      const batchPath =
        candidates.find((candidate) => existsSync(candidate)) || command;
      const quote = (value) => {
        if (/["\r\n%!]/.test(value))
          throw new Error("Unsupported command argument");
        return `"${value}"`;
      };
      executable = process.env.ComSpec || "cmd.exe";
      parameters = [
        "/d",
        "/s",
        "/c",
        `"${[batchPath, ...args].map(quote).join(" ")}"`,
      ];
    }
    if (!quiet)
      console.log(
        `[JobFinder] ${label} (timeout ${Math.ceil(timeoutMs / 1000)}s)`,
      );
    const child = spawn(executable, parameters, {
      stdio: quiet ? "ignore" : "inherit",
      windowsHide: true,
      windowsVerbatimArguments: batch,
      detached: process.platform !== "win32",
    });
    let settled = false;
    const finish = (code, timedOut = false) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(progress);
      process.removeListener("SIGINT", interrupted);
      process.removeListener("SIGTERM", interrupted);
      if (!quiet)
        console.log(
          `[JobFinder] ${label}: ${timedOut ? "TIMED OUT" : code === 0 ? "done" : `failed (${code})`} after ${Math.ceil((Date.now() - started) / 1000)}s`,
        );
      resolve({ code, timedOut });
    };
    const stop = (code, timedOut) => {
      if (settled) return;
      if (process.platform === "win32" && child.pid)
        spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
          stdio: "ignore",
          windowsHide: true,
        }).on("error", () => {});
      else if (child.pid) {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          child.kill("SIGKILL");
        }
      }
      finish(code, timedOut);
    };
    const interrupted = () => stop(130, false);
    const timer = setTimeout(() => stop(124, true), timeoutMs);
    const progress = setInterval(() => {
      if (!quiet)
        console.log(
          `[JobFinder] Still running ${label}: ${Math.floor((Date.now() - started) / 1000)}s / ${Math.ceil(timeoutMs / 1000)}s`,
        );
    }, 15000);
    process.once("SIGINT", interrupted);
    process.once("SIGTERM", interrupted);
    child.on("error", (error) => {
      if (!quiet) console.error(error.message);
      finish(1);
    });
    child.on("close", (code) => finish(code ?? 1));
  });
}
if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const separator = process.argv.indexOf("--");
  const timeout = Number(process.argv[process.argv.indexOf("--timeout") + 1]);
  const label = process.argv[process.argv.indexOf("--label") + 1];
  const [command, ...args] = process.argv.slice(separator + 1);
  if (separator < 0 || !command || !label || !(timeout > 0))
    throw new Error("Usage: --timeout SECONDS --label LABEL -- COMMAND [ARGS]");
  try {
    process.exitCode = (
      await runCommand(command, args, { timeoutMs: timeout * 1000, label })
    ).code;
  } catch (error) {
    console.error(`[JobFinder] ${label}: ${error.message}`);
    process.exitCode = 1;
  }
}
