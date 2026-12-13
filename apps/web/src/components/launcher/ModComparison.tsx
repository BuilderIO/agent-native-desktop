import { useGT } from "gt-react";
import { useState } from "react";
import { Toggle, ToggleGroup } from "../ui/toggle-group";

// Keep the same region and scale for both captures, even in the narrow Mods drawer.
export function ModComparison({
  name,
  before,
  after,
  viewBox,
}: {
  readonly name: string;
  readonly before: string;
  readonly after: string;
  readonly viewBox: string;
}) {
  const gt = useGT();
  const [selected, setSelected] = useState("after");
  const labels = { before: gt("Before"), after: gt("After") };
  return (
    <div className="@container">
      <div className="flex flex-col items-center justify-center gap-3 rounded-2xl border bg-linear-to-br from-muted via-accent/50 to-muted p-3 @lg:flex-row">
        <ToggleGroup
          className="@lg:hidden"
          aria-label={gt("Preview {name}", { name })}
          value={[selected]}
          onValueChange={([next]) => {
            if (next) setSelected(next);
          }}
        >
          <Toggle value="before">{labels.before}</Toggle>
          <Toggle value="after">{labels.after}</Toggle>
        </ToggleGroup>
        {(["before", "after"] as const).map((side) => (
          <figure
            key={side}
            className={`w-full min-w-0 max-w-64 space-y-2 @lg:block ${selected === side ? "" : "hidden"}`}
          >
            <figcaption className="hidden text-center text-xs font-medium text-muted-foreground @lg:block">
              {labels[side]}
            </figcaption>
            <svg
              role="img"
              aria-label={`${name} · ${labels[side]}`}
              viewBox={viewBox}
              className="block w-full overflow-hidden rounded-xl shadow-sm ring-1 ring-border"
            >
              <image href={side === "before" ? before : after} />
            </svg>
          </figure>
        ))}
      </div>
    </div>
  );
}
