import "~/index.css";
import { cancelGuestFrameFocus } from "@agent-native/shell";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { commands, page, userEvent } from "vite-plus/test/browser";
import { isConfirmDialogActive } from "~/confirmDialog";
import { render } from "../../../test/render";
import { ConfirmDialogHost } from "../ConfirmDialogHost";
import { TooltipProvider } from "../ui/tooltip";
import { EditorFrame } from "./FigcraftTabs";
import { LauncherTabs } from "./LauncherTabs";
import { acquire, activeEditor, closeEditor, editors, setEditor, useLibrary } from "./library";

vi.hoisted(() => {
  vi.stubGlobal("launcherPackages", {
    ensure: async (id: string) => ({
      url: `${window.location.protocol}//${id}.artcraft.invalid/`,
      version: "0.20.0",
      checkedAt: 1,
    }),
  });
});

const figcraftApp = editors.find((app) => app.id === "figcraft")!;
const gridcraftApp = editors.find((app) => app.id === "gridcraft")!;
const figcraftUrl = `${window.location.protocol}//figcraft.artcraft.invalid/`;
const gridcraftUrl = `${window.location.protocol}//gridcraft.artcraft.invalid/`;

type GuestMessage = {
  channel: "test:guest";
  tag: string;
  type: "ready" | "focus" | "keydown";
  key?: string;
  meta?: boolean;
  active?: boolean;
};

function figcraftGuestHtml() {
  return `<!doctype html><body><canvas id="figcraft_canvas" tabindex="0"></canvas><script>
    let docs = [{ id: 1, name: "Drawing", dirty: false, active: true }];
    let focusCanvasOnWindowFocus = false;
    function focusCanvasIfIdle() {
      const active = document.activeElement;
      if (!active || active === document.body || active === document.documentElement) {
        document.getElementById("figcraft_canvas")?.focus();
      }
    }
    window.addEventListener("focus", () => {
      if (focusCanvasOnWindowFocus && document.hasFocus()) {
        focusCanvasOnWindowFocus = false;
        focusCanvasIfIdle();
      }
      parent.postMessage({ channel: "test:guest", tag: "figcraft", type: "focus" }, "*");
    });
    window.addEventListener("keydown", (event) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "o") event.preventDefault();
      parent.postMessage(
        {
          channel: "test:guest",
          tag: "figcraft",
          type: "keydown",
          key: event.key,
          meta: event.metaKey,
          active: navigator.userActivation?.isActive === true,
        },
        "*",
      );
    });
    window.addEventListener("message", (event) => {
      const data = event.data;
      if (data?.channel !== "figcraft:tabs") return;
      if (data.action === "sync") {
        parent.postMessage({ channel: "figcraft:tabs", documents: docs, syncId: data.syncId }, "*");
      } else if (data.action === "switch") {
        if (document.hasFocus()) focusCanvasIfIdle();
        else focusCanvasOnWindowFocus = true;
        parent.postMessage({ channel: "figcraft:tabs", documents: docs }, "*");
      } else if (data.action === "close") {
        docs = docs.filter((doc) => doc.id !== data.id);
        if (docs.length === 0) {
          parent.postMessage({ channel: "figcraft:tabs", closedLastDocument: true }, "*");
        } else {
          docs[0].active = true;
          if (document.hasFocus()) focusCanvasIfIdle();
          else focusCanvasOnWindowFocus = true;
          parent.postMessage({ channel: "figcraft:tabs", documents: docs }, "*");
        }
      }
    });
    window.addEventListener("load", () => {
      parent.postMessage({ channel: "test:guest", tag: "figcraft", type: "ready" }, "*");
    });
  </script></body>`;
}

function gridcraftGuestHtml() {
  return `<!doctype html><body><canvas id="gridcraft_canvas" tabindex="0"></canvas><script>
    const focus = HTMLElement.prototype.focus;
    HTMLElement.prototype.focus = function (options) {
      if (document.hasFocus()) focus.call(this, options);
    };
    window.focus = () => {};
    window.addEventListener("focus", () => {
      if (document.activeElement === document.body) document.querySelector("canvas")?.focus();
      parent.postMessage({ channel: "test:guest", tag: "gridcraft", type: "focus" }, "*");
    });
    window.addEventListener("keydown", (event) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "o") event.preventDefault();
      parent.postMessage(
        {
          channel: "test:guest",
          tag: "gridcraft",
          type: "keydown",
          key: event.key,
          meta: event.metaKey,
          active: navigator.userActivation?.isActive === true,
        },
        "*",
      );
    });
    window.addEventListener("load", () => {
      parent.postMessage({ channel: "test:guest", tag: "gridcraft", type: "ready" }, "*");
    });
  </script></body>`;
}

function Harness() {
  const { active, tabs } = useLibrary();
  return (
    <GTProvider translations={{ en: {} }} locale="en">
      <TooltipProvider>
        <div className="flex h-screen flex-col bg-background text-foreground">
          <LauncherTabs />
          <ConfirmDialogHost />
          <div className="relative flex-1">
            {tabs.map((tab) => (
              <div
                key={tab.app.id}
                className={active === tab.app.id ? "absolute inset-0" : "hidden"}
              >
                <EditorFrame
                  editorId={tab.app.id}
                  name={tab.app.name}
                  url={tab.url}
                  unified={tab.app.id === "figcraft"}
                  appearance={undefined}
                  visible={active === tab.app.id}
                />
              </div>
            ))}
          </div>
        </div>
      </TooltipProvider>
    </GTProvider>
  );
}

