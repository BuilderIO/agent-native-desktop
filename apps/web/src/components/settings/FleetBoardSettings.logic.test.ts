import {
  DEFAULT_FLEET_BOARD_PREFERENCES,
  type FleetBoardConnectionStatus,
} from "@t3tools/contracts/fleetBoard";
import { describe, expect, it } from "vite-plus/test";

import {
  buildFleetBoardConnectPayload,
  formatFleetBoardStatusLabel,
  resolveFleetBoardJoinPreview,
} from "./FleetBoardSettings.logic";

describe("FleetBoardSettings.logic", () => {
  it("parses a pasted 1-line `board join` command and previews host + provenance", () => {
    const preview = resolveFleetBoardJoinPreview(
      "board join https://fleet.team.dev fbt_scoped_abc --actor claude-code --human Sami",
      "",
      "",
    );
    expect(preview).toEqual({
      valid: true,
      boardHost: "fleet.team.dev",
      boardUrl: "https://fleet.team.dev",
      actorName: "claude-code",
      humanName: "Sami",
      provenancePreview: "claude-code via Sami",
      error: null,
    });
  });

  it("lets explicit actor/human overrides supersede parsed flags in the connect payload", () => {
    const payload = buildFleetBoardConnectPayload(
      "board join https://fleet.team.dev fbt_scoped_abc --actor codex --human Alex",
      "cursor-local",
      "Sid",
    );
    expect(payload).toEqual({
      joinCommand: "board join https://fleet.team.dev fbt_scoped_abc --actor codex --human Alex",
      actorName: "cursor-local",
      humanName: "Sid",
    });
  });

  it("returns validation guidance for malformed, insecure remote HTTP, or credentialed join commands", () => {
    const preview = resolveFleetBoardJoinPreview("not-a-valid-join", "", "");
    expect(preview.valid).toBe(false);
    expect(preview.error).toContain("board join");
    expect(buildFleetBoardConnectPayload("not-a-valid-join", "", "")).toBeNull();

    expect(
      resolveFleetBoardJoinPreview("board join http://fleet.team.dev tok_plain_http", "", "").valid,
    ).toBe(false);
    expect(
      resolveFleetBoardJoinPreview(
        "board join https://alice:secret@fleet.team.dev tok_userinfo",
        "",
        "",
      ).valid,
    ).toBe(false);
    expect(
      resolveFleetBoardJoinPreview("board join http://127.0.0.1:4100 tok_local", "", "").valid,
    ).toBe(true);
  });

  it("formats connection status labels clearly", () => {
    const base: FleetBoardConnectionStatus = {
      state: "disconnected",
      boardUrl: null,
      humanName: null,
      actorName: null,
      provenance: null,
      host: null,
      harness: "t3-code",
      preferences: DEFAULT_FLEET_BOARD_PREFERENCES,
      hasToken: false,
      connectedAt: null,
      lastHeartbeatAt: null,
      lastMentionPollAt: null,
      pendingSteerCount: 0,
      lastError: null,
    };

    expect(formatFleetBoardStatusLabel(base)).toBe("Not connected");
    expect(
      formatFleetBoardStatusLabel({
        ...base,
        state: "connected",
        provenance: "codex via Sami",
      }),
    ).toBe("Connected as codex via Sami");
    expect(
      formatFleetBoardStatusLabel({
        ...base,
        state: "error",
        provenance: "codex via Sami",
      }),
    ).toBe("Reconnect needed (codex via Sami)");
  });
});
