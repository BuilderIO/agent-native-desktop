import { T3_APP_NAME } from "@agent-native/shell/appNames";
import type { ServerProvider } from "@t3tools/contracts";
import { msg } from "gt-react";

import { m, type MessageResolver } from "../../i18n/messages";
import type { BuilderSignInPhase } from "./builderSignIn";

export type BuilderConnectionState =
  | "not-connected"
  | "preparing"
  | "waiting"
  | "expired"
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
export function deriveBuilderConnection(
  input: {
    readonly instanceConfigured: boolean;
    readonly provider: ServerProvider | undefined;
    readonly phase: BuilderSignInPhase;
  },
  resolve: MessageResolver = m,
): BuilderConnection {
  if (input.phase === "preparing") {
    return {
      state: "preparing",
      label: resolve(msg("Getting ready")),
      description: resolve(msg("Setting up Builder.io. The first time can take a minute.")),
    };
  }
  if (!input.instanceConfigured) {
    if (input.phase === "waiting") {
      return {
        state: "waiting",
        label: resolve(msg("Waiting for sign-in")),
        description: resolve(msg("Finish signing in to Builder.io in your browser.")),
      };
    }
    if (input.phase === "expired") {
      return {
        state: "expired",
        label: resolve(msg("Sign-in timed out")),
        description: resolve(msg("Builder.io sign-in was not finished in time. Try again.")),
      };
    }
    return {
      state: "not-connected",
      label: resolve(msg("Not connected")),
      description: resolve(msg("Sign in with your Builder.io account to use its models.")),
    };
  }
  if (input.provider === undefined) {
    return {
      state: "connecting",
      label: resolve(msg("Connecting")),
      description: resolve(msg("Checking your connection.")),
    };
  }
  if (input.provider.status === "ready" && input.provider.enabled) {
    return {
      state: "connected",
      label: resolve(msg("Connected")),
      description: resolve(
        msg`Choose Builder.io models in Agent Native chats. ${{ appName: T3_APP_NAME }} has separate agent settings and doesn’t inherit this connection.`,
      ),
    };
  }
  return {
    state: "needs-attention",
    label: resolve(msg("Needs attention")),
    description: resolve(msg("Builder.io is not responding. Reconnect to fix it.")),
  };
}
