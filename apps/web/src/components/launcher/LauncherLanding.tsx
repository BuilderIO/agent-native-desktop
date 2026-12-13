import {
  openWorkspaceApp,
  reportWorkspaceAppError,
  useWorkspaceApp,
  useWorkspaceAppEntries,
  useWorkspaceAppMode,
  type ShellAppEntry,
} from "@agent-native/shell";

import { useLocation, useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { getLastChatHref } from "../sidebar/mainAppLocation";
import { isElectron } from "~/env";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import { ensureLocalApi } from "~/localApi";
import { dispatchMenuAction } from "~/shortcuts/dispatcher";
import { NoProjectsHero } from "../NoProjectsHero";
import { LauncherHome } from "./LauncherHome";

export function LauncherLanding() {
  const entries = useWorkspaceAppEntries();
  const activeApp = useWorkspaceApp();
  const mode = useWorkspaceAppMode();
  const router = useRouter();
  const hash = useLocation({ select: (location) => location.hash });
  const gt = useGT();

  if (activeApp && mode === "panel") return <NoProjectsHero />;

  const open = (entry: ShellAppEntry) => {
    const launch = isElectron
      ? openWorkspaceApp(entry, "fullPage", { persist: false })
      : ensureLocalApi().shell.openExternal(entry.url);
    void launch.catch(() => {
      reportWorkspaceAppError(gt("Could not open {name}.", { name: entry.displayName }));
    });
  };

  return (
    <div
      {...workspaceAreaProps("home", 1, gt("Apps"))}
      className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-background"
    >
      <div className="min-h-0 min-w-0 flex-1">
        <LauncherHome
          key={hash}
          initialPage={hash === "store" || hash === "mods" ? hash : "home"}
          entries={entries}
          onOpenApp={open}
          onChats={() => {
            const href = getLastChatHref();
            if (href) void router.navigate({ href });
            else dispatchMenuAction("chat.new");
          }}
          onNewChat={() => dispatchMenuAction("chat.new")}
          onOpenMods={() => void router.navigate({ to: "/mods" })}
          onOpenSettings={() => dispatchMenuAction("open-settings")}
        />
      </div>
    </div>
  );
}
