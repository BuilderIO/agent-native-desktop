import "~/index.css";
import { GTProvider } from "gt-react";
import { useState } from "react";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../test/render";
import { AppSidebarLayout } from "./AppSidebarLayout";
import { Button } from "./ui/button";
import { Sheet, SheetHeader, SheetPopup, SheetTitle } from "./ui/sheet";
import { TooltipProvider } from "./ui/tooltip";

let opened = 0;

function Harness({
  side,
  startOpen,
  retained = false,
}: {
  side: "right" | "bottom";
  startOpen: boolean;
  retained?: boolean;
}) {
  const [open, setOpen] = useState(startOpen);
  return (
    <GTProvider locale="en" translations={{ en: {} }}>
      <TooltipProvider>
        <AppSidebarLayout>
          <textarea aria-label="Draft" defaultValue="unsent reply" />
          <Button onClick={() => setOpen(true)}>Open sheet</Button>
          <Sheet open={open} onOpenChange={setOpen}>
            <SheetPopup
              side={side}
              className="w-full max-w-xl"
              showCloseButton={false}
              keepMounted={retained}
            >
              <SheetHeader>
                <SheetTitle>Want to install any extensions as well?</SheetTitle>
              </SheetHeader>
              <div className="p-6">
                <Button onClick={() => opened++}>Open PhotoCraft</Button>
              </div>
            </SheetPopup>
          </Sheet>
        </AppSidebarLayout>
      </TooltipProvider>
    </GTProvider>
  );
}

// An open modal sheet hides the rest of the page from the accessibility tree, so find it in the DOM.
const trigger = () =>
  document.querySelector<HTMLElement>("[data-sidebar-control] [data-sidebar=trigger]")!;
const center = (el: Element) => {
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
};
const covers = (el: Element | null, control: Element) => !!el && !control.contains(el);

it.each([
  { width: 390, scheme: "dark", side: "right" },
  { width: 1120, scheme: "light", side: "right" },
  { width: 390, scheme: "dark", side: "bottom" },
] as const)(
  "keeps the sidebar toggle behind a $side sheet at $width px ($scheme)",
  async ({ width, scheme, side }) => {
    document.documentElement.classList.toggle("dark", scheme === "dark");
    await page.viewport(width, 800);
    opened = 0;
    try {
      await using screen = await render(<Harness side={side} startOpen />);
      const control = trigger();
      const before = control.getAttribute("aria-pressed");
      const at = center(control);
      // The toggle's own spot belongs to the sheet, and so does the title.
      expect(covers(document.elementFromPoint(at.x, at.y), control)).toBe(true);
      const title = screen.getByText("Want to install any extensions as well?").element();
      const t = center(title);
      expect(covers(document.elementFromPoint(t.x, t.y), control)).toBe(true);
      (document.elementFromPoint(at.x, at.y) as HTMLElement).click();
      (document.elementFromPoint(t.x, t.y) as HTMLElement).click();
      expect(control.getAttribute("aria-pressed")).toBe(before);
      // The top edge of Open works, once.
      const open = screen.getByRole("button", { name: "Open PhotoCraft" }).element();
      const o = open.getBoundingClientRect();
      const hit = document.elementFromPoint(o.left + o.width / 2, o.top + 1) as HTMLElement;
      expect(open.contains(hit)).toBe(true);
      hit.click();
      expect(opened).toBe(1);
      // Dismissing restores the toggle and focus, and keeps the draft.
      await userEvent.keyboard("{Escape}");
      await expect
        .element(screen.getByText("Want to install any extensions as well?"))
        .not.toBeInTheDocument();
      expect(document.elementFromPoint(at.x, at.y)).toBe(control);
      expect(control.getAttribute("aria-pressed")).toBe(before);
      expect((screen.getByLabelText("Draft").element() as HTMLTextAreaElement).value).toBe(
        "unsent reply",
      );
      await screen.getByRole("button", { name: "Open sheet" }).click();
      await expect
        .element(screen.getByText("Want to install any extensions as well?"))
        .toBeVisible();
      await userEvent.keyboard("{Escape}");
      await expect.element(screen.getByRole("button", { name: "Open sheet" })).toHaveFocus();
    } finally {
      document.documentElement.classList.remove("dark");
    }
  },
);

it("leaves the toggle reachable while a closed sheet stays mounted", async () => {
  await page.viewport(1120, 800);
  await using _screen = await render(<Harness side="right" startOpen={false} retained />);
  const control = trigger();
  const at = center(control);
  const hit = document.elementFromPoint(at.x, at.y);
  expect(hit?.outerHTML.slice(0, 200)).toBe(control.outerHTML.slice(0, 200));
});
