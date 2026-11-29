import { History, PanelTop, Star } from "lucide-react";
import { type ReactNode, type RefObject } from "react";
import { useGT } from "gt-react";

import { Popover, PopoverPopup } from "~/components/ui/popover";
import { cn } from "~/lib/utils";

import { displayHost, type OmniboxSuggestion } from "../../browser/library/browserLibraryLogic";

const kindIcon = {
  tab: PanelTop,
  bookmark: Star,
  history: History,
} as const;

/** Address bar suggestions. The list never takes focus, so typing and Enter keep working in the input. */
export function PreviewOmniboxSuggestions({
  anchorRef,
  suggestions,
  activeIndex,
  onPick,
  renderIcon,
}: {
  anchorRef: RefObject<HTMLElement | null>;
  suggestions: ReadonlyArray<OmniboxSuggestion>;
  activeIndex: number;
  onPick: (suggestion: OmniboxSuggestion) => void;
  renderIcon: (url: string) => ReactNode;
}) {
  const gt = useGT();
  const kindLabel = {
    tab: gt("Switch to tab"),
    bookmark: gt("Bookmark"),
    history: gt("History"),
  } as const;
  return (
    <Popover open={suggestions.length > 0}>
      <PopoverPopup
        anchor={anchorRef}
        align="start"
        padding="none"
        initialFocus={false}
        finalFocus={false}
        className="w-(--anchor-width) min-w-72"
      >
        <ul role="listbox" aria-label={gt("Suggestions")} className="flex w-full flex-col p-1">
          {suggestions.map((suggestion, index) => {
            const Icon = kindIcon[suggestion.kind];
            return (
              <li
                key={`${suggestion.kind}:${suggestion.url}`}
                role="option"
                aria-selected={index === activeIndex}
              >
                <button
                  type="button"
                  tabIndex={-1}
                  // The input keeps focus; a blur here would close the list before the click lands.
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => onPick(suggestion)}
                  className={cn(
                    "flex h-8 w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 text-left text-sm hover:bg-accent/60",
                    index === activeIndex && "bg-accent",
                  )}
                >
                  <span className="flex size-4 shrink-0 items-center justify-center">
                    {renderIcon(suggestion.url)}
                  </span>
                  <span className="min-w-0 truncate font-medium">
                    {suggestion.title || displayHost(suggestion.url)}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                    {displayHost(suggestion.url)}
                  </span>
                  <Icon
                    aria-label={kindLabel[suggestion.kind]}
                    className="size-3.5 shrink-0 text-muted-foreground"
                  />
                </button>
              </li>
            );
          })}
        </ul>
      </PopoverPopup>
    </Popover>
  );
}
