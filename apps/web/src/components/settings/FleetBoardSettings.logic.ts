import { mSource, msg } from "gt-react";
import type { MessageResolver as M } from "../../i18n/messages";
import {
  type FleetBoardConnectInput,
  type FleetBoardConnectionStatus,
  formatFleetBoardProvenance,
  parseFleetBoardJoinCommand,
} from "@t3tools/contracts/fleetBoard";

export interface FleetBoardJoinPreview {
  readonly valid: boolean;
  readonly boardHost: string | null;
  readonly boardUrl: string | null;
  readonly actorName: string | null;
  readonly humanName: string | null;
  readonly provenancePreview: string | null;
  readonly error: string | null;
}

export function resolveFleetBoardJoinPreview(
  rawJoinInput: string,
  actorOverride: string,
  humanOverride: string,
  m: M = mSource,
): FleetBoardJoinPreview {
  const trimmed = rawJoinInput.trim();
  if (trimmed.length === 0) {
    return {
      valid: false,
      boardHost: null,
      boardUrl: null,
      actorName: actorOverride.trim() || null,
      humanName: humanOverride.trim() || null,
      provenancePreview: null,
      error: null,
    };
  }

  const parsed = parseFleetBoardJoinCommand(trimmed);
  if (parsed === null) {
    return {
      valid: false,
      boardHost: null,
      boardUrl: null,
      actorName: actorOverride.trim() || null,
      humanName: humanOverride.trim() || null,
      provenancePreview: null,
      error: m(msg("Paste `board join <url> <token>` or a Fleet Board join URL from /agents.")),
    };
  }

  let boardHost: string | null = null;
  try {
    boardHost = new URL(parsed.boardUrl).host;
  } catch {
    boardHost = parsed.boardUrl;
  }

  const actorName = actorOverride.trim() || parsed.actorName || null;
  const humanName = humanOverride.trim() || parsed.humanName || null;
  const provenancePreview =
    actorName && humanName ? formatFleetBoardProvenance(actorName, humanName) : null;

  return {
    valid: true,
    boardHost,
    boardUrl: parsed.boardUrl,
    actorName,
    humanName,
    provenancePreview,
    error: null,
  };
}

export function buildFleetBoardConnectPayload(
  rawJoinInput: string,
  actorOverride: string,
  humanOverride: string,
): FleetBoardConnectInput | null {
  const trimmed = rawJoinInput.trim();
  if (parseFleetBoardJoinCommand(trimmed) === null) return null;
  const actorName = actorOverride.trim();
  const humanName = humanOverride.trim();
  return {
    joinCommand: trimmed,
    ...(actorName.length > 0 ? { actorName } : {}),
    ...(humanName.length > 0 ? { humanName } : {}),
  };
}

export function formatFleetBoardStatusLabel(
  status: FleetBoardConnectionStatus,
  m: M = mSource,
): string {
  if (status.state === "connected") {
    return status.provenance
      ? m(msg`Connected as ${{ provenance: status.provenance }}`)
      : m(msg("Connected"));
  }
  if (status.state === "error") {
    return status.provenance
      ? m(msg`Reconnect needed (${{ provenance: status.provenance }})`)
      : m(msg("Connection error"));
  }
  return m(msg("Not connected"));
}
