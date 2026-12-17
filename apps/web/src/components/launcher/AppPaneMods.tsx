import { workspaceAppName } from "@agent-native/shell/appNames";
import type { ShellAppEntry } from "@agent-native/shell";
import type { ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import { isSourceEditableEditor } from "@agent-native/shell/editorSources";
import { useGT, useMessages } from "gt-react";
import { useState, useLayoutEffect, type ReactNode } from "react";
import { WorkspaceModAction } from "./StoreMods";
import { ModInformation } from "../mods/ModsPage";
import { discoverMods, modStatus } from "../mods/modState";
import { useStarterModInstaller } from "../mods/useStarterModInstaller";
import { ModCard, ModCollection } from "./ModCard";
import { StoreModArt } from "./StoreModArt";
import { canLaunch, isLocalApp, t3App } from "./library";
import { ReviewedCard } from "./AppDetailMods";
import { hasSource } from "./sourceClient";
import { tabKey, useLauncherTabOrder } from "./useLauncherTabOrder";
import { useReviewedMods } from "./useReviewedMods";
import { isWorkspaceApp } from "./WorkspaceAppDetail";

export function AppPaneMods() {
  const { ordered } = useLauncherTabOrder();
  const app = ordered.at(-1)?.app;
  if (!app) return null;
  if ("appId" in app) {
    if (
      app.appId === "browser" ||
      !isWorkspaceApp(app) ||
      !app.catalogId ||
      app.catalogId === "all" ||
      !discoverMods(app.catalogId).length
    )
      return null;
    return <WorkspaceMods key={tabKey(app)} app={app} catalogId={app.catalogId} />;
  }
  if (
    !hasSource ||
    isLocalApp(app) ||
    !canLaunch(app) ||
    (app.id !== t3App.id && !isSourceEditableEditor(app.id))
  )
    return null;
  return <EditorMods key={tabKey(app)} app={app} />;
}

function EditorMods({ app }: { app: ArtcraftApp }) {
  const mods = useReviewedMods(true, app.id);
  const items = mods.items.filter(
    (item) => item.appId === app.id && (!item.disabledReason || item.canAdapt),
  );
  return (
    <ModChoices
      name={app.name}
      choices={items.map((item) => ({
        id: item.id,
        available: !item.installed && !mods.error,
        render: (onDetailChange) => (
          <ReviewedCard
            item={item}
            mods={mods}
            onboarding
            singleUndo={false}
            onDetailChange={onDetailChange}
          />
        ),
      }))}
    />
  );
}

function WorkspaceMods({ app, catalogId }: { app: ShellAppEntry; catalogId: string }) {
  const m = useMessages();
  const mods = useStarterModInstaller({ observe: true });
  // Unresolved settings cannot distinguish an available mod from an installed one.
  const ready = mods.ready && mods.resolved && !mods.error;
  const available = discoverMods(catalogId).filter(
    (mod) => !mod.requiresCatalog || (mods.resolved && mods.available?.some((id) => id === mod.id)),
  );
  return (
    <ModChoices
      name={workspaceAppName(app)}
      choices={available.map((mod) => {
        const status = modStatus(mods.state, mod.id);
        return {
          id: mod.id,
          available: ready && status === "available",
          render: (onDetailChange) => (
            <ModCard
              name={m(mod.title)}
              summary={m(mod.tagline)}
              promoId={mod.id}
              onDetailChange={onDetailChange}
              action={<WorkspaceModAction mod={mod} mods={mods} />}
              fallbackGallery={<StoreModArt modId={mod.id} name={m(mod.title)} detail />}
            >
              <ModInformation mod={mod} />
            </ModCard>
          ),
        };
      })}
    />
  );
}

interface ModChoice {
  id: string;
  available: boolean;
  render: (onDetailChange: (showing: boolean) => void) => ReactNode;
}

function focusFirstApp(section: HTMLElement) {
  section
    .closest("[aria-keyshortcuts]")
    ?.querySelector<HTMLButtonElement>("[data-app-id], [data-tool-id]")
    ?.focus({ preventScroll: true });
}

function ModChoices({ name, choices }: { name: string; choices: readonly ModChoice[] }) {
  const gt = useGT();
  const [selected, setSelected] = useState<string | null>(null);
  const [section, setSection] = useState<HTMLElement | null>(null);
  const detail = choices.find((choice) => choice.id === selected);
  // Let the detail show the outcome of Get until the user dismisses it.
  const shown = choices.filter((choice) => choice.available || choice === detail);
  // Replacing Get with progress removes the focused button. Keep Escape inside the detail.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Restore keyboard focus after a live action changes.
  useLayoutEffect(() => {
    if (section && detail && document.activeElement === document.body)
      section.querySelector<HTMLButtonElement>("article button")?.focus({ preventScroll: true });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A tab reorder can unmount the whole section while its detail is focused.
  useLayoutEffect(() => {
    if (!section) return;
    return () => {
      if (section.contains(document.activeElement)) focusFirstApp(section);
    };
  }, [section]);
  if (!shown.length) return null;
  const title = gt("Mods for {name}", { name });
  return (
    <section ref={setSection} aria-label={title} className="min-w-0 space-y-2">
      <h3 className="text-sm font-semibold">{title}</h3>
      <ModCollection>
        {shown.map((choice) => (
          <div key={choice.id}>
            {choice.render((showing) => {
              if (!showing && !choice.available && section) focusFirstApp(section);
              setSelected(showing ? choice.id : null);
            })}
          </div>
        ))}
      </ModCollection>
    </section>
  );
}
