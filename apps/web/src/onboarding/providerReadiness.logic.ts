import type { ServerProvider } from "@t3tools/contracts/server";
import { isProviderCheckPending } from "@t3tools/client-runtime/state/provider-instance-display";
import type { ExecutionEnvironmentPlatformOs } from "@t3tools/contracts/environment";

import { ClaudeSettings, CodexSettings, type ServerSettings } from "@t3tools/contracts/settings";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const decodeClaudeSettings = Schema.decodeUnknownOption(ClaudeSettings);
const decodeCodexSettings = Schema.decodeUnknownOption(CodexSettings);
const SAFE_SHELL_BINARY_PATTERN = /^[A-Za-z0-9_./:\\-]+$/;

function quoteProviderBinary(
  binaryPath: string,
  fallback: string,
  platform: ExecutionEnvironmentPlatformOs,
): string {
  if (
    SAFE_SHELL_BINARY_PATTERN.test(binaryPath) &&
    (platform === "windows" || !binaryPath.includes("\\"))
  ) {
    return binaryPath;
  }
  if (platform === "windows") return `& '${binaryPath.replace(/['\u2018-\u201b]/g, "$&$&")}'`;
  if (platform === "darwin" || platform === "linux") {
    if (binaryPath.startsWith("~/") || binaryPath.startsWith("~\\")) {
      return `~/'${binaryPath.slice(2).replaceAll("'", `'"'"'`)}'`;
    }
    return `'${binaryPath.replaceAll("'", `'"'"'`)}'`;
  }
  return fallback;
}

export function getOnboardingProviderState(provider: ServerProvider | undefined) {
  if (provider === undefined) return "checking";
  if (!provider.enabled || provider.status === "disabled") return "disabled";
  if (isProviderCheckPending(provider)) return "checking";
  if (!provider.installed) return "install";
  if (provider.driver === "claudeAgent") {
    const compatibility = provider.compatibilityAdvisory?.status;
    // Older Claude Code can authenticate and expose only legacy models. A newer
    // optional model alone doesn't invalidate an otherwise usable installation.
    if (
      compatibility === "broken" ||
      compatibility === "unsupported" ||
      (provider.updateRequiredModels?.length &&
        !provider.models.some((model) => !model.isLegacy && !model.isCustom))
    )
      return "update";
    if (provider.auth.status === "unknown") return "attention";
  }
  if (provider.auth.status === "unauthenticated") return "signIn";
  if (provider.status === "ready") return "ready";
  return "attention";
}
