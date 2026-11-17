const PROOF_PROJECT_PREFIX = "--agent-native-proof-project=";

type ProofProjectFs = {
  realpathSync: (path: string) => string;
  statSync: (path: string) => { isDirectory(): boolean };
};

/**
 * The one project folder an isolated proof launch may open, validated the way the proof root is:
 * an absolute, canonical, existing directory, never a symlink. Null when the flag is absent, so a
 * normal launch and every existing proof launch are unaffected. A malformed value fails closed.
 */
export function proofProjectRoot(argv: ReadonlyArray<string>, fs: ProofProjectFs): string | null {
  const matches = argv.filter((argument) => argument.startsWith(PROOF_PROJECT_PREFIX));
  if (matches.length === 0) return null;
  if (matches.length > 1) throw new Error("Duplicate proof project");
  const value = matches[0]!.slice(PROOF_PROJECT_PREFIX.length);
  if (value.length === 0 || !value.startsWith("/") || value.endsWith("/") || value.includes("//"))
    throw new Error("Invalid proof project");
  let isDirectory = false;
  try {
    isDirectory = fs.statSync(value).isDirectory();
  } catch {
    throw new Error("Proof project must be an existing directory");
  }
  if (!isDirectory) throw new Error("Proof project must be an existing directory");
  try {
    if (fs.realpathSync(value) !== value)
      throw new Error("Proof project must be a non-symlink path");
  } catch {
    throw new Error("Proof project must be a non-symlink path");
  }
  return value;
}

/** The activation request the renderer already understands; the same shape a deep link produces. */
export function proofProjectActivationRequest(
  requestId: string,
  workspaceRoot: string,
  platform: string,
): {
  version: 1;
  requestId: string;
  type: "open-workspace";
  workspaceRoot: string;
  platform: string;
} {
  return {
    version: 1,
    requestId,
    type: "open-workspace",
    workspaceRoot,
    platform: platform === "win32" ? "windows" : platform,
  };
}
