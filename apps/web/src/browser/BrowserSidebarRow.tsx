import { IconBrowser } from "@tabler/icons-react";
import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";

import { useComposerDraftStore } from "../composerDraftStore";
import { useShownThreadRouteTarget } from "../hooks/useShownThreadRouteTarget";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { useScratchProject } from "../hooks/useScratchProject";
import { usePrimarySettings } from "../hooks/useSettings";
import { useThreadShell } from "../state/entities";
import { createBrowserController } from "./browserController";
import { isBrowserOrigin } from "./browserOrigin";

/** The browser's entry in the Apps list. It is built in, so it sits above the workspace apps. */
export function BrowserSidebarRow({
  shortcutLabel,
  active = false,
}: {
  shortcutLabel: string | null;
  active?: boolean;
}) {
  const gt = useGT();
  const router = useRouter();
  const scratch = useScratchProject();
  const handleNewThread = useNewThreadHandler();
  const enabled = usePrimarySettings((settings) => settings.aiBrowserEnabled);
  const { shownTarget } = useShownThreadRouteTarget();
  const draftOrigin = useComposerDraftStore((store) =>
    shownTarget?.kind === "draft"
      ? (store.getDraftSession(shownTarget.draftId)?.originApp ?? null)
      : null,
  );
  const threadOrigin = useThreadShell(
    shownTarget?.kind === "server" ? shownTarget.threadRef : null,
  )?.originApp;
  if (!enabled) return null;
  const selected = active && (isBrowserOrigin(draftOrigin) || isBrowserOrigin(threadOrigin));
  return (
    <ul className="flex flex-col gap-px" role="list">
      <li
        data-slot="app-row"
        data-selected={selected ? "true" : undefined}
        className={[
          "group/app-row flex h-8 items-center rounded-(--control-radius) transition-colors hover:bg-sidebar-row-hover focus-within:bg-sidebar-row-hover",
          selected ? "bg-sidebar-row-active hover:bg-sidebar-row-active" : null,
        ]
          .filter(Boolean)
          .join(" ")}
      >
        <button
          type="button"
          data-app-id="browser"
          aria-current={selected ? "page" : undefined}
          onClick={() => void createBrowserController({ router, scratch, handleNewThread }).open()}
          className={[
            "flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-(--control-radius) px-(--sidebar-row-content-inset) text-left text-sm text-sidebar-foreground/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            selected ? "font-medium text-sidebar-foreground" : null,
          ]
            .filter(Boolean)
            .join(" ")}
        >
          <span className="flex size-5 shrink-0 items-center justify-center rounded-sm bg-info/12 text-info-foreground ring-1 ring-inset ring-info/20">
            <IconBrowser aria-hidden="true" size={13} stroke={1.85} />
          </span>
          <span className="min-w-0 flex-1 truncate">{gt("Browser")}</span>
          {shortcutLabel ? (
            <span className="shrink-0 text-2xs text-sidebar-muted-foreground">{shortcutLabel}</span>
          ) : null}
        </button>
      </li>
    </ul>
  );
}
