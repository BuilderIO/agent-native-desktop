import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

export type EmptyWorkspaceHome =
  /** Shell state is still arriving, so the workspace cannot be called empty. */
  | "waiting"
  /** A no-project chat can be hosted: open it so the home route lands on its composer. */
  | "open-scratch"
  /** Nothing can host a no-project chat, so the only way forward is adding a project. */
  | "add-project";

export function resolveEmptyWorkspaceHome(input: {
  readonly bootstrapped: boolean;
  readonly scratchEnvironmentId: EnvironmentId | null;
  readonly scratchFailed: boolean;
}): EmptyWorkspaceHome {
  if (!input.bootstrapped) return "waiting";
  return input.scratchEnvironmentId === null || input.scratchFailed
    ? "add-project"
    : "open-scratch";
}
