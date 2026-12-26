import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useSyncExternalStore } from "react";

export type BuilderSignInPhase = "idle" | "preparing" | "waiting" | "expired";

export interface BuilderSignIn {
  readonly subscribe: (listener: () => void) => () => void;
  readonly getPhase: () => BuilderSignInPhase;
  /** Starts an attempt; every earlier attempt and its expiry timer stop mattering. */
  readonly begin: () => number;
  /** The server accepted `attempt`; its callback window closes after `expiresInMs`. */
  readonly waiting: (attempt: number, expiresInMs: number) => void;
  /** `attempt` never reached sign-in. */
  readonly abandon: (attempt: number) => void;
  readonly reset: () => void;
}

/**
 * The sign-in phase of one environment, shared by every Builder.io row. The server drops an
 * unfinished sign-in silently when its callback window closes, so the client must expire it too.
 * Every transition names its attempt, so a late timer or result cannot overwrite a newer one.
 */
export function createBuilderSignIn(): BuilderSignIn {
  let phase: BuilderSignInPhase = "idle";
  let current = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const listeners = new Set<() => void>();

  const setPhase = (next: BuilderSignInPhase) => {
    if (next === phase) return;
    phase = next;
    for (const listener of listeners) listener();
  };
  const supersede = () => {
    clearTimeout(timer);
    timer = undefined;
    return ++current;
  };

  return {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    getPhase: () => phase,
    begin: () => {
      const attempt = supersede();
      setPhase("preparing");
      return attempt;
    },
    waiting: (attempt, expiresInMs) => {
      if (attempt !== current) return;
      setPhase("waiting");
      timer = setTimeout(() => {
        if (attempt !== current) return;
        timer = undefined;
        setPhase("expired");
      }, expiresInMs);
    },
    abandon: (attempt) => {
      if (attempt !== current) return;
      supersede();
      setPhase("idle");
    },
    reset: () => {
      supersede();
      setPhase("idle");
    },
  };
}

const byEnvironment = new Map<EnvironmentId, BuilderSignIn>();

export function useBuilderSignIn(environmentId: EnvironmentId) {
  let signIn = byEnvironment.get(environmentId);
  if (signIn === undefined) {
    signIn = createBuilderSignIn();
    byEnvironment.set(environmentId, signIn);
  }
  const phase = useSyncExternalStore(signIn.subscribe, signIn.getPhase);
  return { signIn, phase };
}
