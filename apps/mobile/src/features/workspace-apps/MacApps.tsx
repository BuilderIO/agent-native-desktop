import type { EditPhoneApp, EnvironmentId, PhoneApp } from "@t3tools/contracts";
import { AuthEnvironmentMaintainScope, AuthTerminalOperateScope } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { useEffect, useEffectEvent, useState, type ReactNode } from "react";
import { ActivityIndicator, View } from "react-native";

import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { useStableCallback } from "../../lib/useStableCallback";
import { useEnvironmentPreviewTunnelOff } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { useEnvironmentSessionId, useEnvironmentsWithScope } from "../../state/session";
import { TunnelWebView } from "../browser/TunnelWebView";
import { useRetryEnvironment } from "../connection/useRetryEnvironment";
import {
  useClosePhoneApp,
  useEditPhoneApp,
  useMacHandoff,
  useOpenPhoneApp,
} from "../mac-handoff/macHandoffState";
import { resolvePairedMacDestinations } from "../mac-handoff/pairedMacs";
import { AppArtwork } from "./AppArtwork";
import { editorApp } from "./editorCompanion";
import { EditorLaunch } from "./EditorLaunch";
import { webApps } from "./launcherEditors";
import { registerPhoneEditor } from "./phoneEditor";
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
  const tunnelOff = useEnvironmentPreviewTunnelOff(environmentId);
  const handoff = useMacHandoff(destination);
  return {
    environmentId,
    label: environment?.label,
    online: destination?.online === true,
    allowed: destination?.canOperate === true && terminal.has(macId as EnvironmentId),
    session,
    tunnelOff,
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
  const { environmentId, label, online, allowed, session, tunnelOff, handoff } = useMac(macId);
  const { library, loaded, loadFailed, reload, resolveStore, remove } = useLibrary();
  const macName = label ?? library.macs?.[macId]?.name ?? gt`Mac`;
  const retry = useRetryEnvironment();
  const open = useOpenPhoneApp();
  const close = useClosePhoneApp();
  const [launch, setLaunch] = useState<{
    launchId: string;
    closable: boolean;
    version: string;
    session: string;
    seed: string;
  } | null>(null);
  const [failed, setFailed] = useState(false);
  // A launch does not outlive the connection that made it.
  if (!online && launch) setLaunch(null);
  if (!online && failed) setFailed(false);
  const listed = handoff.snapshot?.phoneApps;
  const current = listed?.find((entry) => entry.id === app.id);
  const usable = online && allowed && !tunnelOff && session !== null;
  const start = async (signal: AbortSignal) => {
    if (!current || !environmentId || !session) return;
    const seed = await resolveStore(macId, app.id, session);
    if (signal.aborted) return;
    if (!seed) {
      setFailed(true);
      return;
    }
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
    visible && loaded && usable && current && launch?.session !== session && !failed
      ? JSON.stringify([macId, app.id, session, current.version])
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
    if (!launch?.closable) return;
    const { launchId } = launch;
    return () => endLaunch(launchId);
  }, [launch]);

  const sendEdit = useEditPhoneApp();
  const submit = useStableCallback(sendEdit);
  const editableVersion =
    usable && visible && !failed && current?.canEdit && launch?.session === session
      ? launch.version
      : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Withdraw the paired destination when the app is hidden, disconnected or replaced.
  useEffect(() => {
    if (!editableVersion || !environmentId) return;
    // Only apps the Mac marks editable reach this.
    const id = app.id as EditPhoneApp["id"];
    const { baseUrl } = editorApp({ id, macId: environmentId });
    return registerPhoneEditor(baseUrl, {
      environmentId,
      mac: macName,
      ready: current?.version === editableVersion,
      async send(prompt) {
        const result = await submit({
          environmentId,
          input: { id, version: editableVersion, prompt },
        });
        return result._tag === "Success" ? result.value.threadId : null;
      },
    });
  }, [app.id, editableVersion, environmentId, macName, current?.version, submit]);

  if (launch && usable && environmentId && launch.session === session && !failed)
    return (
      <EditorLaunch key={launch.launchId} id={app.id} onTimeout={() => setFailed(true)}>
        {(reveal) => (
          <TunnelWebView
            className="flex-1"
            environmentId={environmentId}
            phoneApp={{ id: JSON.stringify([launch.seed, app.id]), launchId: launch.launchId }}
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
        if (loadFailed) reload();
        if (environmentId) void retry(environmentId);
        handoff.refresh();
      }}
    />
  );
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
        title={gt`App access is off on ${{ mac: macName }}`}
        detail={gt`Turn it on in Settings → Sharing & access.`}
      />
    );
  if (listed && !current && !handoff.snapshot?.unreadablePhoneAppIds?.includes(app.id))
    return (
      <AppPage id={app.id} title={gt`No longer on ${{ mac: macName }}`}>
        <Button tone="primary" label={gt`Remove from Home`} onPress={() => void remove(app.id)} />
      </AppPage>
    );
  if (loadFailed || failed || (!current && !handoff.loading))
    return (
      <AppPage id={app.id} title={gt`Couldn’t open ${{ app: app.name }}`}>
        {tryAgain}
      </AppPage>
    );
  return <EditorLaunch id={app.id} />;
}
