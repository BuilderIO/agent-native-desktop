import type { LocalWebId } from "@t3tools/shared/localWebApps";
import { useLayoutEffect, useRef } from "react";
import { observeResize } from "~/lib/observeResize";
import { useStableCallback } from "~/hooks/useStableCallback";
import { isAppRestarting, onAppRestarted } from "./appRestarts";
import { source } from "./sourceClient";

export function useLocalTab(
  visible: boolean,
  onFailure: () => void,
  appearance: "light" | "dark" | null,
  id?: "hyperframes" | "worldmonitor" | "plannotator" | "drawdb" | "opencode" | LocalWebId,
) {
  const slot = useRef<HTMLDivElement>(null);
  const failed = useStableCallback(onFailure);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A native child view has to follow the renderer slot and yield to shell dialogs.
  useLayoutEffect(() => {
    const node = slot.current;
    if (!node || !visible) return;
    const target = id ? { id } : {};
    let previous = "";
    const layout = () => {
      const { x, y, width, height } = node.getBoundingClientRect();
      const blocked = Array.from(
        document.querySelectorAll(
          '[role="dialog"],[role="alertdialog"],[aria-modal="true"],[role="menu"]',
        ),
      ).some((item) => item.getClientRects().length > 0);
      const rect = blocked || !width || !height ? null : { x, y, width, height };
      const key = JSON.stringify(rect);
      if (key === previous) return;
      previous = key;
      const restarting = id !== undefined && isAppRestarting(id);
      void source({ action: "bounds", ...target, rect, theme: appearance }).catch(() => {
        // A restart answers "App is closed." Report only a real stop, and place the view again
        // once the restart ends.
        if (restarting || (id !== undefined && isAppRestarting(id))) {
          previous = "";
          return;
        }
        failed();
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
      stopRestarts();
      stopResize();
      overlays.disconnect();
      void source({ action: "bounds", ...target, rect: null }).catch(() => {});
    };
  }, [visible, id, appearance, failed]);
  return slot;
}
