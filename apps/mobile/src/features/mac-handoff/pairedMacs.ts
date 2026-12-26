import { artcraftCatalog } from "@agent-native/shell/artcraftCatalog";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  ExecutionEnvironmentCapabilities,
  ExecutionEnvironmentPlatformOs,
} from "@t3tools/contracts/environment";

export type PairedMacAvailability = "ready" | "offline" | "read_only" | "unsupported";

export interface PairedMacEnvironmentInput {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly connection: {
    readonly phase: string;
  };
  readonly serverConfig: {
    readonly environment: {
      readonly platform: {
        readonly os: ExecutionEnvironmentPlatformOs;
      };
      readonly capabilities: Pick<ExecutionEnvironmentCapabilities, "desktopHandoff">;
    };
  } | null;
}

export interface PairedMacDestination {
  readonly environmentId: EnvironmentId;
  readonly name: string;
  readonly online: boolean;
  readonly connectionPhase: string;
  readonly supportsHandoff: boolean;
  readonly canOperate: boolean;
  readonly availability: PairedMacAvailability;
}

const installableDesktopPackageIds = new Set(
  artcraftCatalog.filter((app) => app.web !== undefined).map((app) => app.id),
);

export function isInstallableDesktopPackage(appId: string): boolean {
  return installableDesktopPackageIds.has(appId);
}

export function resolvePairedMacDestinations(
  environments: ReadonlyArray<PairedMacEnvironmentInput>,
  maintainableEnvironmentIds: ReadonlySet<EnvironmentId>,
): ReadonlyArray<PairedMacDestination> {
  const destinations: PairedMacDestination[] = [];
  for (const environment of environments) {
    const platformOs = environment.serverConfig?.environment.platform.os;
    const supportsHandoff =
      environment.serverConfig?.environment.capabilities.desktopHandoff === true;
    if (platformOs !== "darwin") continue;

    const online = environment.connection.phase === "connected";
    const canOperate = online && maintainableEnvironmentIds.has(environment.environmentId);
    const availability: PairedMacAvailability = !supportsHandoff
      ? "unsupported"
      : !online
        ? "offline"
        : canOperate
          ? "ready"
          : "read_only";

    destinations.push({
      environmentId: environment.environmentId,
      name: environment.label,
      online,
      connectionPhase: environment.connection.phase,
      supportsHandoff,
      canOperate,
      availability,
    });
  }
  return destinations;
}

const availabilityRank: Record<PairedMacAvailability, number> = {
  ready: 0,
  offline: 1,
  read_only: 2,
  unsupported: 3,
};

export function selectPairedMac(
  destinations: ReadonlyArray<PairedMacDestination>,
  preferredId: EnvironmentId | null,
): PairedMacDestination | null {
  if (destinations.length === 0) return null;
  if (preferredId !== null) {
    const preferred = destinations.find((item) => item.environmentId === preferredId);
    if (preferred) return preferred;
  }
  let best = destinations[0]!;
  for (const candidate of destinations.slice(1)) {
    if (availabilityRank[candidate.availability] < availabilityRank[best.availability]) {
      best = candidate;
    }
  }
  return best;
}
