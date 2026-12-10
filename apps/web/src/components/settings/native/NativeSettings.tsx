import { msg, T, useGT, useMessages } from "gt-react";
import { useState, useSyncExternalStore } from "react";
import { Atom } from "effect/reactivity";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { useEnvironmentQuery } from "../../../state/query";
import type {
  DesktopNativeApproval,
  DesktopWorkspaceConnection,
  DesktopWorkspaceMetadata,
  NativePermission,
  NativePermissionList,
} from "@t3tools/contracts";
import { m, type MessageResolver } from "../../../i18n/messages";
import { useClientSettings } from "../../../hooks/useSettings";
import { Button } from "../../ui/button";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "../settingsLayout";
import { observeCatalog } from "@agent-native/shell/workspaceCatalog";
import { BrowserControlSettings } from "@agent-native/shell/settings/browserControl";
type CatalogState =
  | { readonly status: "loading" }
  | { readonly status: "unavailable" | "unreadable"; readonly rows: readonly [] }
  | {
      readonly status: "ok";
      readonly rows: readonly {
        readonly metadata: DesktopWorkspaceMetadata;
        readonly snapshot: {
          readonly status: string;
          readonly apps: readonly Readonly<{ id: string; path: string; url: string }>[];
          readonly selected: string | null;
        };
      }[];
    };

const LOADING_CATALOG: CatalogState = { status: "loading" };
const UNAVAILABLE_CATALOG: CatalogState = { status: "unavailable", rows: [] };
const noSubscribe = () => () => undefined;

function createCatalogStore(bridge: NonNullable<Window["desktopBridge"]>["workspaces"]) {
  let state: CatalogState = LOADING_CATALOG;
  let stop: (() => void) | undefined;
  const listeners = new Set<() => void>();
  const publish = (next: CatalogState) => {
    state = next;
    for (const listener of listeners) listener();
  };
  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      if (listeners.size === 1) {
        stop = observeCatalog(bridge, publish);
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) {
          stop?.();
          stop = undefined;
          state = LOADING_CATALOG;
        }
      };
    },
  };
}

class DesktopBridgeRequestError extends Schema.TaggedError<DesktopBridgeRequestError>()(
  "DesktopBridgeRequestError",
  { message: Schema.String },
) {}

const toBridgeError = (cause: unknown) =>
  new DesktopBridgeRequestError({
    message: cause instanceof Error ? cause.message : "Desktop bridge request failed",
  });

const approvalsQuery = Atom.make(
  Effect.tryPromise({
    try: () => {
      const api = window.desktopBridge?.approvals;
      if (!api) throw new Error("Desktop bridge unavailable");
      return api.list();
    },
    catch: toBridgeError,
  }),
).pipe(Atom.withLabel("agent-native:approvals"));

function connectionKey(connection: DesktopWorkspaceConnection): string {
  return `${connection.authority}\n${connection.workspaceId}`;
}

function approvalAppLabel(
  approval: DesktopNativeApproval,
  apps: readonly { id: string; path: string; url: string }[],
  resolve: MessageResolver,
) {
  const target = approval.context.target;
  return (
    apps.find((app) => app.id === target || app.path === target || app.url === target)?.id ??
    resolve(msg("Native app"))
  );
}

function decisionMessage(status: string): string {
  switch (status) {
    case "expired":
      return m(msg("This approval expired. Refresh the list."));
    case "unauthenticated":
      return m(msg("The workspace is no longer authenticated."));
    case "revoked":
      return m(msg("Workspace access was revoked."));
    case "unavailable":
      return m(msg("The approval service is unavailable."));
    default:
      return m(msg("Could not update this approval. Refresh and try again."));
  }
}

const permissionsQuery = Atom.make(
  Effect.tryPromise({
    try: () => {
      const api = window.desktopBridge?.native;
      if (!api) throw new Error("Desktop bridge unavailable");
      return api.listPermissions();
    },
    catch: toBridgeError,
  }),
).pipe(Atom.withLabel("agent-native:permissions"));

