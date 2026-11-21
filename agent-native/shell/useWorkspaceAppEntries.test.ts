import { expect, it } from "vite-plus/test";
import { setDesktopCatalog } from "./appProfile";
import {
  applyDispatchCatalog,
  currentCatalogRows,
  setShowLabsApps,
  setWorkspaceAppUrlOverrides,
  workspaceAppEntries,
  workspaceAppEntryFor,
} from "./useWorkspaceAppEntries";

it("keeps the full catalog for server sync and restores Labs apps without losing URL overrides", () => {
  const rows = [
    { path: "/mail-2", name: "Mail" },
    { path: "/crm-2", name: "CRM" },
    { path: "/custom-app", name: "Custom app" },
  ];
  try {
    setShowLabsApps(false);
    applyDispatchCatalog(rows);
    const mail = workspaceAppEntries()[0]!;
    setWorkspaceAppUrlOverrides(new Map([[mail.profileId, "http://127.0.0.1:4173/mail"]]));
    expect(workspaceAppEntryFor(mail.url)?.url).toBe("http://127.0.0.1:4173/mail");
    expect(workspaceAppEntryFor("http://127.0.0.1:4173/mail")?.profileId).toBe(mail.profileId);
    for (const enabled of [false, true, false, true]) {
      setShowLabsApps(enabled);
      expect(workspaceAppEntries().map((entry) => entry.appId)).toEqual(
        enabled
          ? ["mail", "crm", "custom-app", "dispatch", "fleet"]
          : ["mail", "custom-app", "dispatch", "fleet"],
      );
      expect(workspaceAppEntries()[0]?.url).toBe("http://127.0.0.1:4173/mail");
      expect(currentCatalogRows().map((row) => row.path)).toEqual(rows.map((row) => row.path));
    }
  } finally {
    setDesktopCatalog(null);
    setWorkspaceAppUrlOverrides(new Map());
    setShowLabsApps(false);
  }
});
