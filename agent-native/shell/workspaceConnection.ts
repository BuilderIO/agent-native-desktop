import type { DesktopBridge } from "@t3tools/contracts";
// @effect-diagnostics extendsNativeError:off -- This browser-only error is mapped to the dialog i18n catalog.
import {
  connectedWorkspaceId,
  LABS_ORIGIN,
  normalizeWorkspaceOrigin,
  type ConnectedWorkspace,
} from "./appProfile";
import { getConnectedWorkspaces } from "./connectedWorkspaces";

type ConnectionErrorCode =
  | "invalid-url"
  | "duplicate"
  | "built-in"
  | "unreachable"
  | "not-workspace";
export class WorkspaceConnectionError extends Error {
  readonly code: ConnectionErrorCode;
  constructor(code: ConnectionErrorCode) {
    super(code);
    this.code = code;
  }
}

const desktopBridge = () =>
  (globalThis as typeof globalThis & { desktopBridge?: DesktopBridge }).desktopBridge;

export async function syncHostedWorkspaces(
  workspaces: readonly ConnectedWorkspace[] = getConnectedWorkspaces(),
): Promise<void> {
  await desktopBridge()?.hostedWorkspaces?.sync(
    workspaces.map((workspace) => ({
      ...workspace,
      apps: workspace.apps.map((app) => ({ ...app, source: "workspace-app" as const })),
    })),
  );
}

export async function discoverWorkspace(input: string): Promise<ConnectedWorkspace> {
  let origin: string;
  try {
    origin = normalizeWorkspaceOrigin(input);
  } catch {
    throw new WorkspaceConnectionError("invalid-url");
  }
  if (origin === LABS_ORIGIN) throw new WorkspaceConnectionError("built-in");
  if (getConnectedWorkspaces().some((workspace) => workspace.origin === origin))
    throw new WorkspaceConnectionError("duplicate");
  let card: unknown;
  try {
    const probe = desktopBridge()?.hostedWorkspaces?.probe;
    if (!probe) throw new Error("Desktop workspace discovery unavailable");
    card = await probe(origin);
  } catch {
    throw new WorkspaceConnectionError("unreachable");
  }
  if (typeof card !== "object" || card === null)
    throw new WorkspaceConnectionError("not-workspace");
  const { name, url, capabilities } = card as Record<string, unknown>;
  const connect =
    typeof capabilities === "object" &&
    capabilities !== null &&
    "connect" in capabilities &&
    capabilities.connect;
  if (typeof name !== "string" || !name.trim() || typeof url !== "string" || !connect)
    throw new WorkspaceConnectionError("not-workspace");
  try {
    const endpoint = new URL(url);
    if (
      endpoint.origin !== origin ||
      endpoint.pathname !== "/dispatch/_agent-native/a2a" ||
      endpoint.username ||
      endpoint.password
    )
      throw new Error("invalid endpoint");
  } catch {
    throw new WorkspaceConnectionError("not-workspace");
  }
  const cardName = name.trim().slice(0, 60);
  const displayName =
    cardName.toLowerCase() === "dispatch" ? new URL(origin).host.slice(0, 60) : cardName;
  return {
    origin,
    workspaceId: connectedWorkspaceId(origin),
    displayName,
    apps: [
      {
        appId: "dispatch",
        displayName: cardName,
        origin,
        startPath: "/dispatch",
        catalogId: "dispatch",
        capabilities: ["preview"],
        source: "workspace-app",
        icon: "apps",
      },
    ],
  };
}