export function NativeSettings() {
  const gt = useGT();
  const resolve = useMessages();
  const workspaceConnectionsEnabled = useClientSettings(
    (settings) => settings.workspaceConnectionsEnabled,
  );
  const api = window.desktopBridge?.native;
  const [actionError, setError] = useState<string | null>(null);
  const [workspaceError, setWorkspaceError] = useState<string | null>(null);
  const [connectingLocal, setConnectingLocal] = useState(false);
  const query = useEnvironmentQuery(api ? permissionsQuery : null);
  const bridge = window.desktopBridge;
  const [catalogStore] = useState(() => (bridge ? createCatalogStore(bridge.workspaces) : null));
  const catalog = useSyncExternalStore(
    catalogStore?.subscribe ?? noSubscribe,
    catalogStore?.getSnapshot ?? (() => UNAVAILABLE_CATALOG),
    () => UNAVAILABLE_CATALOG,
  );
  const approvalQuery = useEnvironmentQuery(bridge ? approvalsQuery : null);
  const [pendingDecision, setPendingDecision] = useState<string | null>(null);
  const [approvalError, setApprovalError] = useState<string | null>(null);
  const result: NativePermissionList | null = query.data;
  const error = actionError ?? query.error;
  const refresh = query.refresh;
  const help = (permission: NativePermission) => {
    void api
      ?.openPermissionHelp(permission)
      .then(refresh)
      .catch(() => setError(gt("Could not open permission settings.")));
  };
  const decide = async (id: string, approve: boolean) => {
    if (!bridge || pendingDecision !== null) return;
    setPendingDecision(id);
    setApprovalError(null);
    try {
      const result = await bridge.approvals
        .decide(id, approve)
        .finally(() => setPendingDecision(null));
      if (result.status !== "ok") {
        setApprovalError(decisionMessage(result.status));
        return;
      }
      approvalQuery.refresh();
    } catch {
      setApprovalError(gt("Could not update this approval. Refresh and try again."));
    }
  };
  const addLocal = async () => {
    if (!bridge?.workspaces.addLocal || connectingLocal) return;
    setConnectingLocal(true);
    setWorkspaceError(null);
    const workspaces = bridge.workspaces;
    const outcome = await Promise.resolve()
      .then(() => workspaces.addLocal?.())
      .then(
        (status) => ({ status }),
        () => null,
      );
    setConnectingLocal(false);
    if (outcome === null) {
      setWorkspaceError(gt("Could not connect the workspace."));
    }
    setConnectingLocal(false);
  };
  const workspaceLabels = new Map(
    catalog.status === "ok"
      ? catalog.rows.map((row) => [connectionKey(row.metadata.connection), row.metadata.label])
      : [],
  );
  const workspaceApps =
    catalog.status === "ok" ? catalog.rows.flatMap((row) => row.snapshot.apps) : [];
  return (
    <SettingsPageContainer>
      <SettingsSection
        title={gt("Workspaces")}
        id="native-workspaces"
        headerAction={
          workspaceConnectionsEnabled ? (
            <div className="flex gap-2">
              <Button
                size="xs"
                variant="ghost"
                disabled={!bridge?.workspaces.retryLocal}
                onClick={() => {
                  setWorkspaceError(null);
                  void bridge?.workspaces
                    .retryLocal?.()
                    .catch(() => setWorkspaceError(gt("Could not retry local workspaces.")));
                }}
              >
                <T>Retry local</T>
              </Button>
              <Button
                size="xs"
                variant="outline"
                disabled={!bridge?.workspaces.addLocal || connectingLocal}
                onClick={() => void addLocal()}
              >
                <T>Add local workspace</T>
              </Button>
            </div>
          ) : undefined
        }
      >
        {workspaceError && <SettingsRow title={workspaceError} role="alert" />}
        {!bridge && <SettingsRow title={gt("Available in the desktop app")} />}
        {catalog.status === "loading" && <SettingsRow title={gt("Loading workspaces…")} />}
        {catalog.status === "unavailable" && (
          <SettingsRow title={gt("Workspace catalog unavailable.")} role="alert" />
        )}
        {catalog.status === "unreadable" && (
          <SettingsRow title={gt("Could not read workspaces.")} role="alert" />
        )}
        {catalog.status === "ok" && catalog.rows.length === 0 && (
          <SettingsRow title={gt("No workspaces connected.")} />
        )}
        {catalog.status === "ok" &&
          catalog.rows.map(({ metadata, snapshot }) => (
            <SettingsRow
              key={connectionKey(metadata.connection)}
              title={metadata.label}
              description={
                snapshot.status === "ok"
                  ? snapshot.selected
                    ? gt(
                        "{count, plural, one {{count} app} other {{count} apps}} · selected {selected}",
                        { count: snapshot.apps.length, selected: snapshot.selected },
                      )
                    : gt("{count, plural, one {{count} app} other {{count} apps}}", {
                        count: snapshot.apps.length,
                      })
                  : metadata.connection.kind === "local-private"
                    ? gt("Not running · start dev and retry")
                    : gt("Catalog {status}", { status: snapshot.status.replaceAll("-", " ") })
              }
              control={
                <span className="inline-flex items-center rounded-md border border-border/60 bg-muted/50 px-2 py-0.5 font-mono text-2xs text-muted-foreground">
                  {metadata.connection.authority}
                </span>
              }
            />
          ))}
      </SettingsSection>
      <SettingsSection
        title={gt("Native approvals")}
        id="native-approvals"
        headerAction={
          <Button
            size="xs"
            variant="ghost"
            disabled={!bridge || approvalQuery.isPending}
            onClick={() => approvalQuery.refresh()}
          >
            <T>Refresh</T>
          </Button>
        }
      >
        {!bridge && (
          <SettingsRow title={gt("Native approvals are available in the desktop app.")} />
        )}
        {approvalQuery.isPending && <SettingsRow title={gt("Loading approvals…")} />}
        {approvalQuery.error && (
          <SettingsRow title={gt("Could not read native approvals.")} role="alert" />
        )}
        {approvalError && <SettingsRow title={approvalError} role="alert" />}
        {approvalQuery.data?.length === 0 && !approvalQuery.error && (
          <SettingsRow title={gt("No pending approvals.")} />
        )}
        {approvalQuery.data?.map((approval) => (
          <SettingsRow
            key={approval.id}
            title={approvalAppLabel(approval, workspaceApps, resolve)}
            description={[
              gt("Target: {target}", { target: approval.context.target }),
              gt("Capability: {capability}", { capability: approval.capability }),
              ...(approval.browserTarget
                ? [
                    gt("Tab: {title}", { title: approval.browserTarget.title }),
                    gt("URL: {url}", { url: approval.browserTarget.url }),
                    gt("Origins: {origins}", {
                      origins: approval.browserTarget.origins.join(", "),
                    }),
                  ]
                : []),
              gt("Workspace: {workspace}", {
                workspace:
                  workspaceLabels.get(connectionKey(approval.context.connection)) ??
                  approval.context.connection.authority,
              }),
              ...(approval.extensionId && approval.profileRoot
                ? [
                    gt("Extension: {extension}", { extension: approval.extensionId }),
                    gt("Profile: {profile}", { profile: approval.profileRoot }),
                  ]
                : []),
            ].join(" · ")}
            control={
              <div className="flex items-center gap-2">
                <Button
                  size="xs"
                  variant="outline"
                  disabled={pendingDecision !== null}
                  onClick={() => void decide(approval.id, false)}
                >
                  {pendingDecision === approval.id ? gt("Working…") : gt("Deny")}
                </Button>
                <Button
                  size="xs"
                  disabled={pendingDecision !== null}
                  onClick={() => void decide(approval.id, true)}
                >
                  <T>Approve</T>
                </Button>
              </div>
            }
          />
        ))}
      </SettingsSection>
      <SettingsSection
        title={gt("Native permissions")}
        id="native-permissions"
        headerAction={
          <Button size="xs" variant="ghost" disabled={!api} onClick={() => void refresh()}>
            <T>Refresh</T>
          </Button>
        }
      >
        {!api && <SettingsRow title={gt("Available in the desktop app")} />}
        {error && <SettingsRow title={error} role="alert" />}
        {result?.status === "unavailable" && (
          <SettingsRow title={gt("Native apps are not connected.")} />
        )}
        {result?.status === "unreadable" && (
          <SettingsRow title={gt("Could not read app manifests.")} role="alert" />
        )}
        {result?.status === "ok" && result.rows.length === 0 && (
          <SettingsRow title={gt("No apps need system permissions.")} />
        )}
        {result?.status === "ok" &&
          result.rows.map((row) => (
            <SettingsRow
              key={`${row.appId}:${row.permission}`}
              title={gt("{appName} · {permission}", {
                appName: row.appName,
                permission: row.permission.replaceAll("-", " "),
              })}
              control={
                <div className="flex items-center gap-2">
                  <span
                    className={`inline-flex items-center rounded-full border px-2 py-0.5 text-2xs font-medium capitalize ${
                      row.state === "granted"
                        ? "border-success/25 bg-success/10 text-success-foreground"
                        : "border-border/60 bg-muted/50 text-muted-foreground"
                    }`}
                  >
                    {row.state.replaceAll("-", " ")}
                  </span>
                  {row.state !== "granted" && row.state !== "unavailable" ? (
                    <Button size="xs" variant="outline" onClick={() => help(row.permission)}>
                      <T>Open settings</T>
                    </Button>
                  ) : null}
                </div>
              }
            />
          ))}
      </SettingsSection>
      <SettingsSection title={gt("Chrome")}>
        <BrowserControlSettings
          scope="approved-tab"
          host={window.desktopBridge?.scopedBrowserControl}
        />
        <BrowserControlSettings host={window.desktopBridge?.browserControl} />
      </SettingsSection>
    </SettingsPageContainer>
  );
}
