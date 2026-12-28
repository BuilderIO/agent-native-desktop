import { useLayoutEffect, useRef } from "react";
import { observeResize } from "~/lib/observeResize";
import { useStableCallback } from "~/hooks/useStableCallback";
import { isAppRestarting, onAppRestarted } from "./appRestarts";
import { prefersSeparateWindow } from "./guestWindow";
import { source } from "./sourceClient";

const placements = new Map<string, Promise<boolean>>();

export function localTabPlaced(id: string) {
  return placements.get(id) ?? false;
}

export function useLocalTab(
  visible: boolean,
  onFailure: () => void,
  appearance: "light" | "dark" | null,
  id?: string,
) {
  const slot = useRef<HTMLDivElement>(null);
  const failed = useStableCallback(onFailure);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A native child view has to follow the renderer slot and yield to shell dialogs.
  useLayoutEffect(() => {
    const node = slot.current;
    if (!node || !visible) return;
    const target = id ? { id } : {};
    let previous = "";
    let shown = false;
    let turn = 0;
    const picture = (still: string) => {
      node.style.backgroundImage = still && `url("${still}")`;
      node.style.backgroundSize = still && "100% 100%";
    };
    const place = (rect: { x: number; y: number; width: number; height: number } | null) => {
      shown = rect !== null;
      const restarting = id !== undefined && isAppRestarting(id);
      const placed = source({
        action: "bounds",
        ...target,
        rect,
        theme: appearance,
        ...(rect && prefersSeparateWindow(id) ? { separate: true } : {}),
      }).then(
        (reply) => {
          if (!reply?.blocked) return true;
          picture("");
          window.dispatchEvent(new Event("launcher-mods-changed"));
          return false;
        },
        () => {
          // A restart answers "App is closed." Report only a real stop, and place the view again
          // once the restart ends.
          if (restarting || (id !== undefined && isAppRestarting(id))) {
            previous = "";
            return false;
          }
          failed();
          return false;
        },
      );
      if (rect) placements.set(id ?? "t3", placed);
      else placements.delete(id ?? "t3");
      return placed;
    };
    const layout = () => {
      const { x, y, width, height } = node.getBoundingClientRect();
      const blocked = Array.from(
        document.querySelectorAll(
          '[role="dialog"],[role="alertdialog"],[aria-modal="true"],[role="menu"],[data-quit-overlay]',
        ),
      ).some((item) => item.getClientRects().length > 0);
      const rect = blocked || !width || !height ? null : { x, y, width, height };
      const key = JSON.stringify(rect);
      if (key === previous) return;
      previous = key;
      turn = turn + 1;
      const current = turn;
      // The picture goes once the view is back over it.
      if (rect || !blocked || !shown) {
        void place(rect).then(() => {
          if (current === turn) picture("");
        });
        return;
      }
      // A menu or dialog cannot draw over the native view, so the view steps aside for it. A
      // picture of the app takes its place first, so the app stays in view behind the menu.
      void source({ action: "bounds", ...target, still: true })
        .then(
          ({ still }) => {
            if (current === turn && still) picture(still);
          },
          () => undefined,
        )
        .then(() => {
          if (current === turn) void place(null);
        });
    };
    const stopRestarts = onAppRestarted((restarted) => {
      if (restarted !== id) return;
      previous = "";
      layout();
    });

    const stopResize = observeResize(node, layout);
    const overlays = new MutationObserver(layout);
    overlays.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["hidden", "aria-modal", "role", "data-open", "data-closed"],
    });
    layout();
    return () => {
      turn = turn + 1;
      picture("");
      stopRestarts();
      stopResize();
      overlays.disconnect();
      placements.delete(id ?? "t3");
      void source({ action: "bounds", ...target, rect: null }).catch(() => {});
    };
  }, [visible, id, appearance, failed]);
  return slot;
}
