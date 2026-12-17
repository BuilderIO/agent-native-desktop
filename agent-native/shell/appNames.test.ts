import { expect, it } from "vite-plus/test";
import { compactAppName, workspaceAppName } from "./appNames";
import { DESKTOP_NATIVE_WORKSPACES, parseDispatchCatalog } from "./appProfile";
import { connectedAppArtwork } from "./workspaceArtwork";

it("brands built-in apps once, even when the catalog already supplies the prefix", () => {
  const workspace = DESKTOP_NATIVE_WORKSPACES[0]!;
  for (const app of workspace.apps) {
    const entry = {
      ...app,
      workspaceId: workspace.workspaceId,
      workspaceName: workspace.displayName,
    };
    const name = workspaceAppName(entry);
    expect(name).toBe("Agent-Native " + app.displayName);
    expect(workspaceAppName({ ...entry, displayName: name })).toBe(name);
    expect(compactAppName(name, entry.workspaceId)).toBe(name.replace("Agent-Native ", "AN "));
    expect(compactAppName(name, "other")).toBe(name);
    expect(workspaceAppName({ ...entry, workspaceId: "other" })).toBe(app.displayName);
  }
});

it.each([
  ["design", "design", "Studio", "Design"],
  ["clips", "clips", "Recorder", "Clips"],
  ["mail-2", "mail", "Inbox", "Mail"],
  ["calendar-2", "calendar", "Schedule", "Calendar"],
])(
  "names %s without changing its route or a connected workspace's label",
  (catalogId, appId, name, product) => {
    const path = "/" + catalogId;
    const workspace = parseDispatchCatalog([{ name, path }])!;
    const entry = {
      ...workspace.apps.find((app) => app.catalogId === catalogId)!,
      workspaceId: workspace.workspaceId,
      workspaceName: workspace.displayName,
    };
    expect(workspaceAppName(entry)).toBe("Agent-Native " + product);
    expect(entry).toMatchObject({ appId, catalogId, startPath: path });
    expect(workspaceAppName({ ...entry, workspaceId: "other" })).toBe(name);
  },
);

it("prefers a workspace's icon choice over legacy artwork and never fetches an icon URL", () => {
  const radar = connectedAppArtwork("radar", "new-app");
  expect(radar).toMatch(/^data:image\/svg\+xml,/);
  expect(connectedAppArtwork(undefined, "delivery-fleet")).toBe(radar);
  expect(connectedAppArtwork("map", "delivery-fleet")).toBe(connectedAppArtwork("map", "new-app"));
  expect(connectedAppArtwork("map", "delivery-fleet")).not.toBe(radar);
  expect(connectedAppArtwork("https://example.org/picture.svg", "new-app")).toBeUndefined();
});
