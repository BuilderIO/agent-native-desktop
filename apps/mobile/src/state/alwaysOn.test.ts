import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { deriveAlwaysOnStatus } from "./alwaysOnStatus";

function machine(
  id: string,
  options: {
    readonly phase?: string;
    readonly alwaysOn?: boolean;
    readonly enabled?: boolean;
    readonly loaded?: boolean;
  } = {},
) {
  const {
    phase = "connected",
    alwaysOn,
    enabled = DEFAULT_SERVER_SETTINGS.alwaysOnAgentEnabled,
    loaded = true,
  } = options;
  return {
    environmentId: id as EnvironmentId,
    label: `Mac ${id}`,
    connection: { phase },
    serverConfig: loaded
      ? {
          environment: { capabilities: alwaysOn === undefined ? {} : { alwaysOn } },
          settings: { alwaysOnAgentEnabled: enabled },
        }
      : null,
  };
}

describe("deriveAlwaysOnStatus", () => {
  it("is none until a machine is connected and has reported its config", () => {
    expect(deriveAlwaysOnStatus([])).toEqual({ kind: "none" });
    expect(deriveAlwaysOnStatus([machine("m4", { phase: "connecting", alwaysOn: true })])).toEqual({
      kind: "none",
    });
    expect(deriveAlwaysOnStatus([machine("m4", { loaded: false })])).toEqual({ kind: "none" });
  });

  it("names the machine that predates the Agent instead of hiding it", () => {
    expect(deriveAlwaysOnStatus([machine("m4")])).toEqual({ kind: "unsupported", label: "Mac m4" });
  });

  it("shows Assistant on a supported machine that opts in", () => {
    expect(deriveAlwaysOnStatus([machine("m4", { alwaysOn: true, enabled: true })])).toEqual({
      kind: "ready",
      environmentId: "m4",
    });
  });

  it("reports a supported machine as off with default server settings", () => {
    expect(deriveAlwaysOnStatus([machine("m4", { alwaysOn: true })])).toEqual({
      kind: "off",
      environmentId: "m4",
      label: "Mac m4",
    });
  });

  it("prefers a machine that runs the Agent over older or switched-off ones", () => {
    expect(
      deriveAlwaysOnStatus([
        machine("old"),
        machine("off", { alwaysOn: true, enabled: false }),
        machine("m5", { alwaysOn: true, enabled: true }),
      ]),
    ).toEqual({ kind: "ready", environmentId: "m5" });
  });
});
