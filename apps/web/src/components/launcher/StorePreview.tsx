import { useGT, useMessages } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import type { ReactNode } from "react";
import type { ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import { useNavigateToLauncher } from "~/hooks/useNavigateToLauncher";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { requestStoreDetail } from "./library";
import { featureImage } from "./StoreArt";
import { featuredPitch, featuredStoreApps } from "./storeFeatured";
import { FeaturedRail, PromoCard } from "./FeaturedRail";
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
      pitch={pitch ? resolve(pitch) : app.summary}
      cta={gt("View app")}
      ctaVisible={!action}
      onSelect={onSelect}
      action={action}
    />
  );
}

export default function StorePreview({ className }: { readonly className?: string }) {
  const gt = useGT();
  const store = useNavigateToLauncher();
  const apps = featuredStoreApps();
  if (!apps.length) return null;
  const colors = storePalettes(apps.map((app) => app.id));
  function open(id: string | null) {
    requestStoreDetail(id);
    void store();
  }
  return (
    <div data-slot="store-preview" className={cn("@container w-full min-w-0", className)}>
      <FeaturedRail
        title={gt("Featured apps")}
        action={
          <Button size="xs" variant="ghost-muted" onClick={() => open(null)}>
            {gt("Discover")} <ChevronRightIcon />
          </Button>
        }
      >
        {apps.map((app, i) => (
          <StoreAppPromo key={app.id} app={app} palette={colors[i]} onSelect={() => open(app.id)} />
        ))}
      </FeaturedRail>
    </div>
  );
}
