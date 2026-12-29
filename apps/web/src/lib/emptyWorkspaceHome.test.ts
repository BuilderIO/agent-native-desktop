import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { resolveEmptyWorkspaceHome } from "./emptyWorkspaceHome";

const local = "local" as EnvironmentId;

describe("resolveEmptyWorkspaceHome", () => {
  it("never calls the workspace empty before the shells have arrived", () => {
    expect(
      resolveEmptyWorkspaceHome({
        bootstrapped: false,
        scratchEnvironmentId: null,
        scratchFailed: false,
      }),
    ).toBe("waiting");
    expect(
      resolveEmptyWorkspaceHome({
        bootstrapped: false,
        scratchEnvironmentId: local,
        scratchFailed: false,
      }),
    ).toBe("waiting");
  });

  it("opens the no-project chat instead of the add-project hero when one can be hosted", () => {
    expect(
      resolveEmptyWorkspaceHome({
        bootstrapped: true,
        scratchEnvironmentId: local,
        scratchFailed: false,
      }),
    ).toBe("open-scratch");
  });

  it("falls back to adding a project when nothing can host a no-project chat or opening it failed", () => {
    expect(
      resolveEmptyWorkspaceHome({
        bootstrapped: true,
        scratchEnvironmentId: null,
        scratchFailed: false,
      }),
    ).toBe("add-project");
    expect(
      resolveEmptyWorkspaceHome({
        bootstrapped: true,
        scratchEnvironmentId: local,
        scratchFailed: true,
      }),
    ).toBe("add-project");
  });
});
