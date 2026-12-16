import type { ShellAppEntry } from "@agent-native/shell";
import type { ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import { isSourceEditableEditor } from "@agent-native/shell/editorSources";
import { useGT, useMessages } from "gt-react";
import { ChevronRightIcon, PuzzleIcon } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { ModDetail, useModUninstall } from "../mods/ModsPage";
import { discoverMods, modStatus } from "../mods/modState";
import { useStarterModInstaller } from "../mods/useStarterModInstaller";
import { Sheet, SheetPopup, SheetTitle } from "../ui/sheet";
import { canLaunch, isLocalApp, t3App } from "./library";
import { SidebarModCard, sidebarListing } from "./SidebarModCard";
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
  const mods = useReviewedMods();
  const listings = mods.items
    .filter((item) => item.appId === app.id && !item.disabledReason)
    .map(sidebarListing);
  return (
    <ModChoices
      name={app.name}
      choices={listings.map((listing) => ({
        id: listing.item.id,
        title: listing.item.name,
        summary: listing.summary,
        available: !listing.item.installed && !mods.error,
        detail: (
          <>
            <SheetTitle className="sr-only">{listing.item.name}</SheetTitle>
            <div className="min-h-0 overflow-y-auto px-6 pt-12 pb-6">
              <SidebarModCard listing={listing} mods={mods} />
            </div>
          </>
        ),
      }))}
    />
  );
}

function WorkspaceMods({ app, catalogId }: { app: ShellAppEntry; catalogId: string }) {
  const m = useMessages();
  const mods = useStarterModInstaller({ observe: true });
  const uninstall = useModUninstall(mods.change);
  // Unresolved settings cannot distinguish an available mod from an installed one.
  const ready = mods.ready && mods.resolved && !mods.error;
  const available = discoverMods(catalogId).filter(
    (mod) => !mod.requiresCatalog || (mods.resolved && mods.available?.some((id) => id === mod.id)),
  );
  return (
    <ModChoices
      name={app.displayName}
      choices={available.map((mod) => {
        const status = modStatus(mods.state, mod.id);
        return {
          id: mod.id,
          title: m(mod.title),
          summary: m(mod.tagline),
          available: ready && status === "available",
          detail: (
            <ModDetail
              mod={mod}
              status={status}
              readOnly={!ready || mods.checking || mods.saving}
              change={(next) => void mods.change(mod.id, next)}
              uninstall={() => void uninstall(mod)}
            />
          ),
        };
      })}
    />
  );
}

interface ModChoice {
  id: string;
  title: string;
  summary: string;
  available: boolean;
  detail: ReactNode;
}

function ModChoices({ name, choices }: { name: string; choices: readonly ModChoice[] }) {
  const gt = useGT();
  const [selected, setSelected] = useState<string | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const returnFocus = useRef<HTMLButtonElement | null>(null);
  const detail = choices.find((choice) => choice.id === selected);
  // Let the detail show the outcome of Get until the user dismisses it.
  const shown = choices.filter((choice) => choice.available || choice === detail);
  if (!shown.length) return null;
  const title = gt("Mods for {name}", { name });
  return (
    <section aria-label={title} className="min-w-0 space-y-2">
      <h3 className="text-sm font-semibold">{title}</h3>
      <ul className="divide-y rounded-(--control-radius) border">
        {shown.map((choice) => (
          <li key={choice.id}>
            <button
              type="button"
              aria-label={choice.title}
              aria-haspopup="dialog"
              className="flex w-full cursor-pointer items-center gap-3 rounded-(--control-radius) px-3 py-2.5 text-start text-sm outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              onClick={(event) => {
                trigger.current = event.currentTarget;
                // Keep a stable target if installing or reordering removes this row.
                returnFocus.current =
                  event.currentTarget
                    .closest("[aria-keyshortcuts='Escape']")
                    ?.querySelector<HTMLButtonElement>("[data-app-id], [data-tool-id]") ?? null;
                setSelected(choice.id);
              }}
            >
              <PuzzleIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1">
                <span className="block font-medium wrap-anywhere">{choice.title}</span>
                <span className="line-clamp-2 text-xs text-muted-foreground">{choice.summary}</span>
              </span>
              <ChevronRightIcon
                aria-hidden="true"
                className="size-4 shrink-0 text-muted-foreground"
              />
            </button>
          </li>
        ))}
      </ul>
      <Sheet
        open={!!detail}
        onOpenChange={(open) => {
          if (open) return;
          // The sheet resolves focus before React detaches a disappearing trigger.
          if (detail?.available) returnFocus.current = trigger.current;
          setSelected(null);
        }}
      >
        <SheetPopup finalFocus={returnFocus}>{detail?.detail}</SheetPopup>
      </Sheet>
    </section>
  );
}
