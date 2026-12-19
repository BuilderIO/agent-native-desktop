import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import * as Exits from "./DesktopProcessExits.ts";

const expected = new Set([77, 78]);

beforeEach(() => Exits.resetProcessExitsForTest());

describe("DesktopProcessExits", () => {
  it("keeps closed pairs for crashes and drops clean or unknown reasons", () => {
    Exits.recordRendererProcessGone("oom");
    Exits.recordRendererProcessGone("clean-exit");
    Exits.recordRendererProcessGone("/Users/someone/secret");
    Exits.recordChildProcessGone("GPU", "crashed");
    Exits.recordChildProcessGone("Utility", "launch-failed");
    Exits.recordChildProcessGone("Utility", "clean-exit");
    Exits.recordChildProcessGone("Pepper Plugin", "crashed");
    expect(Exits.drainProcessExits()).toEqual([
      { source: "renderer_process_gone", errorCategory: "oom" },
      { source: "gpu_process_gone", errorCategory: "crashed" },
      { source: "utility_process_gone", errorCategory: "launch-failed" },
    ]);
    expect(Exits.drainProcessExits()).toEqual([]);
  });

  it("records unexpected backend exits without the exit code", () => {
    Exits.recordBackendExit(1, expected);
    Exits.recordBackendExit(139, expected);
    Exits.recordBackendExit(undefined, expected);
    Exits.recordBackendExit(0, expected);
    Exits.recordBackendExit(77, expected);
    Exits.recordBackendExit(78, expected);
    expect(Exits.drainProcessExits()).toEqual([
      { source: "backend_exited", errorCategory: "nonzero_exit" },
      { source: "backend_exited", errorCategory: "no_exit_code" },
    ]);
  });

  it("coalesces a crash loop, nudges the listener once and stops at quit", () => {
    const nudge = vi.fn();
    Exits.onProcessExitRecorded(nudge);
    for (let index = 0; index < 20; index++) Exits.recordRendererProcessGone("crashed");
    expect(nudge).toHaveBeenCalledTimes(1);
    expect(Exits.drainProcessExits()).toHaveLength(1);
    Exits.stopRecordingProcessExits();
    Exits.recordRendererProcessGone("killed");
    expect(Exits.drainProcessExits()).toEqual([]);
  });
});
