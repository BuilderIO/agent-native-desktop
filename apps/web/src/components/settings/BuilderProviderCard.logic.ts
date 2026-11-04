import type { ServerProvider } from "@t3tools/contracts";

export type BuilderConnectionState =
  | "not-connected"
  | "preparing"
  | "waiting"
  | "connecting"
  | "connected"
  | "needs-attention";

export interface BuilderConnection {
  readonly state: BuilderConnectionState;
  readonly label: string;
  readonly description: string;
}

/**
 * What the Builder.io row shows. A provider's own status text is never passed through: it names the
 * runtime underneath, which users never see.
 */
export function deriveBuilderConnection(input: {
  readonly instanceConfigured: boolean;
  readonly provider: ServerProvider | undefined;
  readonly phase: "idle" | "preparing" | "waiting";
}): BuilderConnection {
  if (input.phase === "preparing") {
    return {
      state: "preparing",
      label: "Getting ready",
      description: "Setting up Builder.io. The first time can take a minute.",
    };
  }
  if (!input.instanceConfigured) {
    return input.phase === "waiting"
      ? {
          state: "waiting",
          label: "Waiting for sign-in",
          description: "Finish signing in to Builder.io in your browser.",
        }
      : {
          state: "not-connected",
          label: "Not connected",
          description: "Sign in with your Builder.io account to use its models.",
        };
  }
  if (input.provider === undefined) {
    return { state: "connecting", label: "Connecting", description: "Checking your connection." };
  }
  if (input.provider.status === "ready" && input.provider.enabled) {
    return {
      state: "connected",
      label: "Connected",
      description: "Builder.io models are available in the model picker.",
    };
  }
  return {
    state: "needs-attention",
    label: "Needs attention",
    description: "Builder.io is not responding. Reconnect to fix it.",
  };
}
