import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  FLEET_BOARD_HEARTBEAT_CANONICAL_KEYS,
  FLEET_BOARD_HEARTBEAT_GOLDEN_FIXTURES,
  FleetBoardPresenceHeartbeat,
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

    it("rejects non-http URLs, remote plain HTTP URLs, URL userinfo, and missing tokens", () => {
      expect(parseFleetBoardJoinCommand("board join javascript:alert(1) tok")).toBeNull();
      expect(parseFleetBoardJoinCommand("board join http://fleet.example.com tok")).toBeNull();
      expect(
        parseFleetBoardJoinCommand("http://fleet.example.com/join?token=tok_insecure"),
      ).toBeNull();
      expect(
        parseFleetBoardJoinCommand("board join https://user:pass@fleet.example.com tok"),
      ).toBeNull();
      expect(
        parseFleetBoardJoinCommand("https://user:pass@fleet.example.com/join?token=tok_creds"),
      ).toBeNull();
      expect(parseFleetBoardJoinCommand("board join https://fleet.example.com")).toBeNull();
      expect(parseFleetBoardJoinCommand("   ")).toBeNull();
    });

    it("allows plain HTTP join inputs for loopback development hosts", () => {
      expect(parseFleetBoardJoinCommand("board join http://localhost:4100 tok_local")).toEqual({
        boardUrl: "http://localhost:4100",
        token: "tok_local",
      });
      expect(parseFleetBoardJoinCommand("board join http://[::1]:4100 tok_v6")).toEqual({
        boardUrl: "http://[::1]:4100",
        token: "tok_v6",
      });
      expect(parseFleetBoardJoinCommand("http://127.0.0.1:4100/join?token=tok_loopback")).toEqual({
        boardUrl: "http://127.0.0.1:4100",
        token: "tok_loopback",
      });
    });
  });

  describe("normalizeFleetBoardUrl and provenance", () => {
    it("strips query params, hash, and trailing slashes", () => {
      expect(normalizeFleetBoardUrl("https://fleet.example.com/api/?foo=bar#sec")).toBe(
        "https://fleet.example.com/api",
      );
      expect(normalizeFleetBoardUrl("ftp://fleet.example.com")).toBeNull();
    });

    it("rejects plain http URLs except loopback hosts", () => {
      expect(normalizeFleetBoardUrl("http://fleet.example.com")).toBeNull();
      expect(normalizeFleetBoardUrl("http://10.0.0.15:4100/fleet")).toBeNull();
      expect(normalizeFleetBoardUrl("http://127.0.0.1:4100/fleet/")).toBe(
        "http://127.0.0.1:4100/fleet",
      );
      expect(normalizeFleetBoardUrl("http://localhost:4100/")).toBe("http://localhost:4100");
      expect(normalizeFleetBoardUrl("http://[::1]:4100/")).toBe("http://[::1]:4100");
    });

    it("rejects URLs containing username or password userinfo", () => {
      expect(normalizeFleetBoardUrl("https://alice:secret@fleet.example.com")).toBeNull();
      expect(normalizeFleetBoardUrl("https://alice@fleet.example.com")).toBeNull();
      expect(normalizeFleetBoardUrl("https://:secret@fleet.example.com")).toBeNull();
      expect(normalizeFleetBoardUrl("http://alice:secret@127.0.0.1:4100")).toBeNull();
    });

    it("formats actor via human provenance", () => {
      expect(formatFleetBoardProvenance("claude-code", "Sami")).toBe("claude-code via Sami");
    });

    it("encodes FleetBoardPresenceHeartbeat with the exact canonical @agent-native/fleet keys", () => {
      const decode = Schema.decodeUnknownSync(Schema.toCodecJson(FleetBoardPresenceHeartbeat));
      const encode = Schema.encodeSync(Schema.toCodecJson(FleetBoardPresenceHeartbeat));
      for (const fixture of Object.values(FLEET_BOARD_HEARTBEAT_GOLDEN_FIXTURES)) {
        const decoded = decode(fixture);
        const encoded = encode(decoded) as Record<string, unknown>;
        expect(Object.keys(encoded).sort()).toEqual([...FLEET_BOARD_HEARTBEAT_CANONICAL_KEYS]);
        expect(encoded).not.toHaveProperty("actorName");
        expect(encoded).not.toHaveProperty("humanName");
        expect(encoded).not.toHaveProperty("owned_paths");
        expect(encoded).not.toHaveProperty("repo");
        expect(encoded).not.toHaveProperty("branch");
        expect(encoded).not.toHaveProperty("worktree");
      }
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
