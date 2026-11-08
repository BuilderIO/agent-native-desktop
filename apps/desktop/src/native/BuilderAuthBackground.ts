// @effect-diagnostics nodeBuiltinImport:off -- Resolves trusted OS paths at the Electron boundary.
import * as NodePath from "node:path";

/** Host launch classification for the QA-only Builder background auth route. */
export const BUILDER_AUTH_BACKGROUND_FLAG = "--agent-native-builder-auth-background";
const PROOF_PROFILE_PREFIX = "--agent-native-proof-profile=";
const PROOF_PROFILE_PATTERN = /^[a-z0-9-]{1,48}$/;

export type BuilderAuthLaunchRefusal =
  | "flag_duplicated"
  | "not_isolated"
  | "profile_root_invalid"
  | "proof_profile_missing"
  | "proof_profile_invalid";

/** `product` is the daily launch: callers must take the unchanged path. */
export type BuilderAuthLaunchClassification =
  | Readonly<{ kind: "product" }>
  | Readonly<{ kind: "refused"; reason: BuilderAuthLaunchRefusal }>
  | Readonly<{ kind: "qa-background" }>;

const product = Object.freeze({ kind: "product" as const });
const refused = (reason: BuilderAuthLaunchRefusal) =>
  Object.freeze({ kind: "refused" as const, reason });
const qaBackground = Object.freeze({ kind: "qa-background" as const });

/**
 * `AGENT_NATIVE_PROFILE_ROOT` is set by `boot.ts` to a path inside the proof namespace it created
 * and realpath-verified, so requiring the same absolute, normalized, non-root shape here rejects
 * anything that did not come from that launch path.
 */
const isVerifiedProfileRoot = (value: string | undefined): value is string => {
  if (typeof value !== "string" || value.length === 0 || value.length > 4096) return false;
  if (!NodePath.isAbsolute(value)) return false;
  if (NodePath.normalize(value) !== value) return false;
  if (value === NodePath.parse(value).root) return false;
  return !value.endsWith(NodePath.sep);
};

export function classifyBuilderAuthLaunch(input: {
  readonly argv: readonly string[];
  readonly env: Readonly<Record<string, string | undefined>>;
}): BuilderAuthLaunchClassification {
  const flags = input.argv.filter((argument) => argument === BUILDER_AUTH_BACKGROUND_FLAG).length;
  // Absent is the shipped product launch, including every flagless relaunch.
  if (flags === 0) return product;
  if (flags > 1) return refused("flag_duplicated");

  // Both values below are written only by the isolated branch of the desktop boot entry.
  if (input.env.AGENT_NATIVE_ISOLATED !== "1") return refused("not_isolated");
  if (!isVerifiedProfileRoot(input.env.AGENT_NATIVE_PROFILE_ROOT))
    return refused("profile_root_invalid");

  const profiles = input.argv.filter((argument) => argument.startsWith(PROOF_PROFILE_PREFIX));
  if (profiles.length === 0) return refused("proof_profile_missing");
  if (profiles.length > 1) return refused("proof_profile_invalid");
  const profile = profiles[0]!.slice(PROOF_PROFILE_PREFIX.length);
  if (!PROOF_PROFILE_PATTERN.test(profile)) return refused("proof_profile_invalid");

  return qaBackground;
}
