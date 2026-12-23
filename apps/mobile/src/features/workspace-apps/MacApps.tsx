import type { EnvironmentId, PhoneApp } from "@t3tools/contracts";
import {
  allowsPreviewTunnel,
  AuthEnvironmentMaintainScope,
  AuthTerminalOperateScope,
} from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { useEffect, useEffectEvent, useState, type ReactNode } from "react";
import { ActivityIndicator, View } from "react-native";

import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { useStableCallback } from "../../lib/useStableCallback";
import { useEnvironmentServerConfig } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { useEnvironmentSessionId, useEnvironmentsWithScope } from "../../state/session";
import { checkPhoneFiles, fileChecks } from "./phoneAppFiles";
import { TunnelWebView, phoneAppVersion } from "../browser/TunnelWebView";
import { useRetryEnvironment } from "../connection/useRetryEnvironment";
import { useClosePhoneApp, useMacHandoff, useOpenPhoneApp } from "../mac-handoff/macHandoffState";
import { resolvePairedMacDestinations } from "../mac-handoff/pairedMacs";
import { AppArtwork } from "./AppArtwork";
import { editorApp } from "./editorCompanion";
import { EditorLaunch } from "./EditorLaunch";
import { webApps } from "./launcherEditors";
import { registerPhoneEditorTarget } from "./phoneEditor";
import { useLibrary } from "./useLibrary";

/** How long the page says it is connecting before it says the Mac is offline. */
const CONNECTING_MS = 8_000;

/** The one plain page an app shows instead of itself: what is wrong and one thing to do. */
export function AppPage(props: {
  readonly id: string;
  readonly title: string;
  readonly detail?: string | undefined;
  readonly busy?: boolean;
  readonly children?: ReactNode;
}) {
  return (
    <View className="flex-1 items-center justify-center gap-4 px-8">
      <AppArtwork id={props.id} size={72} />
      <View className="items-center gap-1.5">
        <AppText className="text-center text-xl font-t3-bold text-foreground">
          {props.title}
        </AppText>
        {props.detail ? (
          <AppText className="text-center text-sm text-foreground-muted">{props.detail}</AppText>
        ) : null}
      </View>
      {props.busy ? <ActivityIndicator /> : props.children ? <View>{props.children}</View> : null}
    </View>
  );
}

