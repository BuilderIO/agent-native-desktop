import { createComputerUseEnvironmentAtoms } from "@t3tools/client-runtime/state/computerUse";
import { mintMediaTicket } from "@t3tools/client-runtime/state/deviceHubAccess";
import {
  COMPUTER_USE_FRAME_ROUTE,
  type ComputerUseSession,
  type ComputerUseStatus,
} from "@t3tools/contracts/computerUse";
import { type EnvironmentId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Atom from "effect/reactivity/Atom";

import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "./atom-registry";
import { useEnvironmentQuery } from "./query";
import { environmentSession } from "./session";

export const computerUseEnvironment = createComputerUseEnvironmentAtoms(connectionAtomRuntime);

export interface ComputerUseFrameAccess {
  readonly base: string;
  /** Null when the connection authenticates with cookies instead of a media ticket. */
  readonly ticket: string | null;
  readonly expiresAtMillis: number | null;
}

// Frames are `<img>`-style fetches that cannot carry bearer or DPoP headers, so they ride a media
// ticket like the device hub does. The ticket is reusable until it expires.
const computerUseFrameAccessAtom = Atom.family((environmentId: EnvironmentId) =>
  connectionAtomRuntime
    .atom((get) => {
      const prepared = Option.getOrNull(
        get(environmentSession.preparedConnectionValueAtom(environmentId)),
      );
      if (prepared === null) return Effect.never;
      const base = new URL(COMPUTER_USE_FRAME_ROUTE, prepared.httpBaseUrl).toString();
      if (prepared.httpAuthorization === null) {
        return Effect.succeed<ComputerUseFrameAccess>({
          base,
          ticket: null,
          expiresAtMillis: null,
        });
      }
      return mintMediaTicket(prepared).pipe(
        Effect.map((ticket): ComputerUseFrameAccess => ({
          base,
          ticket: Redacted.value(ticket.ticket),
          expiresAtMillis: DateTime.toEpochMillis(ticket.expiresAt),
        })),
      );
    })
    .pipe(
      Atom.setIdleTTL(60_000),
      Atom.withLabel(`mobile-computer-use-frame-access:${environmentId}`),
    ),
);

export function useComputerUseFrameAccess(environmentId: EnvironmentId, enabled: boolean) {
  const query = useEnvironmentQuery(enabled ? computerUseFrameAccessAtom(environmentId) : null);
  return { access: query.error === null ? query.data : null, refresh: query.refresh };
}

export function computerUseFrameUrl(
  access: ComputerUseFrameAccess,
  threadId: ThreadId,
  frameSeq: number,
): string {
  const url = new URL(access.base);
  url.searchParams.set("threadId", threadId);
  url.searchParams.set("seq", String(frameSeq));
  if (access.ticket !== null) url.searchParams.set("wsTicket", access.ticket);
  return url.toString();
}

/**
 * The host's computer-use state: its permission status and every thread's session. Off (null
 * data, no subscription) where the host does not offer computer use.
 */
export function useComputerUseState(environmentId: EnvironmentId | null, enabled: boolean) {
  return useEnvironmentQuery(
    enabled && environmentId !== null
      ? computerUseEnvironment.state({ environmentId, input: {} })
      : null,
  );
}

export interface ThreadComputerUse {
  readonly status: ComputerUseStatus | null;
  readonly session: ComputerUseSession | null;
}

export function useThreadComputerUse(
  environmentId: EnvironmentId | null,
  threadId: ThreadId,
  enabled: boolean,
): ThreadComputerUse {
  const state = useComputerUseState(environmentId, enabled);
  return {
    status: state.data?.status ?? null,
    session: state.data?.sessions.find((session) => session.threadId === threadId) ?? null,
  };
}

// Draft keys whose next send was started with "Use my computer", so the thread is armed once it
// exists. In memory only: an app restart drops the choice and the first action asks instead.
const computerUsePrearmAtom = Atom.make<Record<string, boolean>>({}).pipe(
  Atom.withLabel("mobile:computer-use-prearm"),
);

export function requestComputerUsePrearm(draftKey: string): void {
  appAtomRegistry.set(computerUsePrearmAtom, {
    ...appAtomRegistry.get(computerUsePrearmAtom),
    [draftKey]: true,
  });
}

export function isComputerUsePrearmRequested(draftKey: string): boolean {
  return appAtomRegistry.get(computerUsePrearmAtom)[draftKey] === true;
}

export function clearComputerUsePrearm(draftKey: string): void {
  const { [draftKey]: _cleared, ...rest } = appAtomRegistry.get(computerUsePrearmAtom);
  appAtomRegistry.set(computerUsePrearmAtom, rest);
}
