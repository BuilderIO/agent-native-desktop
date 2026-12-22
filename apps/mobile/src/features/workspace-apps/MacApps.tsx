import { editorApp } from "./editorCompanion";
import {
  editSessionKey,
  markPhoneEditSaved,
  notePhoneEditReopened,
  registerPhoneEditorTarget,
} from "./phoneEditor";

import type { PhoneApp } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { View } from "react-native";

import { EditorLaunch } from "./EditorLaunch";
import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Menu } from "../../components/ui/Menu";
import { Chip } from "../../components/ui/Chip";
import { subscribeAppActive, useAppForeground } from "../../lib/appState";
import { useEnvironmentPreviewTunnelOff } from "../../state/entities";
import { useEnvironmentSessionId } from "../../state/session";
import { TunnelWebView } from "../browser/TunnelWebView";
import { useMacHandoff, useOpenPhoneApp, usePairedMacs } from "../mac-handoff/macHandoffState";
import { AppArtwork } from "./AppArtwork";
import { useLauncherEditors } from "./useLauncherEditors";

const PHONE_ORIGIN = "http://localhost:8123";

/** Extract a safe same-origin relative path (no query string or credentials) to restore on Reopen. */
export function extractSafeRelativeRoute(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.origin !== PHONE_ORIGIN && parsed.origin !== "http://t3lo.test:8123") return null;
    const pathname = parsed.pathname.startsWith("/") ? parsed.pathname : "/";
    const hash = parsed.hash && parsed.hash.length <= 256 ? parsed.hash : "";
    return `${pathname}${hash}`;
  } catch {
    return null;
  }
}

export function useMacLibrary() {
  const paired = usePairedMacs();
  const mac = paired.selectedDestination;
  const handoff = useMacHandoff(paired.canOpenApps ? mac : null);
  const { apps } = useLauncherEditors();
  const session = useEnvironmentSessionId(mac?.environmentId ?? null);
  const tunnelOff = useEnvironmentPreviewTunnelOff(mac?.environmentId ?? null);
  // A previous choice records trust, not availability. Only the selected session knows what can open.
  const items =
    mac?.online && paired.canOpenApps && session && !tunnelOff
      ? (handoff.snapshot?.phoneApps ?? [])
      : [];
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Desktop saves can happen while this client is suspended.
  useEffect(
    () => (mac?.online ? subscribeAppActive(handoff.refresh) : undefined),
    [mac?.online, handoff.refresh],
  );
  return { ...paired, mac, items, apps };
}

export function MacPicker({ library }: { library: ReturnType<typeof useMacLibrary> }) {
  const gt = useGT();
  const { mac, destinations, selectDestination } = library;
  if (!mac || destinations.length < 2) return null;
  return (
    <View className="self-start">
      <Menu
        accessibilityLabel={gt`Choose Mac`}
        shouldOpenOnLongPress={false}
        actions={destinations.map((d) => ({
          id: d.environmentId,
          title: d.name,
          state: d === mac ? "on" : undefined,
        }))}
        onPressAction={({ nativeEvent }) => {
          const next = destinations.find((d) => d.environmentId === nativeEvent.event);
          if (next) selectDestination(next.environmentId);
        }}
      >
        <Chip size="small" label={mac.name} trailingIcon="chevron.down" />
      </Menu>
    </View>
  );
}

