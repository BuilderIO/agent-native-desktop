import { describe, expect, it } from "vite-plus/test";
import { updateButtonEmphasis, updateButtonLabel } from "./settings-copy.ts";

// Expected copy from the current Clips app's renderUpdateControl (app.tsx ~7990-8040):
// downloaded/ready -> "Restart to install" (primary), otherwise "Check now".
describe("settings update control copy", () => {
  it("labels the ready update control Restart to install, not Install", () => {
    expect(updateButtonLabel("install")).toBe("Restart to install");
    expect(updateButtonLabel("check")).toBe("Check now");
  });

  it("gives the ready update control the source's primary emphasis", () => {
    expect(updateButtonEmphasis("install")).toBe("primary");
    expect(updateButtonEmphasis("check")).toBe("soft");
  });
});
