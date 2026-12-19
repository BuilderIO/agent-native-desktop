import type { ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import { msg, useGT, useMessages } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import { StoreAppRow } from "./StorePreview";
import { StoreTitle } from "./StoreTitle";

const choices: readonly Readonly<Record<string, string>>[] = [
  {
    openpencil: msg("Edit .fig and .sketch files locally."),
    figcraft: msg("Link screens into a clickable prototype."),
    opendesign: msg("Build a prototype with a coding agent."),
  },
  {
    photocraft: msg("Retouch a layered PSD with masks."),
    compositor: msg("Arrange images on an infinite canvas."),
    lightcraft: msg("Sort a shoot and batch edit RAW photos."),
  },
  {
    vectorcraft: msg("Draw logos with precise curves and gradients."),
    svgedit: msg("Edit the paths in an existing SVG."),
  },
  {
    excalidraw: msg("Sketch a flowchart by hand."),
    mermaid: msg("Turn text into a flowchart."),
  },
];

export function RelatedApps({
  app,
  available,
  onSelect,
}: {
  app: ArtcraftApp;
  available: readonly ArtcraftApp[];
  onSelect: (app: ArtcraftApp) => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const group = choices.find((group) => Object.hasOwn(group, app.id));
  if (!group) return null;
  const items = Object.entries(group).flatMap(([id, summary]) => {
    const other = available.find((candidate) => candidate.id === id);
    return other && id !== app.id ? [{ other, summary }] : [];
  });
  if (!items.length) return null;
  const title = gt("Related apps");
  return (
    <section aria-label={title} className="space-y-1">
      <h2 className="text-lg font-semibold tracking-tight">
        <StoreTitle>{title}</StoreTitle>
      </h2>
      <div className="grid gap-x-6 @2xl:grid-cols-2 [&>div>div]:border-b-0">
        {items.map(({ other, summary }) => (
          <div key={other.id} data-related-app={other.id}>
            <StoreAppRow
              app={other}
              name={other.name}
              badge={<ChevronRightIcon className="size-4 text-muted-foreground" />}
              summary={<span className="whitespace-normal">{resolve(summary)}</span>}
              onSelect={() => onSelect(other)}
            />
          </div>
        ))}
      </div>
    </section>
  );
}
