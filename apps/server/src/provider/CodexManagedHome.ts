import * as HostProcess from "@t3tools/shared/HostProcess";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { CodexSettings } from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import { resolveCodexHomeLayout } from "./Drivers/CodexHomeLayout.ts";

export const resolveManagedCodexHomeLayout = Effect.fn("resolveManagedCodexHomeLayout")(function* (
  stateDir: string,
  instanceId: ProviderInstanceId,
  config: CodexSettings,
) {
  const path = yield* Path.Path;
  const root = (yield* HostProcess.Environment).AGENT_NATIVE_PROFILE_ROOT?.trim();
  // Dev builds can keep server data outside the profile. Account credentials stay inside.
  const relative = root ? path.relative(root, stateDir) : "";
  const accountRoot =
    root && (path.isAbsolute(relative) || relative === ".." || relative.startsWith(".." + path.sep))
      ? path.join(root, "userdata")
      : stateDir;
  return yield* resolveCodexHomeLayout({
    ...config,
    shadowHomePath:
      config.shadowHomePath.trim() ||
      (instanceId === "codex"
        ? ""
        : path.join(accountRoot, "providers", "codex", instanceId, "shadow")),
  });
});

// An isolated CLI switch saves the account choice without persisting machine paths.
// Status, chat and the provider terminal must reconstruct the same account.
export const resolveCodexInstanceHomeLayout = Effect.fn("resolveCodexInstanceHomeLayout")(
  function* (stateDir: string, instanceId: ProviderInstanceId, config: CodexSettings) {
    if (
      (config.setupMode === "managed" || config.switchedFromChatGpt) &&
      (yield* HostProcess.Environment).AGENT_NATIVE_PROFILE_ROOT?.trim()
    ) {
      return yield* resolveManagedCodexHomeLayout(stateDir, instanceId, config);
    }
    return yield* resolveCodexHomeLayout(config);
  },
);
