// @effect-diagnostics nodeBuiltinImport:off -- This host adapter owns local files, subprocesses, and Electron protocol callbacks outside Effect.
import * as NodeChildProcess from "node:child_process";

export function buildEnvironment(): NodeJS.ProcessEnv {
  return Object.fromEntries(
    ["PATH", "HOME", "TMPDIR", "USERPROFILE", "SYSTEMROOT", "COMSPEC"].flatMap((key) =>
      process.env[key] ? [[key, process.env[key]]] : [],
    ),
  );
}

export function createCommandRunner(platform: NodeJS.Platform) {
  return async function runCommand(
    command: string,
    args: string[],
    cwd: string,
    env: NodeJS.ProcessEnv = buildEnvironment(),
    maxOutputBytes = 1_000_000,
    signal?: AbortSignal,
  ): Promise<string> {
    const timeout = AbortSignal.timeout(10 * 60_000);
    const cancellation = signal ? AbortSignal.any([signal, timeout]) : timeout;
    return new Promise((resolve, reject) => {
      const child = NodeChildProcess.spawn(command, args, {
        cwd,
        env,
        detached: platform !== "win32",
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "",
        diagnostic = "",
        overflow = false;
      let cancelled = false;
      const stop = () => {
        cancelled = true;
        if (child.pid && platform !== "win32") {
          try {
            process.kill(-child.pid, "SIGTERM");
          } catch (error) {
            if (!(error instanceof Error && "code" in error && error.code === "ESRCH"))
              reject(error);
          }
        } else child.kill("SIGTERM");
      };
      cancellation.addEventListener("abort", stop, { once: true });
      if (cancellation.aborted) stop();
      child.stdout.on("data", (chunk: Buffer) => {
        stdout += chunk.toString();
        if (stdout.length > maxOutputBytes) {
          overflow = true;
          stdout = stdout.slice(-maxOutputBytes);
        }
      });
      child.stderr.on("data", (chunk: Buffer) => {
        diagnostic = (diagnostic + chunk.toString()).slice(-12000);
      });
      child.on("error", (error) => {
        reject(error);
      });
      child.on("close", (code) => {
        cancellation.removeEventListener("abort", stop);
        if (cancelled) reject(new Error("App build cancelled or timed out"));
        else if (code !== 0)
          reject(new Error(`${command} failed (${code}): ${diagnostic || stdout.slice(-12000)}`));
        else if (overflow)
          reject(new Error(`${command} ${args[0] ?? ""} output exceeded its limit`));
        else resolve(stdout.trim());
      });
    });
  };
}
export type CommandRunner = ReturnType<typeof createCommandRunner>;
