import type { DesktopProcessExit } from "@t3tools/contracts";

/**
 * Unexpected Electron renderer, Electron child process and backend exits, kept as closed
 * `{ source, errorCategory }` pairs until a renderer reports them as `desktop.error`. Raw reasons,
 * exit codes, names, paths and ids never enter the ledger, so nothing else can leak out of it.
 */
const CRASH_REASONS: ReadonlySet<string> = new Set([
  "crashed",
  "oom",
  "killed",
  "abnormal-exit",
  "launch-failed",
  "integrity-failure",
]);

const MAX_LEDGER_ENTRIES = 16;

const entries = new Map<string, DesktopProcessExit>();
let listener: (() => void) | null = null;
let quitting = false;

function record(exit: DesktopProcessExit): void {
  if (quitting) return;
  const key = `${exit.source}:${exit.errorCategory}`;
  // Coalesced by pair, so a crash loop is one entry however often it repeats.
  if (entries.has(key) || entries.size >= MAX_LEDGER_ENTRIES) return;
  entries.set(key, exit);
  listener?.();
}

/** Any Electron renderer, including hosted app panes. `clean-exit` and unknown reasons are ignored. */
export function recordRendererProcessGone(reason: string): void {
  if (CRASH_REASONS.has(reason)) {
    record({ source: "renderer_process_gone", errorCategory: reason });
  }
}

/** GPU and utility processes; a renderer never reports here. */
export function recordChildProcessGone(type: string, reason: string): void {
  if (!CRASH_REASONS.has(reason)) return;
  if (type === "GPU") record({ source: "gpu_process_gone", errorCategory: reason });
  else if (type === "Utility") record({ source: "utility_process_gone", errorCategory: reason });
}

/** The backend ended on its own and is being restarted. Clean, lock and policy exits are expected. */
export function recordBackendExit(
  exitCode: number | undefined,
  expectedExitCodes: ReadonlySet<number>,
) {
  if (exitCode === 0 || (exitCode !== undefined && expectedExitCodes.has(exitCode))) return;
  record({
    source: "backend_exited",
    errorCategory: exitCode === undefined ? "no_exit_code" : "nonzero_exit",
  });
}

export function drainProcessExits(): ReadonlyArray<DesktopProcessExit> {
  const drained = [...entries.values()];
  entries.clear();
  return drained;
}

export function onProcessExitRecorded(next: (() => void) | null): void {
  listener = next;
}

/** An app quit ends its children on purpose. */
export function stopRecordingProcessExits(): void {
  quitting = true;
}

export function resetProcessExitsForTest(): void {
  entries.clear();
  listener = null;
  quitting = false;
}
