import { readdir, stat } from "node:fs/promises";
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
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "EACCES") throw error;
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
      { timeout: 15000, signal: options.signal },
    ).catch(() => "");
    if (options.signal?.aborted) throw new Error("Worker cancelled");
    if (path.isAbsolute(install.trim())) {
      const result = await launch(
        path.join(install.trim(), "app", "resources", "codex.exe"),
      );
      if (result !== undefined) return result;
    }
    // Desktop updates replace the user-local CLI directory. Try the newest
    // installed executable if neither PATH nor the packaged one can launch.
    const localAppData = process.env.LOCALAPPDATA;
    if (localAppData && path.isAbsolute(localAppData)) {
      const bin = path.join(localAppData, "OpenAI", "Codex", "bin");
      const dirs = await readdir(bin, { withFileTypes: true }).catch(() => []);
      const executables = await Promise.all(
        dirs
          .filter(
            (dir) => dir.isDirectory() && /^[a-f0-9]{16}$/i.test(dir.name),
          )
          .map(async (dir) => {
            const file = path.join(bin, dir.name, "codex.exe");
            return { file, info: await stat(file).catch(() => undefined) };
          }),
      );
      for (const { file } of executables
        .filter(({ info }) => info?.isFile())
        .sort((a, b) => b.info!.mtimeMs - a.info!.mtimeMs)) {
        const result = await launch(file);
        if (result !== undefined) return result;
      }
    }
  }
  throw new CodexUnavailable();
}
