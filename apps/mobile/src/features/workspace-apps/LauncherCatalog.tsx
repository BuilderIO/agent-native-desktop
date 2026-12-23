import { useGT } from "gt-react-native";
import { useState, type ReactNode } from "react";
import { Keyboard, Pressable, View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { usePairedMacs } from "../mac-handoff/macHandoffState";
import { AppArtwork } from "./AppArtwork";
import { AppTile } from "./AppsHomeSection";
import { editOnMac } from "./editorCompanion";
import * as Dialog from "../../components/ui/Dialog";
import { deletePhoneFiles } from "./phoneAppFiles";
import { storeSeed, WEB_COPY, type LibraryApp } from "./macLibrary";
import { ModGallery } from "./ModGallery";
import { useLibrary } from "./useLibrary";
import { useOpenLibraryApp } from "./useOpenLibraryApp";

export type LauncherTab = "library" | "store" | "mods";

/** Home holds the apps a person has. Add lists every app once, their own copies first. */
export function catalogApps(apps: ReadonlyArray<LibraryApp>, tab: LauncherTab) {
  if (tab === "library") return apps.filter((app) => app.onHome);
  return [...apps].sort((a, b) => Number(b.copies.length > 0) - Number(a.copies.length > 0));
}

export interface StoreRow {
  readonly key: string;
  readonly name: string;
  readonly detail: string;
  readonly icon: ReactNode;
  readonly owned: boolean;
  readonly deleting?: boolean;
  readonly onPress: () => void;
  readonly details?: ReactNode;
}

function Row(props: { readonly row: StoreRow }) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const { row } = props;
  const action = row.owned ? gt`Open` : gt`Get`;
  return (
    <View className="gap-2 border-b border-border-subtle py-3 last:border-b-0">
      <View className="flex-row items-center gap-3">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`About ${{ name: row.name }}`}
          accessibilityState={{ expanded }}
          className="min-w-0 flex-1 flex-row items-center gap-3 active:opacity-75"
          onPress={() => {
            Keyboard.dismiss();
            setExpanded((value) => !value);
          }}
          disabled={!row.details}
        >
          {row.icon}
          <View className="min-w-0 flex-1 gap-0.5">
            <Text className="font-t3-medium text-foreground" numberOfLines={1}>
              {row.name}
            </Text>
            <Text className="text-xs text-foreground-muted" numberOfLines={1}>
              {row.detail}
            </Text>
          </View>
        </Pressable>
        <View>
          <Button
            tone={row.owned ? "secondary" : "primary"}
            label={action}
            accessibilityLabel={
              row.owned ? gt`Open ${{ name: row.name }}` : gt`Get ${{ name: row.name }}`
            }
            disabled={row.deleting}
            onPress={row.onPress}
          />
        </View>
      </View>
      {expanded ? row.details : null}
    </View>
  );
}

export function StoreRows(props: { readonly rows: ReadonlyArray<StoreRow> }) {
  return (
    <View>
      {props.rows.map((row) => (
        <Row key={row.key} row={row} />
      ))}
    </View>
  );
}

function DetailAction(props: {
  readonly label: string;
  readonly onPress: () => void;
  readonly destructive?: boolean;
  readonly loading?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      accessibilityState={{ busy: !!props.loading, disabled: !!props.loading }}
      disabled={props.loading}
      className="min-h-10 flex-row items-center gap-2 active:opacity-70"
      onPress={props.onPress}
    >
      <Text
        className={
          props.destructive
            ? "shrink text-sm font-t3-medium text-danger-foreground"
            : "shrink text-sm font-t3-medium text-primary-text"
        }
      >
        {props.label}
      </Text>
      {props.loading ? <AppActivityIndicator colorClassName="accent-foreground-muted" /> : null}
    </Pressable>
  );
}

/** Where an app's copies are chosen, and everything else that is not opening it. */
function AppDetails({
  app,
  onDeleteData,
  deleting,
}: {
  readonly deleting: boolean;
  readonly app: LibraryApp;
  readonly onDeleteData: (() => void) | undefined;
}) {
  const gt = useGT();
  const { pick, remove } = useLibrary();
  const open = useOpenLibraryApp();
  const macs = usePairedMacs().destinations;
  const choices = [
    ...app.copies.map((copy) => ({ value: copy.environmentId as string, label: copy.macName })),
    ...(app.web && app.copies.length ? [{ value: WEB_COPY, label: gt`Website` }] : []),
  ];
  const chosen =
    app.source.kind === "mac"
      ? app.source.environmentId
      : app.source.kind === "web"
        ? WEB_COPY
        : undefined;
  return (
    <View className="gap-2 rounded-2xl bg-card p-3">
      {choices.length > 1
        ? choices.map((choice) => (
            <Pressable
              key={choice.value}
              accessibilityRole="radio"
              accessibilityState={{ checked: choice.value === chosen }}
              className="min-h-10 flex-row items-center justify-between active:opacity-70"
              onPress={() => void pick(app.id, choice.value)}
            >
              <Text className="text-sm text-foreground">{choice.label}</Text>
              {choice.value === chosen ? (
                <SymbolView
                  name="checkmark"
                  size={14}
                  tintColorClassName="accent-icon"
                  type="monochrome"
                />
              ) : null}
            </Pressable>
          ))
        : null}
      {app.web?.note ? <Text className="text-sm text-foreground-muted">{app.web.note}</Text> : null}
      {app.web && !app.copies.length ? (
        <Text className="text-sm text-foreground-muted">{new URL(app.web.url).host}</Text>
      ) : null}
      {app.customizable ? (
        <Button
          size="compact"
          tone="secondary"
          label={gt`Customize on Mac`}
          onPress={() => {
            const { environmentId } = app.customizable!;
            // An away Mac cannot start a chat, so the app's page says so instead.
            if (!macs.some((mac) => mac.environmentId === environmentId && mac.online)) open(app);
            else
              void editOnMac(
                environmentId,
                gt`Customize ${{ app: app.name }} so I can open it on my phone.`,
              );
          }}
        />
      ) : null}
      {app.onHome ? (
        <DetailAction label={gt`Remove from Home`} onPress={() => void remove(app.id)} />
      ) : null}
      {onDeleteData ? (
        <DetailAction
          destructive
          label={gt`Delete data`}
          loading={deleting}
          onPress={onDeleteData}
        />
      ) : null}
    </View>
  );
}

