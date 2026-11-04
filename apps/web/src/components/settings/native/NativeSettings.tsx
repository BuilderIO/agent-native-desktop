import { useStableCallback } from "../../../hooks/useStableCallback";
import { MenuBarSettings } from "./MenuBarSettings";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Atom } from "effect/reactivity";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { useEnvironmentQuery } from "../../../state/query";
import type {
  DesktopNativeApproval,
  DesktopWorkspaceConnection,
  DesktopWorkspaceMetadata,
  NativePermission,
  NativePermissionList,
  DesktopVoiceResult,
} from "@t3tools/contracts";
import { DesktopVoiceSetupEventSchema } from "@t3tools/contracts";
import { Button } from "../../ui/button";
import { Dialog, DialogPopup, DialogTitle } from "../../ui/dialog";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "../settingsLayout";
import { observeCatalog } from "@agent-native/shell/workspaceCatalog";
import { BrowserControlSettings } from "@agent-native/shell/settings/browserControl";
import {
  VoiceSettings,
  VoiceOnboarding,
  VoiceOnboardingController,
  createVoiceSetupClient,
} from "@agent-native/shell/voice";

const decodeVoiceSetupEvent = Schema.decodeUnknownOption(DesktopVoiceSetupEventSchema);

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

const approvalsQuery = Atom.make(
  Effect.tryPromise(() => {
    const api = window.desktopBridge?.approvals;
    if (!api) throw new Error("Desktop bridge unavailable");
    return api.list();
  }),
).pipe(Atom.withLabel("agent-native:approvals"));

function connectionKey(connection: DesktopWorkspaceConnection): string {
  return `${connection.authority}\n${connection.workspaceId}`;
}

function approvalAppLabel(
  approval: DesktopNativeApproval,
  apps: readonly { id: string; path: string; url: string }[],
) {
  const target = approval.context.target;
  return (
    apps.find((app) => app.id === target || app.path === target || app.url === target)?.id ??
    "Native app"
  );
}

function decisionMessage(status: string): string {
  switch (status) {
    case "expired":
      return "This approval expired. Refresh the list.";
    case "unauthenticated":
      return "The workspace is no longer authenticated.";
    case "revoked":
      return "Workspace access was revoked.";
    case "unavailable":
      return "The approval service is unavailable.";
    default:
      return "Could not update this approval. Refresh and try again.";
  }
}

const permissionsQuery = Atom.make(
  Effect.tryPromise(() => {
    const api = window.desktopBridge?.native;
    if (!api) throw new Error("Desktop bridge unavailable");
    return api.listPermissions();
  }),
).pipe(Atom.withLabel("agent-native:permissions"));

