import { useStableCallback } from "../../lib/useStableCallback";
import { editorApp } from "./editorCompanion";
import { registerPhoneEditor } from "./phoneEditor";

import type { PhoneApp } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { useEffect, useEffectEvent, useState } from "react";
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
import {
  useMacHandoff,
  useEditPhoneApp,
  useOpenPhoneApp,
  usePairedMacs,
} from "../mac-handoff/macHandoffState";
import { AppArtwork } from "./AppArtwork";
import { useLauncherEditors } from "./useLauncherEditors";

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
  const [launch, setLaunch] = useState<{
    launchId: string;
    version: string;
    session: string;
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
  const start = async (signal?: AbortSignal) => {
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
    setLaunch({ ...result.value, session, version: current.version });
    if (!trusted)
      void remember(app.id, {
        name: app.name,
        mac: mac.name,
        environmentId,
        sessionId: session,
        website: false,
      });
  };
  const sendEdit = useEditPhoneApp();
  const submit = useStableCallback(sendEdit);
  const editableVersion =
    trusted &&
    valid &&
    visible &&
    !failed &&
    (app.id === "t3" || app.id === "posthog") &&
    launch?.session === session &&
    launch &&
    (current?.canEdit || app.canEdit)
      ? launch.version
      : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Withdraw the paired destination when the app is hidden, disconnected or replaced.
  useEffect(() => {
    if (!editableVersion || !environmentId || !mac?.name) return;
    const id = app.id;
    if (id !== "t3" && id !== "posthog") return;
    const { baseUrl } = editorApp({ id, macId: environmentId });
    return registerPhoneEditor(baseUrl, {
      environmentId,
      mac: mac.name,
      ready: current?.canEdit === true && current.version === editableVersion,
      async send(prompt) {
        const result = await submit({
          environmentId,
          input: { id, version: editableVersion, prompt },
        });
        return result._tag === "Success" ? result.value.threadId : null;
      },
    });
  }, [
    app.id,
    editableVersion,
    environmentId,
    mac?.name,
    current?.version,
    current?.canEdit,
    submit,
  ]);
  const foreground = useAppForeground();
  const watch = !!(
    visible &&
    foreground &&
    valid &&
    launch &&
    !failed &&
    launch.version === current?.version
  );
  const refresh = useEffectEvent(handoff.refresh);
  // Desktop publishes handoff changes, but saving from an app chat does not trigger a handoff.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Check for saves only while the paired page is on screen.
  useEffect(() => {
    if (!watch) return;
    refresh();
    const timer = setInterval(() => refresh(), 15_000);
    return () => clearInterval(timer);
  }, [watch]);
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
      <>
        {current && current.version !== launch.version ? (
          <Button
            size="compact"
            tone="text"
            label={gt`Reopen with latest changes`}
            disabled={busy}
            onPress={() => void start()}
          />
        ) : null}
        <EditorLaunch key={launch.launchId} id={app.id} onTimeout={() => setFailed(true)}>
          {(reveal) => (
            <TunnelWebView
              className="flex-1"
              environmentId={environmentId}
              phoneApp={{ id: JSON.stringify([session, app.id]), launchId: launch.launchId }}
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
      </>
    );
  const pending = busy || ready || (valid && !current && handoff.loading);
  if (pending) return <EditorLaunch id={app.id} />;
  const name = mac?.name ?? choice?.mac ?? gt`Mac`;
  const message = !mac?.online
    ? gt`${{ mac: name }} is offline. Open Agent Native on your Mac to reconnect.`
    : tunnelOff
      ? gt`Turn on the preview tunnel on ${{ mac: name }} to open apps here.`
      : !valid
        ? gt`This device needs full access to ${{ mac: name }}.`
        : failed || !current
          ? gt`Couldn't open ${{ app: app.name }} on ${{ mac: name }}.`
          : app.id === "posthog"
            ? gt`View dashboards using the PostHog account signed in on ${{ mac: name }}. Keep your Mac online.`
            : app.id === "t3"
              ? gt`Use your saved mods and work in your Mac’s Agent Native T3 projects. Keep ${{ mac: name }} online.`
              : gt`Open the latest version from ${{ mac: name }} each time. Your Mac must be online. Documents stay on this device.`;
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
        <Button fullWidth tone="text" label={gt`Use website`} onPress={onWebsite} />
      ) : null}
    </View>
  );
}
