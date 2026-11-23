import { describe, expect, it } from "vite-plus/test";

import {
  formatFleetBoardProvenance,
  normalizeFleetBoardUrl,
  parseFleetBoardJoinCommand,
  planFleetBoardSteerDelivery,
} from "./fleetBoard.ts";

describe("fleetBoard contracts", () => {
  describe("parseFleetBoardJoinCommand", () => {
    it("parses a 1-line `board join <url> <token>` command with optional flags", () => {
      const parsed = parseFleetBoardJoinCommand(
        "board join https://fleet.example.com/ fbt_scoped_123 --actor codex-local --human Sami --host samis-mbp",
      );
      expect(parsed).toEqual({
        boardUrl: "https://fleet.example.com",
        token: "fbt_scoped_123",
        actorName: "codex-local",
        humanName: "Sami",
        host: "samis-mbp",
      });
    });

    it("parses `t3 board join` prefixed commands with quoted names", () => {
      const parsed = parseFleetBoardJoinCommand(
        "t3 board join https://board.team.dev/fleet tok_abc --human=\"Sid Patel\" --actor='claude-1'",
      );
      expect(parsed).toEqual({
        boardUrl: "https://board.team.dev/fleet",
        token: "tok_abc",
        actorName: "claude-1",
        humanName: "Sid Patel",
      });
    });

    it("parses a bare `<url> <token>` pair", () => {
      expect(parseFleetBoardJoinCommand("http://127.0.0.1:4100 tok_local")).toEqual({
        boardUrl: "http://127.0.0.1:4100",
        token: "tok_local",
      });
    });

    it("parses a join URL containing token and actor/human query parameters", () => {
      expect(
        parseFleetBoardJoinCommand(
          "https://fleet.example.com/join?token=tok_url_99&actor=cursor-dev&human=Alex",
        ),
      ).toEqual({
        boardUrl: "https://fleet.example.com",
        token: "tok_url_99",
        actorName: "cursor-dev",
        humanName: "Alex",
      });
    });

    it("rejects non-http URLs and missing tokens", () => {
      expect(parseFleetBoardJoinCommand("board join javascript:alert(1) tok")).toBeNull();
      expect(parseFleetBoardJoinCommand("board join https://fleet.example.com")).toBeNull();
      expect(parseFleetBoardJoinCommand("   ")).toBeNull();
    });
  });

  describe("normalizeFleetBoardUrl and provenance", () => {
    it("strips query params, hash, and trailing slashes", () => {
      expect(normalizeFleetBoardUrl("https://fleet.example.com/api/?foo=bar#sec")).toBe(
        "https://fleet.example.com/api",
      );
      expect(normalizeFleetBoardUrl("ftp://fleet.example.com")).toBeNull();
    });

    it("formats actor via human provenance", () => {
      expect(formatFleetBoardProvenance("claude-code", "Sami")).toBe("claude-code via Sami");
    });
  });

  describe("planFleetBoardSteerDelivery (Gas Town Crew rule)", () => {
    it("delivers immediately when no turn is active and never kills the session", () => {
      expect(
        planFleetBoardSteerDelivery(
          { urgency: "mention" },
          { isTurnActive: false, supportsActiveSteering: false },
        ),
      ).toEqual({ mode: "deliver_immediate", killsSession: false });
    });

    it("steers cleanly at tool boundaries for send_now when provider supports active steering", () => {
      expect(
        planFleetBoardSteerDelivery(
          { urgency: "send_now" },
          { isTurnActive: true, supportsActiveSteering: true },
        ),
      ).toEqual({ mode: "steer_at_tool_boundary", killsSession: false });
    });

    it("queues after the active turn for normal mentions or non-steering providers", () => {
      expect(
        planFleetBoardSteerDelivery(
          { urgency: "mention" },
          { isTurnActive: true, supportsActiveSteering: true },
        ),
      ).toEqual({ mode: "queue_after_turn", killsSession: false });

      expect(
        planFleetBoardSteerDelivery(
          { urgency: "send_now" },
          { isTurnActive: true, supportsActiveSteering: false },
        ),
      ).toEqual({ mode: "queue_after_turn", killsSession: false });
    });
  });
});