/** A Mac that is away: connecting, then offline with one way to ask again. */
export function MacWaiting(props: {
  readonly id: string;
  readonly appName: string;
  readonly macId: EnvironmentId;
  readonly macName: string;
  readonly visible: boolean;
}) {
  const gt = useGT();
  const retry = useRetryEnvironment();
  const [gaveUp, setGaveUp] = useState(false);
  const reconnect = useEffectEvent((id: EnvironmentId) => void retry(id));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Opening the page asks the connection to try now, not at its next backoff.
  useEffect(() => {
    if (props.visible) reconnect(props.macId);
  }, [props.visible, props.macId]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A timer bounds how long the page reports a connection attempt.
  useEffect(() => {
    if (!props.visible || gaveUp) return;
    const timer = setTimeout(() => setGaveUp(true), CONNECTING_MS);
    return () => clearTimeout(timer);
  }, [props.visible, gaveUp]);
  if (!gaveUp)
    return <AppPage id={props.id} title={gt`Connecting to ${{ mac: props.macName }}`} busy />;
  return (
    <AppPage
      id={props.id}
      title={gt`${{ mac: props.macName }} is offline`}
      detail={
        webApps.find((app) => app.id === props.id)?.offline ??
        gt`${{ app: props.appName }} opens from it.`
      }
    >
      <Button
        tone="primary"
        label={gt`Try again`}
        onPress={() => {
          setGaveUp(false);
          void retry(props.macId);
        }}
      />
    </AppPage>
  );
}

/** One Mac, whether or not it is reachable right now. */
function useMac(macId: string) {
  const { environments } = useEnvironments();
  const maintainable = useEnvironmentsWithScope(environments, AuthEnvironmentMaintainScope);
  const terminal = useEnvironmentsWithScope(environments, AuthTerminalOperateScope);
  const environment = environments.find((entry) => entry.environmentId === macId);
  const environmentId = environment?.environmentId ?? null;
  const destination =
    resolvePairedMacDestinations(environments, maintainable).find(
      (entry) => entry.environmentId === macId,
    ) ?? null;
  const session = useEnvironmentSessionId(environmentId);
  const config = useEnvironmentServerConfig(environmentId);
  const handoff = useMacHandoff(destination);
  return {
    environmentId,
    label: environment?.label,
    online: destination?.online === true,
    allowed: destination?.canOperate === true && terminal.has(macId as EnvironmentId),
    session,
    config,
    handoff,
  };
}

export function MacAppView({
  app,
  macId,
  onPageColor,
  visible,
}: {
  app: PhoneApp;
  macId: string;
  visible: boolean;
  onPageColor?: (color: string) => void;
}) {
  const gt = useGT();
  const { environmentId, label, online, allowed, session, config, handoff } = useMac(macId);
  const tunnelOff = config !== null && !allowsPreviewTunnel(config);
  const settingOff =
    config?.settings.enablePreviewTunnel === false &&
    config.managedPolicy?.limits?.previewTunnel !== false;
  const { library, loaded, loadFailed, reload, resolveStore, remove } = useLibrary();
  const macName = label ?? library.macs?.[macId]?.name ?? gt`Mac`;
  const retry = useRetryEnvironment();
  const open = useOpenPhoneApp();
  const close = useClosePhoneApp();
  const [launch, setLaunch] = useState<{
    launchId: string | null;
    closable: boolean;
    version: string;
    session: string | null;
    seed: string;
  } | null>(null);
  const [failed, setFailed] = useState(false);
  const [missing, setMissing] = useState(false);
  const pinned = launch?.launchId === null;
  const portable = app.needsMac === false;
  // Do not replace the canvas under a person's fingers. An already-loaded static page
  // can keep editing after disconnect. The next open uses its complete local copy.
  if (!online && launch && !pinned && (!portable || !visible)) setLaunch(null);
  if (online && missing) setMissing(false);
  const listed = handoff.snapshot?.phoneApps;
  const current = listed?.find((entry) => entry.id === app.id);
  const usable = online && allowed && !tunnelOff && session !== null;
  const start = async (signal: AbortSignal) => {
    if (!environmentId) return;
    const check = fileChecks.get(macId)?.get(app.id);
    const eligible =
      portable &&
      (!online ||
        (current?.needsMac === false && check?.checked && check.version === current.version));
    const kept = eligible ? await phoneAppVersion(macId, app.id).catch(() => null) : null;
    if (signal.aborted) return;
    if (!online && !kept) {
      setMissing(true);
      return;
    }
    const seed = await resolveStore(macId, app.id, online ? (session ?? "") : "");
    if (signal.aborted) return;
    if (!seed) {
      setFailed(true);
      return;
    }
    if (
      kept &&
      (!online || (check?.checked && !check.controller.signal.aborted && kept === current?.version))
    ) {
      setLaunch({ launchId: null, closable: false, version: kept, seed, session });
      return;
    }
    if (!current || !session || !usable) return;
    // Let the reply arrive even after dismissal so we can release its launch.
    const result = await open({ environmentId, input: { id: app.id, version: current.version } });
    if (signal.aborted) {
      // The page moved on while the Mac was still opening it.
      if (result._tag === "Success" && result.value.closable)
        void close({ environmentId, input: { launchId: result.value.launchId } });
      return;
    }
    if (result._tag !== "Success") {
      setFailed(true);
      handoff.refresh();
      return;
    }
    if (current.needsMac === false && !check?.controller.signal.aborted) {
      void checkPhoneFiles(environmentId, app.id, current.version, result.value.launchId);
    }
    setLaunch({
      launchId: result.value.launchId,
      closable: result.value.closable === true,
      version: current.version,
      session,
      seed,
    });
  };

  const autoOpen = useEffectEvent(start);
  const request =
    visible &&
    loaded &&
    !loadFailed &&
    environmentId &&
    !failed &&
    !pinned &&
    (online ? usable && current && launch?.session !== session : portable && !launch && !missing)
      ? JSON.stringify([macId, app.id, online, session, current?.version, current?.needsMac])
      : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Holds a launch on the Mac for this page once the paired session resolves.
  useEffect(() => {
    if (!request) return;
    const controller = new AbortController();
    queueMicrotask(() => {
      if (!controller.signal.aborted) void autoOpen(controller.signal);
    });
    return () => controller.abort();
  }, [request]);

  const endLaunch = useEffectEvent((launchId: string) => {
    if (environmentId) void close({ environmentId, input: { launchId } });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Releases the Mac's launch when this page closes or replaces it.
  useEffect(() => {
    if (!launch?.closable || !launch.launchId) return;
    const { launchId } = launch;
    return () => endLaunch(launchId);
  }, [launch]);

  const reopen = useStableCallback(() => setLaunch(null));
  const records = handoff.snapshot?.phoneRequests;
  const accessHint = settingOff
    ? gt`App access is off on ${{ mac: macName }}`
    : gt`Edit on your Mac.`;
  const editHint =
    tunnelOff || !allowed || handoff.snapshot?.macOnly
      ? accessHint
      : handoff.snapshot && !records
        ? gt`Update the Mac app to edit.`
        : undefined;
  const unavailable = (current ?? app).canEdit
    ? (handoff.snapshot?.phoneRequestError ?? (online ? editHint : undefined))
    : undefined;
  const change = records?.find((r) => r.id === app.id);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The dock and drawer follow the mounted app and its Mac subscription.
  useEffect(() => {
    if (!visible || !launch || !environmentId || failed) return;
    const { baseUrl } = editorApp({ id: app.id, macId: environmentId });
    const updateReady = !!current && current.version !== launch.version;
    return registerPhoneEditorTarget(baseUrl, {
      environmentId,
      appId: app.id,
      appName: app.name,
      mac: macName,
      openedVersion: launch.version,
      updateReady,
      online: !!(usable && current),
      canEdit: !!(current ?? app).canEdit,
      request: change?.state === "saved" && !updateReady ? undefined : change,
      unavailable,
      reopen,
    });
  }, [
    app,
    visible,
    launch,
    environmentId,
    failed,
    current,
    macName,
    usable,
    change,
    unavailable,
    reopen,
  ]);

  const canShow = pinned
    ? !online || (usable && (!listed || current?.needsMac === false))
    : (!online && portable && visible) || (usable && launch?.session === session);
  if (launch && canShow && environmentId && !failed)
    return (
      <EditorLaunch
        key={launch.launchId ?? "local"}
        id={app.id}
        {...(launch.launchId && !portable ? { onTimeout: () => setFailed(true) } : {})}
      >
        {(reveal) => (
          <TunnelWebView
            className="flex-1"
            environmentId={environmentId}
            phoneApp={
              launch.launchId === null
                ? {
                    id: JSON.stringify([launch.seed, app.id]),
                    launchId: null,
                    appId: app.id,
                    version: launch.version,
                  }
                : { id: JSON.stringify([launch.seed, app.id]), launchId: launch.launchId }
            }
            url="http://localhost:8123/"
            onNavigationChange={({ loading, url, pageColor }) => {
              if (loading || !url || url === "about:blank") return;
              if (pageColor) onPageColor?.(pageColor);
              reveal();
            }}
            onLoadError={() => setFailed(true)}
          />
        )}
      </EditorLaunch>
    );

  const tryAgain = (
    <Button
      tone="primary"
      label={gt`Try again`}
      onPress={() => {
        // A launch that failed to load is replaced, since the Mac may have ended it.
        setLaunch(null);
        setFailed(false);
        setMissing(false);
        if (loadFailed) reload();
        if (environmentId) void retry(environmentId);
        handoff.refresh();
      }}
    />
  );
  if (
    loadFailed ||
    failed ||
    (usable &&
      !current &&
      !handoff.loading &&
      (!listed || handoff.snapshot?.unreadablePhoneAppIds?.includes(app.id)))
  )
    return (
      <AppPage id={app.id} title={gt`Couldn’t open ${{ app: app.name }}`}>
        {tryAgain}
      </AppPage>
    );
  if (!online && portable && !missing && environmentId) return <EditorLaunch id={app.id} />;
  if (!online)
    return (
      <MacWaiting
        id={app.id}
        appName={app.name}
        macId={macId as EnvironmentId}
        macName={macName}
        visible={visible}
      />
    );
  if (session === null) return <EditorLaunch id={app.id} />;
  if (!allowed)
    return (
      <AppPage
        id={app.id}
        title={gt`Full access needed`}
        detail={gt`Pair again with full access to ${{ mac: macName }}.`}
      />
    );
  if (tunnelOff)
    return (
      <AppPage
        id={app.id}
        title={accessHint}
        detail={settingOff ? gt`Turn it on in Settings → Sharing & access.` : undefined}
      />
    );
  if (listed && !current && !handoff.snapshot?.unreadablePhoneAppIds?.includes(app.id))
    return (
      <AppPage id={app.id} title={gt`No longer on ${{ mac: macName }}`}>
        <Button tone="primary" label={gt`Remove from Home`} onPress={() => void remove(app.id)} />
      </AppPage>
    );
  return <EditorLaunch id={app.id} />;
}