export function LauncherCatalog(props: {
  readonly children?: ReactNode;
  readonly tab: LauncherTab;
  readonly query: string;
  readonly tileWidth: "20%" | "25%";
  /** Workspace apps, already filtered by the search, listed after the catalog in Add. */
  readonly workspaceRows: ReadonlyArray<StoreRow>;
}) {
  const gt = useGT();
  const [deleting, setDeleting] = useState<string | null>(null);
  const { apps, add, remove, library, legacy, resolveStore, loadFailed, reload } = useLibrary();
  const deleteAction = ({ id, name, source }: LibraryApp) => {
    if (source.kind !== "mac") return;
    const { environmentId, macName } = source;
    if (!storeSeed({ library, legacy, environmentId, appId: id, session: "" })) return;
    const clear = async () => {
      setDeleting(id);
      const seed = await resolveStore(environmentId, id, "");
      return seed ? deletePhoneFiles(environmentId, id, seed) : false;
    };
    const run = () => {
      void clear()
        .catch(() => false)
        .then((ok) => {
          setDeleting(null);
          if (!ok)
            Dialog.confirm({
              title: gt`Couldn’t delete data`,
              confirmText: gt`Try again`,
              destructive: true,
              onConfirm: run,
            });
        });
    };
    return () =>
      Dialog.confirm({
        title: gt`Delete ${{ name }} data?`,
        message: gt`This closes the app and deletes its data on this iPhone for ${{ mac: macName }}.`,
        confirmText: gt`Delete data`,
        destructive: true,
        onConfirm: run,
      });
  };
  const open = useOpenLibraryApp();
  const matches = catalogApps(apps, props.tab).filter((app) =>
    [app.name, app.web?.category ?? ""].some((value) => value.toLowerCase().includes(props.query)),
  );

  if (props.tab === "mods") return <ModGallery searchField={props.children} query={props.query} />;

  if (loadFailed)
    return (
      <View className="gap-4">
        <View className="items-center gap-2 py-4">
          <Text className="text-sm text-foreground-muted">{gt`Something went wrong.`}</Text>
          <View>
            <Button tone="secondary" label={gt`Try again`} onPress={reload} />
          </View>
        </View>
        {props.tab === "library" ? (
          <View className="-mx-1.5 flex-row flex-wrap">{props.children}</View>
        ) : (
          <StoreRows rows={props.workspaceRows} />
        )}
      </View>
    );

  if (props.tab === "library")
    return (
      <View className="-mx-1.5 flex-row flex-wrap">
        {matches.map((app) => (
          <View key={app.id} style={{ width: props.tileWidth }} className="items-center py-2.5">
            <AppTile
              macId={app.source.kind === "mac" ? app.source.environmentId : undefined}
              app={{
                app: app.id,
                name: app.name,
                baseUrl: app.web?.url ?? "",
                icon: app.icon,
                ready: true,
              }}
              onOpen={() => open(app)}
              onRemove={() => void remove(app.id)}
              deleting={deleting === app.id}
              onDeleteData={deleteAction(app)}
            />
          </View>
        ))}
        {props.children}
      </View>
    );

  const detail = (app: LibraryApp) => {
    if (app.source.kind === "mac") return gt`Yours, on ${{ mac: app.source.macName }}`;
    if (app.source.kind === "choose") return gt`Yours, on ${{ count: app.copies.length }} Macs`;
    if (app.customizable) return gt`On ${{ mac: app.customizable.macName }}, not customized`;
    if (app.source.kind === "needs-mac") return gt`Needs your Mac`;
    return app.web?.tagline ?? (app.web ? new URL(app.web.url).host : "");
  };
  const rows: ReadonlyArray<StoreRow> = [
    ...matches.map((app) => ({
      key: app.id,
      name: app.name,
      detail: detail(app),
      icon: <AppArtwork id={app.id} icon={app.icon} size={46} />,
      owned: app.onHome,
      deleting: deleting === app.id,
      details: (
        <AppDetails app={app} deleting={deleting === app.id} onDeleteData={deleteAction(app)} />
      ),
      onPress: () => {
        // Without its Mac there is nothing to add yet; opening it says what to do.
        if (!app.onHome && app.source.kind !== "needs-mac") void add(app.id);
        open(app);
      },
    })),
    ...props.workspaceRows,
  ];
  return rows.length ? (
    <StoreRows rows={rows} />
  ) : (
    <Text className="py-8 text-center text-sm text-foreground-muted">{gt`No matching apps`}</Text>
  );
}
