import { T, useGT, useMessages } from "gt-react";
import { ArrowLeftIcon, CheckIcon } from "lucide-react";

import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { ModPreviewArt } from "./ModPreviewArt";
import { filterStarterModsForApps } from "./starterCatalog";

export function OnboardingModsStep({
  selectedAppIds,
  selectedModIds,
  busy,
  onToggleMod,
  onBack,
  onFinish,
  onSkip,
}: {
  readonly selectedAppIds: ReadonlySet<string>;
  readonly selectedModIds: ReadonlySet<string>;
  readonly busy: boolean;
  readonly onToggleMod: (modId: string) => void;
  readonly onBack: () => void;
  readonly onFinish: () => void;
  readonly onSkip: () => void;
}) {
  const gt = useGT();
  const m = useMessages();

  const availableMods = filterStarterModsForApps(selectedAppIds);
  const selectedVisibleCount = availableMods.filter((mod) => selectedModIds.has(mod.id)).length;

  return (
    <div className="mt-7 flex flex-col gap-5">
      <div
        className={cn(
          "grid grid-cols-1 gap-3",
          availableMods.length >= 3 ? "sm:grid-cols-3" : "sm:grid-cols-2",
        )}
      >
        {availableMods.map((mod) => {
          const selected = selectedModIds.has(mod.id);
          const appName = m(mod.appName);
          return (
            <button
              key={mod.id}
              type="button"
              disabled={busy}
              aria-pressed={selected}
              data-onboarding-mod={mod.id}
              onClick={() => onToggleMod(mod.id)}
              className={cn(
                "group relative flex w-full cursor-pointer flex-col overflow-hidden rounded-2xl border bg-card text-left shadow-xs transition-all",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                "disabled:pointer-events-none disabled:opacity-60",
                selected
                  ? "border-foreground/45 ring-1 ring-foreground/15"
                  : "border-border/80 hover:border-foreground/25",
              )}
            >
              <ModPreviewArt
                appCatalogId={mod.appCatalogId}
                appIcon={mod.appIcon}
                appName={appName}
              />

              <div className="flex flex-1 flex-col gap-1 px-4 py-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate text-sm font-medium text-foreground">
                      {m(mod.title)}
                    </span>
                    <span className="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-4xs font-medium uppercase text-muted-foreground">
                      {mod.kind === "ai" ? <T>AI</T> : <T>UI</T>}
                    </span>
                  </div>
                  <span
                    className={cn(
                      "flex size-5 shrink-0 items-center justify-center rounded-full border transition-colors",
                      selected
                        ? "border-foreground bg-foreground text-background"
                        : "border-border bg-transparent text-transparent group-hover:border-foreground/30",
                    )}
                  >
                    <CheckIcon className="size-3" strokeWidth={2.5} />
                  </span>
                </div>
                <span className="text-xs leading-relaxed text-muted-foreground">
                  {m(mod.tagline)}
                </span>
              </div>
            </button>
          );
        })}
      </div>

      <div className="mt-1 flex items-center justify-between gap-3 pt-1">
        <Button
          size="sm"
          variant="ghost-muted"
          className="-ml-2.5"
          disabled={busy}
          onClick={onBack}
        >
          <ArrowLeftIcon className="size-3.5" />
          <T>Back</T>
        </Button>
        <div className="flex items-center gap-3">
          <Button size="xs" variant="ghost-subtle" disabled={busy} onClick={onSkip}>
            <T>Skip for now</T>
          </Button>
          <Button size="lg" variant="contrast" disabled={busy} onClick={onFinish}>
            {selectedVisibleCount === 0
              ? gt("Start chatting")
              : selectedVisibleCount === 1
                ? gt("Start with 1 mod")
                : gt("Start with {count} mods", {
                    count: selectedVisibleCount,
                  })}
          </Button>
        </div>
      </div>
    </div>
  );
}