it("delivers Cmd+O to FigCraft after Close others closes another tab while FigCraft stays in front", async () => {
  const messages: GuestMessage[] = [];
  const onMessage = (event: MessageEvent) => {
    if (event.data?.channel === "test:guest") messages.push(event.data as GuestMessage);
  };
  await commands.routeCrossSiteHtml(`${figcraftUrl}?control`, figcraftGuestHtml());
  await commands.routeCrossSiteHtml(gridcraftUrl, gridcraftGuestHtml());
  window.addEventListener("message", onMessage);
  window.focus();
  try {
    await acquire(figcraftApp, "open");
    await acquire(gridcraftApp, "open");
    setEditor("figcraft");

    await using screen = await render(<Harness />, { router: "/" });
    await vi.waitFor(() => {
      expect(messages.some((m) => m.tag === "figcraft" && m.type === "ready")).toBe(true);
      expect(messages.some((m) => m.tag === "gridcraft" && m.type === "ready")).toBe(true);
    });
    const figTab = await vi.waitFor(() => {
      const target = screen.container.querySelector<HTMLButtonElement>(
        '[data-launcher-tab-target][aria-description="Drawing"]',
      );
      expect(target).not.toBeNull();
      return target!;
    });

    // Open the real context menu on the already-visible FigCraft tab and choose Close others.
    figTab.focus();
    figTab.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: 20 }),
    );
    const closeOthers = page.getByRole("menuitem", { name: "Close others" });
    await expect.element(closeOthers).toBeVisible();
    await userEvent.click(closeOthers);
    const confirm = page.getByRole("button", { name: "Confirm" });
    await expect.element(confirm).toBeVisible();
    await userEvent.click(confirm);

    await vi.waitFor(() =>
      expect(screen.container.querySelector('iframe[data-editor-id="gridcraft"]')).toBeNull(),
    );
    const figcraftFrame = screen.container.querySelector('iframe[data-editor-id="figcraft"]');
    await vi.waitFor(() => expect(document.activeElement).toBe(figcraftFrame));
    // Wait until the confirm dialog's closing animation finishes and unmounts from the DOM
    // so Base UI's finalFocus has already run before pressing Cmd+O.
    await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();
    await vi.waitFor(() => {
      expect(document.querySelector("[data-confirm-dialog-popup]")).toBeNull();
      expect(isConfirmDialogActive()).toBe(false);
    });
    expect(document.activeElement).toBe(figcraftFrame);
    await userEvent.keyboard("{Meta>}o{/Meta}");
    await vi.waitFor(() =>
      expect(
        messages.filter((m) => m.tag === "figcraft" && m.type === "keydown" && m.key === "o"),
      ).toEqual([
        {
          channel: "test:guest",
          tag: "figcraft",
          type: "keydown",
          key: "o",
          meta: true,
          active: true,
        },
      ]),
    );
  } finally {
    cancelGuestFrameFocus();
    closeEditor("figcraft");
    closeEditor("gridcraft");
    window.removeEventListener("message", onMessage);
    await commands.unrouteCrossSiteHtml(`${figcraftUrl}?control`);
    await commands.unrouteCrossSiteHtml(gridcraftUrl);
  }
});

it("keeps GridCraft's wish intact and delivers Cmd+O when Close others closes FigCraft documents", async () => {
  const messages: GuestMessage[] = [];
  const onMessage = (event: MessageEvent) => {
    if (event.data?.channel === "test:guest") messages.push(event.data as GuestMessage);
  };
  await commands.routeCrossSiteHtml(`${figcraftUrl}?control`, figcraftGuestHtml());
  await commands.routeCrossSiteHtml(gridcraftUrl, gridcraftGuestHtml());
  window.addEventListener("message", onMessage);
  window.focus();
  try {
    await acquire(figcraftApp, "open");
    await acquire(gridcraftApp, "open");
    setEditor("figcraft");

    await using screen = await render(<Harness />, { router: "/" });
    await vi.waitFor(() => {
      expect(messages.some((m) => m.tag === "figcraft" && m.type === "ready")).toBe(true);
      expect(messages.some((m) => m.tag === "gridcraft" && m.type === "ready")).toBe(true);
    });
    await vi.waitFor(() =>
      expect(
        screen.container.querySelector('[data-launcher-tab-target][aria-description="Drawing"]'),
      ).not.toBeNull(),
    );
    const gridTab = await vi.waitFor(() => {
      const target = Array.from(
        screen.container.querySelectorAll<HTMLButtonElement>("[data-launcher-tab-target]"),
      ).find((el) => el.textContent?.includes("GridCraft"));
      expect(target).toBeDefined();
      return target!;
    });

    // Right-click the loaded GridCraft tab while FigCraft is in front and choose Close others.
    gridTab.focus();
    gridTab.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 120, clientY: 20 }),
    );
    const closeOthers = page.getByRole("menuitem", { name: "Close others" });
    await expect.element(closeOthers).toBeVisible();
    await userEvent.click(closeOthers);

    await vi.waitFor(() => expect(activeEditor()).toBe("gridcraft"));
    await vi.waitFor(() =>
      expect(document.activeElement).toBe(
        screen.container.querySelector('iframe[data-editor-id="gridcraft"]'),
      ),
    );
    await userEvent.keyboard("{Meta>}o{/Meta}");
    await vi.waitFor(() =>
      expect(
        messages.filter((m) => m.tag === "gridcraft" && m.type === "keydown" && m.key === "o"),
      ).toEqual([
        {
          channel: "test:guest",
          tag: "gridcraft",
          type: "keydown",
          key: "o",
          meta: true,
          active: true,
        },
      ]),
    );
  } finally {
    cancelGuestFrameFocus();
    closeEditor("figcraft");
    closeEditor("gridcraft");
    window.removeEventListener("message", onMessage);
    await commands.unrouteCrossSiteHtml(`${figcraftUrl}?control`);
    await commands.unrouteCrossSiteHtml(gridcraftUrl);
  }
});