const companionWarningsQuery = Atom.make(
  Effect.tryPromise(
    async (): Promise<readonly ("files-retained" | "remote-cleanup-unconfirmed")[]> =>
      window.desktopBridge?.native.companionWarnings() ?? [],
  ),
).pipe(Atom.withLabel("agent-native:companion-warnings"));
export function NativeSettings() {
  const api = window.desktopBridge?.native;
  const [voice, setVoice] = useState<DesktopVoiceResult | null>(null);
  const [voiceUpdating, setVoiceUpdating] = useState(false);
  const [voiceTogglePending, setVoiceTogglePending] = useState(false);
  const voiceMutationPending = useRef(false);
  const voiceReadGeneration = useRef(0);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [setupClient] = useState(() =>
    typeof api?.voiceSetup === "function" && typeof api.onVoiceSetupEvent === "function"
      ? createVoiceSetupClient({
          ...api,
          onVoiceSetupEvent: (listener) =>
            api.onVoiceSetupEvent((event) => {
              const decoded = decodeVoiceSetupEvent(event);
              if (Option.isSome(decoded)) listener(decoded.value);
            }),
        })
      : null,
  );
  const [setupController, setSetupController] = useState<VoiceOnboardingController | null>(null);
  const [setupAppBundlePath, setSetupAppBundlePath] = useState<string | undefined>();
  const [setupPending, setSetupPending] = useState(false);
  const setupGeneration = useRef(0);
  const setupOpening = useRef(false);
  const autoSetupStarted = useRef(false);
  const [microphones, setMicrophones] = useState<readonly { id: string; name: string }[]>([]);
  const openVoiceSetup = useStableCallback(async () => {
    if (!setupClient || setupOpening.current) return;
    const generation = ++setupGeneration.current;
    setupOpening.current = true;
    setSetupPending(true);
    setVoiceError(null);
    try {
      const result = await setupClient.open();
      if (generation === setupGeneration.current) {
        setSetupAppBundlePath(result.appBundlePath);
        setSetupController(
          new VoiceOnboardingController(setupClient.host, undefined, result.progress),
        );
      }
    } catch (failure) {
      if (generation === setupGeneration.current)
        setVoiceError(failure instanceof Error ? failure.message : "Voice setup could not open.");
    }
    if (generation === setupGeneration.current) {
      setupOpening.current = false;
      setSetupPending(false);
    }
  });
  const closeVoiceSetup = () => {
    setupController?.disconnect();
    setupGeneration.current++;
    setupOpening.current = false;
    setSetupPending(false);
    setSetupController(null);
    setSetupAppBundlePath(undefined);
    void setupClient
      ?.close()
      .catch(() => setVoiceError("Voice setup cleanup could not be confirmed."));
  };
  const setVoiceEnabled = useStableCallback(async (enabled: boolean) => {
    if (!api?.setVoiceEnabled || voiceMutationPending.current) return;
    voiceMutationPending.current = true;
    voiceReadGeneration.current++;
    setVoiceTogglePending(true);
    setVoiceError(null);
    try {
      const result = await api.setVoiceEnabled(enabled);
      if (result.status !== "ok") {
        setVoiceError("Voice dictation is unavailable. Check your workspace sign-in.");
      } else {
        setVoice(result);
        if (result.setupRequired) await openVoiceSetup();
        else if (result.error) setVoiceError(result.error);
      }
    } catch {
      setVoiceError("Could not update voice dictation. Try again.");
    }
    voiceReadGeneration.current++;
    voiceMutationPending.current = false;
    setVoiceTogglePending(false);
  });
  const refreshMicrophones = useStableCallback(async () => {
    if (!api?.voiceMicrophones) return;
    try {
      const result = await api.voiceMicrophones();
      if (result.status === "ok") setMicrophones(result.microphones);
    } catch {
      setMicrophones([]);
    }
  });
  const setLaunchAtLogin = useStableCallback(async (enabled: boolean) => {
    if (!api?.setLaunchAtLogin || voiceMutationPending.current) return;
    voiceMutationPending.current = true;
    voiceReadGeneration.current++;
    setVoiceError(null);
    try {
      const result = await api.setLaunchAtLogin(enabled);
      if (result.status === "ok") setVoice(result);
      else setVoiceError("Could not change launch at login. Try again.");
    } catch {
      setVoiceError("Could not change launch at login. Try again.");
    }
    voiceReadGeneration.current++;
    voiceMutationPending.current = false;
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Releases the native setup owner when its settings surface unmounts.
  useEffect(
    () => () => {
      setupGeneration.current++;
      void setupClient?.close().catch(() => {});
    },
    [setupClient],
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Opens the local native first-run owner only after authenticated settings report setup is required.
  useEffect(() => {
    if (voice?.status === "ok" && voice.setupRequired && setupClient && !autoSetupStarted.current) {
      autoSetupStarted.current = true;
      void openVoiceSetup();
    }
  }, [voice, setupClient, openVoiceSetup]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Loads the helper's microphone list for the settings chooser while Voice is available.
  useEffect(() => {
    if (voice?.status === "ok") void refreshMicrophones();
  }, [voice?.status, refreshMicrophones]);
  const voiceReading = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Polls the external authenticated native owner while settings is mounted.
  useEffect(() => {
    let active = true;
    const refreshVoice = () => {
      if (
        !api?.voicePreferences ||
        voiceUpdating ||
        voiceMutationPending.current ||
        voiceReading.current
      )
        return;
      const generation = voiceReadGeneration.current;
      voiceReading.current = true;
      void api
        .voicePreferences()
        .then((result) => {
          if (active && generation === voiceReadGeneration.current && !voiceMutationPending.current)
            setVoice(result);
        })
        .catch(() => {
          if (active && generation === voiceReadGeneration.current && !voiceMutationPending.current)
            setVoice({ status: "unavailable" });
        })
        .finally(() => {
          voiceReading.current = false;
        });
    };
    refreshVoice();
    const timer = window.setInterval(refreshVoice, 5000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [api, voiceUpdating]);
  const [actionError, setError] = useState<string | null>(null);
  const [workspaceError, setWorkspaceError] = useState<string | null>(null);
  const [connectingLocal, setConnectingLocal] = useState(false);
  const query = useEnvironmentQuery(api ? permissionsQuery : null);
  const companionWarnings = useEnvironmentQuery(api ? companionWarningsQuery : null);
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
      .catch(() => setError("Could not open permission settings."));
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
      setApprovalError("Could not update this approval. Refresh and try again.");
    }
  };
  const addLocal = async () => {
    if (!bridge?.workspaces.addLocal || connectingLocal) return;
    setConnectingLocal(true);
    setWorkspaceError(null);
    try {
      const status = await bridge.workspaces.addLocal();
      if (status === "unavailable")
        setWorkspaceError("Workspace is not running. Start dev, then retry.");
    } catch {
      setWorkspaceError("Could not connect the workspace.");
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
      <MenuBarSettings />
      <SettingsSection
        title="Workspaces"
        id="native-workspaces"
        headerAction={
          <div className="flex gap-2">
            <Button
              size="xs"
              variant="ghost"
              disabled={!bridge?.workspaces.retryLocal}
              onClick={() => {
                setWorkspaceError(null);
                void bridge?.workspaces
                  .retryLocal?.()
                  .catch(() => setWorkspaceError("Could not retry local workspaces."));
              }}
            >
              Retry local
            </Button>
            <Button
              size="xs"
              variant="outline"
              disabled={!bridge?.workspaces.addLocal || connectingLocal}
              onClick={() => void addLocal()}
            >
              Add local workspace
            </Button>
          </div>
        }
      >
        {workspaceError && <SettingsRow title={workspaceError} role="alert" />}
        {!bridge && <SettingsRow title="Available in the desktop app" />}
        {catalog.status === "loading" && <SettingsRow title="Loading workspaces…" />}
        {catalog.status === "unavailable" && (
          <SettingsRow title="Workspace catalog unavailable." role="alert" />
        )}
        {catalog.status === "unreadable" && (
          <SettingsRow title="Could not read workspaces." role="alert" />
        )}
        {catalog.status === "ok" && catalog.rows.length === 0 && (
          <SettingsRow title="No workspaces connected." />
        )}
        {catalog.status === "ok" &&
          catalog.rows.map(({ metadata, snapshot }) => (
            <SettingsRow
              key={connectionKey(metadata.connection)}
              title={metadata.label}
              description={
                snapshot.status === "ok"
                  ? `${snapshot.apps.length} ${snapshot.apps.length === 1 ? "app" : "apps"}${snapshot.selected ? ` · selected ${snapshot.selected}` : ""}`
                  : metadata.connection.kind === "local-private"
                    ? "Not running · start dev and retry"
                    : `Catalog ${snapshot.status.replaceAll("-", " ")}`
              }
              control={
                <span className="text-xs text-muted-foreground">
                  {metadata.connection.authority}
                </span>
              }
            />
          ))}
      </SettingsSection>
      <SettingsSection
        title="Native approvals"
        id="native-approvals"
        headerAction={
          <Button
            size="xs"
            variant="ghost"
            disabled={!bridge || approvalQuery.isPending}
            onClick={() => approvalQuery.refresh()}
          >
            Refresh
          </Button>
        }
      >
        {!bridge && <SettingsRow title="Native approvals are available in the desktop app." />}
        {approvalQuery.isPending && <SettingsRow title="Loading approvals…" />}
        {approvalQuery.error && (
          <SettingsRow title="Could not read native approvals." role="alert" />
        )}
        {approvalError && <SettingsRow title={approvalError} role="alert" />}
        {approvalQuery.data?.length === 0 && !approvalQuery.error && (
          <SettingsRow title="No pending approvals." />
        )}
        {approvalQuery.data?.map((approval) => (
          <SettingsRow
            key={approval.id}
            title={approvalAppLabel(approval, workspaceApps)}
            description={`Target: ${approval.context.target} · Capability: ${approval.capability}${approval.browserTarget ? ` · Tab: ${approval.browserTarget.title} · URL: ${approval.browserTarget.url} · Origins: ${approval.browserTarget.origins.join(", ")}` : ""} · Workspace: ${workspaceLabels.get(connectionKey(approval.context.connection)) ?? approval.context.connection.authority}${approval.extensionId && approval.profileRoot ? ` · Extension: ${approval.extensionId} · Profile: ${approval.profileRoot}` : ""}`}
            control={
              <div className="flex items-center gap-2">
                <Button
                  size="xs"
                  variant="outline"
                  disabled={pendingDecision !== null}
                  onClick={() => void decide(approval.id, false)}
                >
                  {pendingDecision === approval.id ? "Working…" : "Deny"}
                </Button>
                <Button
                  size="xs"
                  disabled={pendingDecision !== null}
                  onClick={() => void decide(approval.id, true)}
                >
                  Approve
                </Button>
              </div>
            }
          />
        ))}
      </SettingsSection>
      <SettingsSection
        title="Native permissions"
        id="native-permissions"
        headerAction={
          <Button size="xs" variant="ghost" disabled={!api} onClick={() => void refresh()}>
            Refresh
          </Button>
        }
      >
        {!api && <SettingsRow title="Available in the desktop app" />}
        {error && <SettingsRow title={error} role="alert" />}
        {result?.status === "unavailable" && <SettingsRow title="Native apps are not connected." />}
        {result?.status === "unreadable" && (
          <SettingsRow title="Could not read app manifests." role="alert" />
        )}
        {result?.status === "ok" && result.rows.length === 0 && (
          <SettingsRow title="No apps need system permissions." />
        )}
        {result?.status === "ok" &&
          result.rows.map((row) => (
            <SettingsRow
              key={`${row.appId}:${row.permission}`}
              title={`${row.appName} · ${row.permission.replaceAll("-", " ")}`}
              control={
                <div className="flex items-center gap-2">
                  <span className="text-xs text-muted-foreground">
                    {row.state.replaceAll("-", " ")}
                  </span>
                  {row.state !== "granted" && row.state !== "unavailable" ? (
                    <Button size="xs" variant="outline" onClick={() => help(row.permission)}>
                      Open settings
                    </Button>
                  ) : null}
                </div>
              }
            />
          ))}
      </SettingsSection>
      <SettingsSection title="Chrome">
        <BrowserControlSettings
          scope="approved-tab"
          host={window.desktopBridge?.scopedBrowserControl}
        />
        <BrowserControlSettings host={window.desktopBridge?.browserControl} />
      </SettingsSection>
      <SettingsSection title="Voice">
        {voice?.status === "ok" && (
          <SettingsRow
            title="Voice dictation"
            control={
              <Button
                size="xs"
                variant={voice.enabled ? "outline" : "default"}
                disabled={
                  voiceTogglePending ||
                  setupPending ||
                  setupController !== null ||
                  !api?.setVoiceEnabled
                }
                onClick={() => void setVoiceEnabled(!voice.enabled)}
              >
                {voiceTogglePending
                  ? "Updating voice dictation"
                  : voice.enabled
                    ? "Disable voice dictation"
                    : "Enable voice dictation"}
              </Button>
            }
          />
        )}
        {setupClient && (
          <Button
            variant="outline"
            disabled={setupPending || setupController !== null}
            onClick={() => {
              void openVoiceSetup();
            }}
          >
            {setupPending ? "Opening voice setup…" : "Run guided voice setup"}
          </Button>
        )}
        <Dialog
          open={setupController !== null}
          onOpenChange={(open) => {
            if (!open) closeVoiceSetup();
          }}
        >
          <DialogPopup
            className="max-w-[1040px] overflow-auto"
            style={{ colorScheme: "light" }}
            showCloseButton={false}
            bottomStickOnMobile={false}
          >
            <div data-voice-setup-dialog>
              <DialogTitle className="sr-only">Voice setup</DialogTitle>
              {setupController && (
                <VoiceOnboarding
                  controller={setupController}
                  onClose={closeVoiceSetup}
                  {...(setupAppBundlePath ? { appBundlePath: setupAppBundlePath } : {})}
                />
              )}
            </div>
          </DialogPopup>
        </Dialog>

        {voice?.status === "ok" ? (
          <fieldset disabled={voiceUpdating || setupPending || setupController !== null}>
            <VoiceSettings
              preferences={{
                ...voice.preferences,
                dictionary: voice.preferences.dictionary.map(({ spoken, replacement, appId }) => ({
                  spoken,
                  replacement,
                  ...(appId === undefined ? {} : { appId }),
                })),
              }}
              {...(voice.error ? { localError: voice.error } : {})}
              microphones={microphones}
              onRefreshMicrophones={() => void refreshMicrophones()}
              launchAtLogin={voice.launchAtLogin ?? false}
              onLaunchAtLoginChange={(enabled) => void setLaunchAtLogin(enabled)}
              onChange={(preferences) => {
                setVoiceUpdating(true);
                setVoiceError(null);
                void api
                  ?.updateVoicePreferences(preferences)
                  .then((result) => {
                    if (result.status === "ok") setVoice(result);
                    else
                      setVoiceError(
                        "Voice settings are unavailable. Check your workspace sign-in.",
                      );
                  })
                  .catch(() => setVoiceError("Could not update voice settings."))
                  .finally(() => setVoiceUpdating(false));
              }}
            />
            <p role="status">{voice.state}</p>
          </fieldset>
        ) : (
          <p>
            {voice == null && api?.voicePreferences
              ? "Loading voice settings…"
              : "Sign in to a Voice workspace to change settings."}
          </p>
        )}
        {voiceError && <p role="alert">{voiceError}</p>}
      </SettingsSection>
      <SettingsSection title="Clips">
        {companionWarnings.data?.includes("files-retained") && (
          <SettingsRow
            title="Recording files were retained because capture cleanup could not be confirmed."
            role="alert"
          />
        )}
        {companionWarnings.data?.includes("remote-cleanup-unconfirmed") && (
          <SettingsRow
            title="An interrupted recording may need cleanup in Clips. Check your private recordings."
            role="alert"
          />
        )}
        <SettingsRow
          title="Clips recorder"
          control={
            <Button
              size="xs"
              variant="outline"
              disabled={!api}
              onClick={() => {
                void api
                  ?.openClips()
                  .catch(() => setError("Could not open the recorder. Try again."));
              }}
            >
              Open recorder
            </Button>
          }
        />
      </SettingsSection>
    </SettingsPageContainer>
  );
}