export function MacAppView({
  app,
  macId,
  onWebsite,
  onPageColor,
  visible,
}: {
  app: PhoneApp;
  macId: string;
  visible: boolean;
  onPageColor?: (color: string) => void;
  onWebsite?: (() => void) | undefined;
}) {
  const gt = useGT();
  const { destinations, selectedDestination, canOpenApps } = usePairedMacs();
  const mac = destinations.find((m) => m.environmentId === macId);
  const environmentId = mac?.environmentId ?? null;
  const session = useEnvironmentSessionId(environmentId);
  const tunnelOff = useEnvironmentPreviewTunnelOff(environmentId);
  const handoff = useMacHandoff(mac ?? null);
  const { choices, remember } = useLauncherEditors();
  const choice = choices[app.id];
  const trusted =
    choice?.environmentId === macId && choice.sessionId === session && !choice.website;
  const open = useOpenPhoneApp();
  const lastRelativeRouteRef = useRef<string>("/");
  const [launch, setLaunch] = useState<{
    launchId: string;
    version: string;
    session: string;
    initialUrl: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const current = handoff.snapshot?.phoneApps?.find((entry) => entry.id === app.id);
  const valid =
    mac?.online &&
    canOpenApps &&
    selectedDestination?.environmentId === macId &&
    !tunnelOff &&
    session;
  const start = async (signal?: AbortSignal, preserveRoute = false) => {
    if (!valid || !current || !environmentId || !session || busy) return;
    if (!signal) setBusy(true);
    const result = await open(
      { environmentId, input: { id: app.id, version: current.version } },
      signal ? { signal } : undefined,
    );
    if (signal?.aborted) return;
    if (!signal) setBusy(false);
    if (result._tag !== "Success") {
      setFailed(true);
      handoff.refresh();
      return;
    }
    setFailed(false);
    const nextRoute = preserveRoute ? lastRelativeRouteRef.current : "/";
    setLaunch({
      ...result.value,
      session,
      version: current.version,
      initialUrl: `${PHONE_ORIGIN}${nextRoute}`,
    });
    notePhoneEditReopened(editSessionKey(environmentId, app.id), current.version);
    if (!trusted)
      void remember(app.id, {
        name: app.name,
        mac: mac.name,
        environmentId,
        sessionId: session,
        website: false,
      });
  };
  const reopen = useEffectEvent(() => {
    void start(undefined, true);
  });

  // Notify the edit session whenever the Mac pushes a newly saved version for this app.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Syncs pushed Mac save versions into the phone edit session store.
  useEffect(() => {
    if (!environmentId || !launch || !current) return;
    if (current.version !== launch.version) {
      markPhoneEditSaved(
        editSessionKey(environmentId, app.id),
        current.version,
        current.savedByMessageId,
      );
    }
  }, [environmentId, app.id, launch, current]);

  // Publish live Mac edit metadata for any app the Mac declares editable (no hardcoded app IDs).
  const canEdit = Boolean(current?.canEdit ?? app.canEdit);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Publishes live Mac app version and Reopen handler for the edit bar and drawer.
  useEffect(() => {
    if (!environmentId || !mac?.name || !launch || launch.session !== session || failed) return;
    const { baseUrl } = editorApp({ id: app.id, macId: environmentId });
    return registerPhoneEditorTarget(baseUrl, {
      environmentId,
      mac: mac.name,
      appId: app.id,
      appName: current?.name ?? app.name,
      openedVersion: launch.version,
      latestVersion: current?.version ?? launch.version,
      ...(current?.savedByMessageId ? { savedByMessageId: current.savedByMessageId } : {}),
      canEdit,
      ...(handoff.snapshot?.phoneApprovalAllowed !== undefined
        ? { phoneApprovalAllowed: handoff.snapshot.phoneApprovalAllowed }
        : {}),
      online: Boolean(valid),
      reopen,
    });
  }, [
    app.id,
    app.name,
    canEdit,
    current?.name,
    current?.savedByMessageId,
    current?.version,
    environmentId,
    failed,
    handoff.snapshot?.phoneApprovalAllowed,
    launch,
    mac?.name,
    session,
    valid,
  ]);

  const foreground = useAppForeground();
  const pushesUpdates = handoff.snapshot?.pushesUpdates === true;
  const watchLegacyPoll = !!(
    !pushesUpdates &&
    visible &&
    foreground &&
    valid &&
    launch &&
    !failed &&
    launch.version === current?.version
  );
  const refresh = useEffectEvent(handoff.refresh);
  // Only poll every 15s on legacy Macs that cannot push edition saves over desktopHandoff.subscribe.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Legacy fallback poll when Mac does not support push updates.
  useEffect(() => {
    if (!watchLegacyPoll) return;
    refresh();
    const timer = setInterval(() => refresh(), 15_000);
    return () => clearInterval(timer);
  }, [watchLegacyPoll]);

  const autoOpen = useEffectEvent(start);
  const ready = !!(
    visible &&
    trusted &&
    valid &&
    current &&
    launch?.session !== session &&
    !failed
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Open a previously trusted app only after the paired session resolves.
  useEffect(() => {
    if (!ready) return;
    const controller = new AbortController();
    queueMicrotask(() => {
      if (!controller.signal.aborted) void autoOpen(controller.signal);
    });
    return () => controller.abort();
  }, [ready]);

  if (launch && valid && environmentId && launch.session === session && !failed)
    return (
      <EditorLaunch key={launch.launchId} id={app.id} onTimeout={() => setFailed(true)}>
        {(reveal) => (
          <TunnelWebView
            className="flex-1"
            environmentId={environmentId}
            phoneApp={{ id: JSON.stringify([session, app.id]), launchId: launch.launchId }}
            url={launch.initialUrl}
            onNavigationChange={({ loading, url, pageColor }) => {
              if (url) {
                const route = extractSafeRelativeRoute(url);
                if (route) lastRelativeRouteRef.current = route;
              }
              if (loading || !url || url === "about:blank") return;
              if (pageColor) onPageColor?.(pageColor);
              reveal();
            }}
            onLoadError={() => setFailed(true)}
          />
        )}
      </EditorLaunch>
    );
  const pending = busy || ready || (valid && !current && handoff.loading);
  if (pending) return <EditorLaunch id={app.id} />;
  const name = mac?.name ?? choice?.mac ?? gt`Mac`;
  const message = !mac?.online
    ? gt`${{ mac: name }} is offline. Open Agent Native on your Mac to reconnect.`
    : tunnelOff
      ? gt`App access is off on ${{ mac: name }}.`
      : !valid
        ? gt`This device needs full access to ${{ mac: name }}.`
        : failed || !current
          ? gt`Couldn't open ${{ app: app.name }} on ${{ mac: name }}.`
          : app.id === "posthog"
            ? gt`Uses the PostHog account on ${{ mac: name }}.`
            : app.id === "t3"
              ? gt`Uses your Agent Native projects on ${{ mac: name }}.`
              : gt`Opens from ${{ mac: name }}. Documents stay on this iPhone.`;
  return (
    <View className="flex-1 items-center justify-center gap-4 px-8">
      <AppArtwork id={app.id} size={64} />
      <AppText className="text-xl font-t3-bold text-foreground">{app.name}</AppText>

      <AppText className="text-center text-sm text-foreground-muted">{message}</AppText>
      <Button
        tone="primary"
        fullWidth
        label={valid && current && !failed ? gt`Open from ${{ mac: name }}` : gt`Try again`}
        onPress={() => {
          if (valid && current) void start();
          else handoff.refresh();
        }}
      />
      {onWebsite ? (
        <Button fullWidth tone="text" label={gt`Open website`} onPress={onWebsite} />
      ) : null}
    </View>
  );
}
