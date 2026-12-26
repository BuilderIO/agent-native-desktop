import { matchWorkspaceAppLink, sameWorkspaceAppView } from "@t3tools/contracts/workspaceAppPath";

import { resolveMarkdownLinkPresentation } from "../../lib/markdownLinks";
import { setCompanionMode, showCompanion } from "./companionStore";
import { getPhoneApps } from "./mobileApps";
import { createThreadPaneHost } from "./paneRegistry";

/** The phone's app a link points into, and the page it names there. */
export function appLinkTarget(href: string) {
  const match = matchWorkspaceAppLink(href, getPhoneApps(), (app) => ({
    id: app.app,
    url: app.baseUrl,
  }));
  if (!match) return null;
  return { ...match.app, url: match.url };
}

/** Opens a link into a workspace app in the thread's companion. False leaves it to the browser. */
export function openAppLink(key: string, href: string): boolean {
  if (resolveMarkdownLinkPresentation(href).kind === "file") return false;
  const target = appLinkTarget(href);
  if (!target) return false;
  void createThreadPaneHost(key)
    .show({
      ...target,
      wholeApp: sameWorkspaceAppView(target.url, target.baseUrl),
      exact: true,
    })
    .catch(() => {
      // The mounted page could not be moved in place, so load the link's page instead.
      const { app, name, baseUrl, url } = target;
      showCompanion(key, { app, name, baseUrl, url }, { reload: true });
      setCompanionMode(key, "app");
    });
  return true;
}
