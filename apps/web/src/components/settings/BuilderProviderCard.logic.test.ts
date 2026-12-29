import type { ServerProvider } from "@t3tools/contracts/server";
import { describe, expect, it } from "vite-plus/test";

import { deriveBuilderConnection } from "./BuilderProviderCard.logic";

const provider = (patch: Partial<ServerProvider>) =>
  ({ enabled: true, status: "ready", ...patch }) as ServerProvider;

describe("deriveBuilderConnection", () => {
  it("offers sign-in until an instance exists", () => {
    expect(
      deriveBuilderConnection({ instanceConfigured: false, provider: undefined, phase: "idle" })
        .state,
    ).toBe("not-connected");
    expect(
      deriveBuilderConnection({ instanceConfigured: false, provider: undefined, phase: "waiting" })
        .state,
    ).toBe("waiting");
    expect(
      deriveBuilderConnection({
        instanceConfigured: false,
        provider: undefined,
        phase: "preparing",
      }).state,
    ).toBe("preparing");
    const expired = deriveBuilderConnection({
      instanceConfigured: false,
      provider: undefined,
      phase: "expired",
    });
    expect(expired.state).toBe("expired");
    expect(expired.label).not.toMatch(/waiting/i);
  });

  it("is connected only when the provider is ready", () => {
    const connected = deriveBuilderConnection({
      instanceConfigured: true,
      provider: provider({}),
      phase: "idle",
    });
    expect(connected.state).toBe("connected");
    expect(connected.description).toContain("T3 Code");
    expect(connected.description).toContain("Agent-Native chats");
    expect(connected.description).toContain("has its own agent settings");
    expect(
      deriveBuilderConnection({ instanceConfigured: true, provider: undefined, phase: "idle" })
        .state,
    ).toBe("connecting");
  });

  it("never repeats the provider's own message, which names the runtime", () => {
    const broken = provider({
      status: "error",
      message: "Pi CLI (`pi`) is not installed or not on PATH.",
    });
    const connection = deriveBuilderConnection({
      instanceConfigured: true,
      provider: broken,
      phase: "idle",
    });
    expect(connection.state).toBe("needs-attention");
    expect(JSON.stringify(connection)).not.toMatch(/\bpi\b/i);
  });
});
