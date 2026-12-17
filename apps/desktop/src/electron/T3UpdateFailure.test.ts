import { describe, expect, it, vi } from "vite-plus/test";
import { describeT3UpdateFailure, logT3UpdateFailure } from "./T3UpdateFailure.ts";

describe("describeT3UpdateFailure", () => {
  it("shows the real cause when a dirty draft blocks the update", () => {
    const error = new Error(
      "Discard or save your draft and clear staged changes before switching versions.",
    );
    expect(describeT3UpdateFailure(error)).toBe(error.message);
  });

  it("shows a merge conflict instead of the connection hint", () => {
    expect(
      describeT3UpdateFailure(
        new Error("Could not merge saved changes with the T3 update. Check for conflicts."),
      ),
    ).toMatch(/conflicts/);
  });

  it("uses the recorded launcher error when the update only reports incomplete", () => {
    expect(
      describeT3UpdateFailure(new Error("Update incomplete"), "Could not open the saved edition."),
    ).toBe("Could not open the saved edition.");
  });

  it("hides raw tool output behind the generic hint", () => {
    expect(describeT3UpdateFailure(new Error("fatal: git exploded at /Users/x"))).toBe(
      "Check your connection and save your changes, then try again.",
    );
  });

  it("logs the full error", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const error = new Error("boom");
    logT3UpdateFailure(error);
    expect(spy).toHaveBeenCalledWith("[t3-update] Could not update T3", error);
    spy.mockRestore();
  });
});
