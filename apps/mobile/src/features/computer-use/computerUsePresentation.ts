import type { ComputerUseSession, ComputerUseStatus } from "@t3tools/contracts/computerUse";

/** A frame refetch is a JPEG over HTTP, so the thumbnail never advances faster than this. */
export const COMPUTER_USE_FRAME_INTERVAL_MS = 1_000;

/**
 * The draft text "Use my computer" starts. The prefix is what tells the agent to reach for the
 * computer-use tools; `startsWithComputerUsePrompt` keeps the pre-arm honest if the user deletes it.
 */
export const COMPUTER_USE_PROMPT_PREFIX = "Use my computer to ";

export type ComputerUseBannerKind = "approval" | "controlling";

/**
 * `waiting` without `pending` is a stale frame of the stream, so approval is decided by `pending`
 * alone. A stopped or unarmed session shows nothing: Stop must leave no controlling banner behind.
 */
export function computerUseBannerKind(
  session: ComputerUseSession | null,
): ComputerUseBannerKind | null {
  if (session === null) return null;
  if (session.pending !== null) return "approval";
  if (session.armed && session.status !== "stopped") return "controlling";
  return null;
}

export function startsWithComputerUsePrompt(text: string): boolean {
  return text.startsWith(COMPUTER_USE_PROMPT_PREFIX);
}

/** Puts the prefix on an existing draft without repeating it. */
export function withComputerUsePrompt(text: string): string {
  return startsWithComputerUsePrompt(text) ? text : `${COMPUTER_USE_PROMPT_PREFIX}${text}`;
}

/** Milliseconds until the next frame may be shown; 0 when it may be shown now. */
export function nextFrameDelayMs(
  now: number,
  lastShownAt: number | null,
  intervalMs: number = COMPUTER_USE_FRAME_INTERVAL_MS,
): number {
  if (lastShownAt === null) return 0;
  return Math.max(0, lastShownAt + intervalMs - now);
}

export type ComputerUsePermissionRow = "accessibility" | "screenRecording";

export interface ComputerUseHostReadiness {
  readonly kind: "ready" | "needs-permissions" | "unavailable" | "unsupported";
  /** Permissions the host still needs, so the page can name them and point at the Mac. */
  readonly missing: ReadonlyArray<ComputerUsePermissionRow>;
}

/**
 * `unknown` counts as missing: the Mac has not confirmed the grant, and the page must not read
 * a failed probe as ready.
 */
export function computerUseHostReadiness(status: ComputerUseStatus): ComputerUseHostReadiness {
  if (status.availability === "unsupported") return { kind: "unsupported", missing: [] };
  if (status.availability === "unavailable") return { kind: "unavailable", missing: [] };
  const missing: ComputerUsePermissionRow[] = [];
  if (status.permissions.accessibility !== "granted") missing.push("accessibility");
  if (status.permissions.screenRecording !== "granted") missing.push("screenRecording");
  return { kind: missing.length === 0 ? "ready" : "needs-permissions", missing };
}

interface ComputerUseServerConfig {
  readonly environment: { readonly capabilities: { readonly computerUse?: boolean } };
  readonly settings: { readonly enableComputerUse: boolean };
}

/**
 * Whether the host can run computer use at all. Older servers and non-Mac hosts never send the
 * capability, so all of its controls stay hidden. The Stop control keys off this, not the
 * setting: turning the setting off mid-session must not strand a running agent without Stop.
 */
export function supportsComputerUse(serverConfig: ComputerUseServerConfig | null): boolean {
  return serverConfig?.environment.capabilities.computerUse === true;
}

/** Whether new computer-use work can start: the host supports it and has it switched on. */
export function computerUseOffered(serverConfig: ComputerUseServerConfig | null): boolean {
  return supportsComputerUse(serverConfig) && serverConfig?.settings.enableComputerUse === true;
}
