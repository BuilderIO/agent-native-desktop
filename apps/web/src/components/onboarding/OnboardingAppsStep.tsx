import { AppIconBadge, type ShellAppEntry } from "@agent-native/shell";
import { ArrowLeftIcon, CheckIcon, ChevronDownIcon } from "lucide-react";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { ONBOARDING_APPS, type OnboardingAppOption } from "./starterCatalog";

function badgeEntryForApp(app: OnboardingAppOption, displayName: string): ShellAppEntry {
  return {
    workspaceId: "beta",
    workspaceName: "Labs",
    appId: app.appId,
    catalogId: app.catalogId,
    displayName,
    icon: app.icon,
    source: "workspace-app",
    capabilities: ["preview"],
    profileId: `onboarding-${app.catalogId}`,
    url: `https://labs.agent-native.com/${app.catalogId}`,
  };
}

export function OnboardingAppsStep({
  selectedAppIds,
  busy,
  onToggleApp,
  onBack,
  onContinue,
  onSkip,
}: {
  readonly selectedAppIds: ReadonlySet<string>;
  readonly busy: boolean;
  readonly onToggleApp: (catalogId: string) => void;
  readonly onBack: () => void;
  readonly onContinue: () => void;
  readonly onSkip: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [alphaOpen, setAlphaOpen] = useState(false);

  const betaApps = ONBOARDING_APPS.filter((app) => app.tier === "beta");
  const alphaApps = ONBOARDING_APPS.filter((app) => app.tier === "alpha");
  const selectedAlphaCount = alphaApps.filter((app) => selectedAppIds.has(app.catalogId)).length;

  return (
    <div className="mt-7 flex flex-col gap-5">
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        {betaApps.map((app) => (
          <AppChoiceCard
            key={app.catalogId}
            app={app}
            name={m(app.name)}
            subtitle={m(app.subtitle)}
            selected={selectedAppIds.has(app.catalogId)}
            disabled={busy}
            onClick={() => onToggleApp(app.catalogId)}
          />
        ))}
      </div>

      <div className="flex flex-col gap-2.5">
        <button
          type="button"
          onClick={() => setAlphaOpen((open) => !open)}
          aria-expanded={alphaOpen}
          className="group flex w-full cursor-pointer items-center justify-between rounded-xl px-1 py-1 text-left text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <span className="inline-flex items-center gap-2">
            <span>
              <T>Early previews</T>
            </span>
            <span className="rounded-full bg-muted px-2 py-0.5 text-2xs font-normal text-muted-foreground">
              {selectedAlphaCount > 0
                ? gt("{selected} of {total}", {
                    selected: selectedAlphaCount,
                    total: alphaApps.length,
                  })
                : gt("{count} alpha", { count: alphaApps.length })}
            </span>
          </span>
          <ChevronDownIcon
            className={cn(
              "size-3.5 text-muted-foreground transition-transform duration-150",
              alphaOpen && "rotate-180",
            )}
          />
        </button>

        {alphaOpen ? (
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            {alphaApps.map((app) => (
              <AppChoiceCard
                key={app.catalogId}
                app={app}
                name={m(app.name)}
                subtitle={m(app.subtitle)}
                selected={selectedAppIds.has(app.catalogId)}
                disabled={busy}
                mutedUnselected
                onClick={() => onToggleApp(app.catalogId)}
              />
            ))}
          </div>
        ) : null}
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
          <Button size="lg" variant="contrast" disabled={busy} onClick={onContinue}>
            {selectedAppIds.size > 0
              ? gt("Continue with {count} apps", { count: selectedAppIds.size })
              : gt("Continue")}
          </Button>
        </div>
      </div>
    </div>
  );
}

function AppChoiceCard({
  app,
  name,
  subtitle,
  selected,
  disabled,
  mutedUnselected = false,
  onClick,
}: {
  readonly app: OnboardingAppOption;
  readonly name: string;
  readonly subtitle: string;
  readonly selected: boolean;
  readonly disabled: boolean;
  readonly mutedUnselected?: boolean;
  readonly onClick: () => void;
}) {
  const entry = badgeEntryForApp(app, name);
  return (
    <button
      type="button"
      disabled={disabled}
      aria-pressed={selected}
      data-onboarding-app={app.catalogId}
      onClick={onClick}
      className={cn(
        "group flex w-full cursor-pointer items-center gap-3.5 rounded-2xl border bg-card px-4 py-3.5 text-left shadow-xs transition-colors",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        "disabled:pointer-events-none disabled:opacity-60",
        selected
          ? "border-foreground/35 bg-card hover:border-foreground/45"
          : cn(
              "border-border/80 hover:border-foreground/25 hover:bg-accent/35",
              mutedUnselected && "opacity-75 hover:opacity-100",
            ),
      )}
    >
      <AppIconBadge entry={entry} size="md" className="shrink-0 rounded-xl" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium text-foreground">{name}</span>
        <span className="mt-0.5 block truncate text-xs text-muted-foreground">{subtitle}</span>
      </span>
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
    </button>
  );
}
