import path from "node:path";
import { runProcess } from "./process";

export class CodexUnavailable extends Error {
  constructor() {
    super(
      "Codex CLI is unavailable. Install Codex or set CODEX_BIN to a working executable, then retry.",
    );
  }
}

export async function runCodex(
  args: string[],
  options: NonNullable<Parameters<typeof runProcess>[2]>,
) {
  const candidates = new Set(
    [process.env.CODEX_BIN, "codex"].filter(Boolean) as string[],
  );
  const launch = async (executable: string) => {
    try {
      return await runProcess(executable, args, options);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      return undefined;
    }
  };
  for (const candidate of candidates) {
    const result = await launch(candidate);
    if (result !== undefined) return result;
  }
  if (process.platform === "win32") {
    // Task Scheduler may lack the desktop app's PATH. Resolve the registered
    // package rather than pinning an executable inside a versioned directory.
    const install = await runProcess(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "(Get-AppxPackage -Name OpenAI.Codex | Select-Object -First 1).InstallLocation",
      ],
      { timeout: 5000, signal: options.signal },
    ).catch(() => "");
    if (options.signal?.aborted) throw new Error("Worker cancelled");
    if (path.isAbsolute(install.trim())) {
      const result = await launch(
        path.join(install.trim(), "app", "resources", "codex.exe"),
      );
      if (result !== undefined) return result;
    }
  }
  throw new CodexUnavailable();
}
