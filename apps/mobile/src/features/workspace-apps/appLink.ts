import { matchWorkspaceAppLink, sameWorkspaceAppView } from "@t3tools/contracts";

import { setCompanionMode, showCompanion } from "./companionStore";
import { getPhoneApps } from "./mobileApps";
import { createThreadPaneHost } from "./paneRegistry";

/** The phone's app a link points into, as the pane host shows it. */
export function appLinkTarget(href: string) {
  const match = matchWorkspaceAppLink(href, getPhoneApps(), (app) => ({
    id: app.app,
    url: app.baseUrl,
  }));
  if (!match) return null;
  const { app, url } = match;
  return { ...app, url, wholeApp: sameWorkspaceAppView(url, app.baseUrl) };
}

/** Opens a link into a workspace app in the thread's companion. False leaves it to the browser. */
export function openAppLink(key: string, href: string): boolean {
  const target = appLinkTarget(href);
  if (!target) return false;
  void createThreadPaneHost(key)
    .show(target)
    .catch(() => {
      // The mounted page could not be moved in place, so load the link's page instead.
      const { app, name, baseUrl, url } = target;
      showCompanion(key, { app, name, baseUrl, url }, { reload: true });
      setCompanionMode(key, "app");
    });
  return true;
}
