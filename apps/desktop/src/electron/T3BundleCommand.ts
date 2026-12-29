// oxlint-disable effecttsgo/node-builtin-import -- Standalone packaging invokes native macOS tools.
import * as NodeAsyncHooks from "node:async_hooks";
import * as NodeChildProcess from "node:child_process";
import * as NodeUtil from "node:util";

const exec = NodeUtil.promisify(NodeChildProcess.execFile);
const staging = new NodeAsyncHooks.AsyncLocalStorage<AbortSignal>();

// Leave time inside the ten-minute manage-app request for replacement, rollback and verification.
export function withBundleDeadline<T>(stage: () => Promise<T>, timeout = 8 * 60_000) {
  return staging.run(AbortSignal.timeout(timeout), stage);
}

export function runBundleCommand(file: string, args: string[], options = { timeout: 600_000 }) {
  return exec(file, args, { ...options, signal: staging.getStore(), killSignal: "SIGKILL" });
}
