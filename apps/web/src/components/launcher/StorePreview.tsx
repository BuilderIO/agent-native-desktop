import { useGT, useMessages } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import type { ReactNode } from "react";
import type { ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import { useNavigateToLauncher } from "~/hooks/useNavigateToLauncher";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import type { ShellAppEntry } from "@agent-native/shell";
import { StoreTitle } from "./StoreTitle";
import { GitHubStars, starCount } from "./ProjectLinks";
import { splitHighlights } from "./storeMix";
import styles from "./launcher-art.module.css";
import { requestStoreDetail, editors, canGet, canImportEditor, canLaunch } from "./library";
import { AppTile, featureImage } from "./StoreArt";
import { featuredPitch, emptyDiscoverIds, editorTagline } from "./storeFeatured";
import { HighlightGrid, PromoCard } from "./FeaturedRail";
import { storePalettes, type StorePalette } from "./storePalette";

export function StoreAppPromo({
  app,
  palette,
  onSelect,
  action,
}: {
  readonly app: ArtcraftApp;
  readonly palette: StorePalette | undefined;
  readonly onSelect: (trigger: HTMLElement) => void;
  readonly action?: ReactNode;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const pitch = featuredPitch(app.id);
  return (
    <PromoCard
      id={app.id}
      name={app.name}
      palette={palette}
      image={featureImage(app.id)}
      pitch={pitch ? resolve(pitch) : editorTagline(app, resolve)}
      cta={gt("View app")}
      ctaVisible={!action}
      onSelect={onSelect}
      action={action}
    />
  );
}

const promoted = new Map<string, number>(emptyDiscoverIds.map((id, i) => [id, i]));

export function recommendedApps(available: readonly ArtcraftApp[]) {
  return available
    .toSorted(
      (a, b) =>
        (promoted.get(a.id) ?? promoted.size) - (promoted.get(b.id) ?? promoted.size) ||
        (starCount(b) ?? -1) - (starCount(a) ?? -1),
    )
    .slice(0, 8);
}

export function StoreAppRow({
  app,
  name,
  badge,
  summary,
  onSelect,
  children,
}: {
  readonly app: ArtcraftApp | ShellAppEntry;
  readonly name: string;
  readonly badge: ReactNode;
  readonly summary: ReactNode;
  readonly onSelect: (trigger: HTMLElement) => void;
  readonly children?: ReactNode;
}) {
  return (
    <div
      className={cn(
        styles.appRow,
        "relative flex min-w-0 items-center gap-2 border-b border-border/65 py-3",
      )}
    >
      <button
        type="button"
        onClick={(event) => onSelect(event.currentTarget)}
        className="group flex min-w-0 flex-1 items-center gap-3 text-left"
      >
        <AppTile app={app} />
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-x-2">
            <StoreTitle className="max-w-full text-balance font-semibold tracking-tight">
              {name}
            </StoreTitle>
            {badge}
          </span>
          <span data-app-summary="" className="block truncate text-xs text-muted-foreground">
            {summary}
          </span>
        </span>
      </button>
      {children}
    </div>
  );
}

export function AppShowcase({
  title,
  apps,
  renderPromo,
  renderRow,
  onSeeAll,
  className,
}: {
  readonly title: string;
  readonly apps: readonly ArtcraftApp[];
  readonly renderPromo: (app: ArtcraftApp, palette: StorePalette | undefined) => ReactNode;
  readonly renderRow: (app: ArtcraftApp) => ReactNode;
  readonly onSeeAll: () => void;
  readonly className?: string | undefined;
}) {
  const gt = useGT();
  const { highlights, rows } = splitHighlights(
    apps,
    (app) => app.id,
    (app) => !!featureImage(app.id),
  );
  const colors = storePalettes(highlights.map((app) => app.id));
  return (
    <section className={cn("@container min-w-0 w-full", className)} aria-label={title}>
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
        <Button size="sm" variant="ghost-muted" onClick={onSeeAll}>
          {gt("See all")} <ChevronRightIcon />
        </Button>
      </div>
      <HighlightGrid>{highlights.map((app, i) => renderPromo(app, colors[i]))}</HighlightGrid>
      <div className="mt-1 grid min-w-0 gap-x-7 @2xl:grid-cols-2 @5xl:grid-cols-3">
        {rows.map(renderRow)}
      </div>
    </section>
  );
}

export default function StorePreview({ className }: { readonly className?: string }) {
  const gt = useGT();
  const resolve = useMessages();
  const store = useNavigateToLauncher();
  const apps = recommendedApps(
    editors.filter((app) => (canGet(app) || canImportEditor(app)) && canLaunch(app)),
  );
  if (!apps.length) return null;
  function open(id: string | null) {
    requestStoreDetail(id);
    void store();
  }
  return (
    <AppShowcase
      className={className}
      title={gt("Featured apps")}
      apps={apps}
      onSeeAll={() => open(null)}
      renderPromo={(app, palette) => (
        <StoreAppPromo key={app.id} app={app} palette={palette} onSelect={() => open(app.id)} />
      )}
      renderRow={(app) => (
        <StoreAppRow
          key={app.id}
          app={app}
          name={app.name}
          badge={<GitHubStars app={app} />}
          summary={editorTagline(app, resolve)}
          onSelect={() => open(app.id)}
        />
      )}
    />
  );
}
