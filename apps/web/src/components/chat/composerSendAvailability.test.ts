import { describe, expect, it } from "vite-plus/test";

import { composerUnavailableReason } from "./composerSendAvailability";

describe("composerUnavailableReason", () => {
  // A fresh app with no AI connected showed "Connect AI to send a message" in the placeholder and
  // "Environment disconnected" on the send control at the same time. The environment was fine; only
  // the label was wrong, and it names a cause the person cannot act on.
  it("does not blame the environment when the only reason is a missing provider", () => {
    expect(
      composerUnavailableReason({
        environmentUnavailable: false,
        projectSelectionRequired: false,
        noProviderAvailable: true,
      }),
    ).toBe("Connect AI to send a message");
  });

  it("names the project the person still has to choose", () => {
    expect(
      composerUnavailableReason({
        environmentUnavailable: false,
        projectSelectionRequired: true,
        noProviderAvailable: true,
      }),
    ).toBe("Choose a project above to start a thread");
  });

  it("keeps the environment's own copy for a real disconnect", () => {
    expect(
      composerUnavailableReason({
        environmentUnavailable: true,
        projectSelectionRequired: true,
        noProviderAvailable: true,
      }),
    ).toBeNull();
  });

  it("says nothing when nothing is wrong", () => {
    expect(
      composerUnavailableReason({
        environmentUnavailable: false,
        projectSelectionRequired: false,
        noProviderAvailable: false,
      }),
    ).toBeNull();
  });
});
