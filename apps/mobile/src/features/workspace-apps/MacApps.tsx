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
import { TunnelWebView, keepPhoneApp, phoneAppVersion } from "../browser/TunnelWebView";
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
import { rememberStore, storeSeed } from "./macLibrary";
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
      {props.busy ? <ActivityIndicator /> : props.children}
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
  const { environmentId, online, allowed, session, tunnelOff, handoff } = useMac(macId);
  const { library, legacy, loaded, update, remove } = useLibrary();
  const macName = library.macs?.[macId]?.name ?? gt`Mac`;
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
  const [kept, setKept] = useState<string | null | undefined>(
    app.needsMac === false ? undefined : null,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read the last complete version once for this Mac and app, independently of connectivity.
  useEffect(() => {
    if (app.needsMac !== false) return;
    let active = true;
    void phoneAppVersion(macId, app.id).then(
      (version) => {
        if (active) setKept(version);
      },
      () => {
        if (active) setKept(null);
      },
    );
    return () => {
      active = false;
    };
  }, [macId, app.id, app.needsMac]);
  const [pinned, setPinned] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  // A launch does not outlive the connection that made it.
  if (!online && launch) setLaunch(null);
  if (!online && failed && !pinned) setFailed(false);
  const listed = handoff.snapshot?.phoneApps;
  const current = listed?.find((entry) => entry.id === app.id);
  const usable = online && allowed && !tunnelOff && session !== null;
  const seed = storeSeed({
    library,
    legacy,
    environmentId: macId,
    appId: app.id,
    session: session ?? "",
  });
  const canUseFiles =
    environmentId &&
    loaded &&
    seed &&
    app.needsMac === false &&
    (!online || (usable && (!listed || current?.needsMac === false)));
  if (!pinned && !launch && canUseFiles && kept && (!online || kept === (current ?? app).version))
    setPinned(kept);
  const start = async (signal: AbortSignal) => {
    if (!current || !environmentId || !session) return;
    const result = await open(
      { environmentId, input: { id: app.id, version: current.version } },
      { signal },
    );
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
    if (current.needsMac === false) {
      void keepPhoneApp(environmentId, app.id, current.version, result.value.launchId)
        .then((saved) => {
          if (saved) setKept(current.version);
        })
        .catch(() => {
          /* The live page and any prior complete version remain available. */
        });
    }
    void update((value) => rememberStore(value, macId, app.id, seed));
    setLaunch({
      launchId: result.value.launchId,
      closable: result.value.closable === true,
      version: current.version,
      session,
      seed,
    });
  };

  const autoOpen = useEffectEvent(start);
  const ready = !!(
    visible &&
    loaded &&
    usable &&
    current &&
    kept !== undefined &&
    !pinned &&
    launch?.session !== session &&
    !failed
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Holds a launch on the Mac for this page once the paired session resolves.
  useEffect(() => {
    if (!ready) return;
    const controller = new AbortController();
    queueMicrotask(() => {
      if (!controller.signal.aborted) void autoOpen(controller.signal);
    });
    return () => controller.abort();
  }, [ready]);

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
    usable && visible && !failed && current?.canEdit
      ? (pinned ?? (launch?.session === session ? launch.version : null))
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

  if (kept === undefined) return <EditorLaunch id={app.id} />;
  const page =
    pinned && canUseFiles
      ? { id: JSON.stringify([seed, app.id]), launchId: null, appId: app.id, version: pinned }
      : launch && usable && launch.session === session
        ? { id: JSON.stringify([launch.seed, app.id]), launchId: launch.launchId }
        : null;
  const failPage = () => setFailed(true);
  if (page && environmentId && !failed)
    return (
      // WebKit owns the local navigation deadline. A wall timer can kill its protected process during startup.
      <EditorLaunch
        key={page.launchId ?? "local"}
        id={app.id}
        {...(page.launchId ? { onTimeout: failPage } : {})}
      >
        {(reveal) => (
          <TunnelWebView
            className="flex-1"
            environmentId={environmentId}
            phoneApp={page}
            url="http://localhost:8123/"
            onNavigationChange={({ loading, url, pageColor }) => {
              if (loading || !url || url === "about:blank") return;
              if (pageColor) onPageColor?.(pageColor);
              reveal();
            }}
            onLoadError={failPage}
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
        if (pinned) {
          setPinned(null);
          void phoneAppVersion(macId, app.id).then(setKept, () => setKept(null));
          setKept(undefined);
        }
        if (environmentId) void retry(environmentId);
        handoff.refresh();
      }}
    />
  );
  if (failed || (usable && listed === undefined && !handoff.loading))
    return (
      <AppPage id={app.id} title={gt`Couldn’t open ${{ app: app.name }}`}>
        {tryAgain}
      </AppPage>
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
  if (listed && !current)
    return (
      <AppPage id={app.id} title={gt`No longer on ${{ mac: macName }}`}>
        <Button tone="primary" label={gt`Remove from Home`} onPress={() => void remove(app.id)} />
      </AppPage>
    );
  return <EditorLaunch id={app.id} />;
}
