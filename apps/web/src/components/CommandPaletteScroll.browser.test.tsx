import { useState } from "react";
import { describe, expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../test/render";
import { CommandPaletteContent } from "./CommandPaletteContent";
import { CommandDialog, CommandDialogPopup, CommandItem, CommandList } from "./ui/command";

// No stylesheet here, so geometry would be fiction: this guards the structure that makes the palette scroll instead of
// painting rows below its capped box (0.2.331: popup bottom y=510, last row bottom y=671) — a panel that can shrink
// (flex-1, min-h-0) around a scrollable viewport. Pixel proof is the installed-build probe.
const MANY = Array.from({ length: 30 }, (_, index) => `Item ${index + 1}`);

function LongPalette() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open
      </button>
      <CommandDialog open={open} onOpenChange={setOpen}>
        <CommandDialogPopup aria-label="Command palette">
          <CommandPaletteContent items={MANY} inputProps={{ placeholder: "Search" }}>
            <CommandList>
              {(item: string) => (
                <CommandItem value={item} key={item}>
                  {item}
                </CommandItem>
              )}
            </CommandList>
          </CommandPaletteContent>
        </CommandDialogPopup>
      </CommandDialog>
    </>
  );
}

describe("command palette with more rows than fit", () => {
  it("keeps a shrinkable panel around a scrollable viewport, so long lists scroll instead of overflowing", async () => {
    await using _screen = await render(<LongPalette />);
    await userEvent.click(page.getByRole("button", { name: "Open" }));

    const popup = document.querySelector(
      '[data-slot="command-dialog-popup"]',
    ) as HTMLElement | null;
    expect(popup).not.toBeNull();
    const list = popup!.querySelector('[data-slot="command-list"]') as HTMLElement | null;
    expect(list).not.toBeNull();

    const viewport = list!.closest('[data-slot="scroll-area-viewport"]') as HTMLElement | null;
    expect(viewport).not.toBeNull();
    // base-ui's scroll area declares overflow: scroll on its viewport
    expect(["auto", "scroll"]).toContain(getComputedStyle(viewport!).overflowY);

    // the panel that wraps the viewport is the element that has to shrink inside the capped popup
    const panel = viewport!.parentElement?.parentElement as HTMLElement;
    expect(panel).not.toBeNull();
    expect(panel!.className).toContain("flex-1");
    expect(panel!.className).toContain("min-h-0");

    expect(popup!.querySelectorAll('[role="option"]').length).toBeGreaterThan(10);
  });
});
