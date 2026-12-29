import { useGT, useMessages } from "gt-react";
import type { ReactNode } from "react";
import type { ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import { useNavigateToLauncher } from "~/hooks/useNavigateToLauncher";
import { cn } from "~/lib/utils";
import type { ShellAppEntry } from "@agent-native/shell";
import { GitHubStars } from "./ProjectLinks";
import { requestStoreDetail, editors } from "./library";
import { appPromo } from "./storeAppPromos";
import { AppTile, featureImage } from "./StoreArt";
import { featuredCount, featuredPitch, featuredStoreApps, editorTagline } from "./storeFeatured";
import { FeaturedRail, PromoCard, StoreTile, usePromoShuffle } from "./FeaturedRail";

export function StoreAppPromo({
  app,
  onSelect,
  action,
  radio = false,
}: {
  readonly app: ArtcraftApp;
  readonly onSelect?: (trigger: HTMLElement) => void;
  readonly action?: ReactNode;
  /** One choice in the surrounding RadioGroup, instead of a link to the app's page. */
  readonly radio?: boolean;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const pitch = featuredPitch(app.id);
  return (
    <PromoCard
      id={app.id}
      name={app.name}
      icon={<AppTile app={app} />}
      titleBadge={!radio && <GitHubStars app={app} />}
      image={featureImage(app.id)}
      video={appPromo(app.id)}
      pitch={(pitch ? resolve(pitch) : editorTagline(app, resolve)) ?? ""}
      {...(radio ? { radio } : { cta: gt`View app`, ctaVisible: !action })}
      {...(onSelect && { onSelect })}
      action={action}
    />
  );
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
    <StoreTile
      name={name}
      icon={<AppTile app={app} />}
      titleBadge={badge}
      pitch={summary}
      onSelect={onSelect}
      action={children}
    />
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
  readonly renderPromo: (app: ArtcraftApp) => ReactNode;
  readonly renderRow: (app: ArtcraftApp) => ReactNode;
  readonly onSeeAll: () => void;
  readonly className?: string | undefined;
}) {
  const highlights = apps.filter((app) => featureImage(app.id)).slice(0, featuredCount);
  const rows = apps.filter((app) => !highlights.includes(app)).slice(0, 6);
  return (
    <div className={cn("@container min-w-0 w-full", className)}>
      <FeaturedRail
        title={title}
        onSeeAll={onSeeAll}
        rows={
          <div className="grid min-w-0 gap-x-6 @2xl:grid-cols-2 @5xl:grid-cols-3">
            {rows.map(renderRow)}
          </div>
        }
      >
        {highlights.map(renderPromo)}
      </FeaturedRail>
    </div>
  );
}

export default function StorePreview({ className }: { readonly className?: string }) {
  const gt = useGT();
  const resolve = useMessages();
  const store = useNavigateToLauncher();
  const { seed } = usePromoShuffle();
  const apps = featuredStoreApps(editors, seed).recommendations;
  if (!apps.length) return null;
  function open(id: string | null) {
    requestStoreDetail(id);
    void store();
  }
  return (
    <AppShowcase
      className={className}
      title={gt`Featured apps`}
      apps={apps}
      onSeeAll={() => open(null)}
      renderPromo={(app) => <StoreAppPromo key={app.id} app={app} onSelect={() => open(app.id)} />}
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
