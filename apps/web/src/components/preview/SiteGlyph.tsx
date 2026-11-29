import { Globe } from "lucide-react";

import { displayHost } from "~/browser/library/browserLibraryLogic";
import { cn } from "~/lib/utils";

const ADDRESS_ONLY_HOST = /^[\d.:[\]]+$/;

function glyphLetter(url: string): string | null {
  const host = displayHost(url);
  if (ADDRESS_ONLY_HOST.test(host)) return null;
  return host.match(/[\p{L}\p{N}]/u)?.[0]?.toUpperCase() ?? null;
}

/** Stands in for a site's icon until it loads, or when it has none. The letter scales with the box the caller sizes. */
export function SiteGlyph({ url, className }: { url: string; className?: string | undefined }) {
  const letter = glyphLetter(url);
  return (
    <span
      aria-hidden
      className={cn(
        "flex shrink-0 select-none items-center justify-center bg-muted font-semibold text-muted-foreground [container-type:size]",
        className,
      )}
      // Both scale with the box the caller sizes, which no theme token can.
      style={{ borderRadius: "22%" }}
    >
      {letter ? (
        <span className="leading-none" style={{ fontSize: "56cqmin" }}>
          {letter}
        </span>
      ) : (
        <Globe className="size-3/5" />
      )}
    </span>
  );
}
