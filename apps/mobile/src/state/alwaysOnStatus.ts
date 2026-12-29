import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

/**
 * What the connected machines offer, so the phone can say why the Agent is missing instead of
 * showing nothing: `unsupported` is a server that predates it, `off` has it switched off in Labs.
 */
export type AlwaysOnStatus =
  | { readonly kind: "none" }
  | { readonly kind: "unsupported"; readonly label: string }
  | { readonly kind: "off"; readonly environmentId: EnvironmentId; readonly label: string }
  | { readonly kind: "ready"; readonly environmentId: EnvironmentId };

type AlwaysOnCandidate = {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly connection: { readonly phase: string };
  readonly serverConfig: {
    readonly environment: { readonly capabilities: { readonly alwaysOn?: boolean } };
    readonly settings: { readonly alwaysOnAgentEnabled: boolean };
  } | null;
};

/** Picks the machine that runs the Agent, else the reason none does, from the connected machines. */
export function deriveAlwaysOnStatus(
  environments: ReadonlyArray<AlwaysOnCandidate>,
): AlwaysOnStatus {
  const connected = environments.filter(
    (environment) =>
      environment.connection.phase === "connected" && environment.serverConfig !== null,
  );
  const offering = connected.filter(
    (environment) => environment.serverConfig?.environment.capabilities.alwaysOn === true,
  );
  const host = offering.find(
    (environment) => environment.serverConfig?.settings.alwaysOnAgentEnabled,
  );
  if (host !== undefined) return { kind: "ready", environmentId: host.environmentId };
  const off = offering[0];
  if (off !== undefined) return { kind: "off", environmentId: off.environmentId, label: off.label };
  const first = connected[0];
  return first === undefined ? { kind: "none" } : { kind: "unsupported", label: first.label };
}
