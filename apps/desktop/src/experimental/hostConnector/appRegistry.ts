// @effect-diagnostics nodeBuiltinImport:off -- Experimental host connector discovers installed apps from the launcher profile.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { createBlenderApp, type BlenderStatus } from "../../electron/BlenderApp.ts";
import { createGitDesktopApp } from "../../electron/GitDesktopApp.ts";
import { isEditionEditor } from "./editorEdition.ts";

export type HostDisplayMode = "embedded_mcp_app" | "native_launch_with_companion";

export interface RoutableApp {
  readonly id: string;
  readonly name: string;
  readonly category: string;
  readonly installed: boolean;
  readonly version: string | null;
  readonly runtimeKind: "native-desktop" | "packaged-web" | "local-web";
  readonly hostSupport: {
    readonly embeddedMcpApp: boolean;
    readonly nativeLaunch: boolean;
    readonly mode: HostDisplayMode;
    readonly note: string;
  };
  readonly resourceUri: string;
  // What this connector can honestly do for the app. liveControl means reading selection and
  // running named actions inside the running app; no managed editor has that bridge yet.
  readonly capabilities: {
    readonly readEdition: boolean;
    readonly liveControl: boolean;
  };
}

export async function discoverInstalledApps(
  launcherRoot: string,
  options?: { readonly blenderSupported?: boolean | undefined },
): Promise<{ readonly apps: RoutableApp[]; readonly blender: BlenderStatus }> {
  const apps: RoutableApp[] = [];
  const blenderManager = createBlenderApp(
    NodePath.join(launcherRoot, "blender"),
    options?.blenderSupported ?? true,
  );
  const blender = await blenderManager.status();
  apps.push({
    id: "blender",
    name: "Blender",
    category: "3D",
    installed: blender.installed,
    version: blender.version,
    runtimeKind: "native-desktop",
    hostSupport: {
      embeddedMcpApp: true,
      nativeLaunch: true,
      mode: "native_launch_with_companion",
      note: "Native macOS Metal/OpenGL binary launches outside the host; ui:// renders an interactive companion panel with live viewport renders, selection, @agent comments, and reversible actions.",
    },
    resourceUri: "ui://agent-native/app/blender",
    capabilities: { readEdition: false, liveControl: true },
  });

  // Agent Native Git (unofficial GitHub Desktop fork) is a native app with a local review bridge.
  const git = await createGitDesktopApp(NodePath.join(launcherRoot, "agent-native-git")).status();
  if (git.installed) {
    apps.push({
      id: "agent-native-git",
      name: "Agent Native Git",
      category: "Developer tools",
      installed: true,
      version: git.version,
      runtimeKind: "native-desktop",
      hostSupport: {
        embeddedMcpApp: false,
        nativeLaunch: true,
        mode: "native_launch_with_companion",
        note: "Native app with a local loopback bridge. Read the open repository and selected hunk, claim ask-agent requests, and record line findings that stay on this computer.",
      },
      resourceUri: "ui://agent-native/app/agent-native-git",
      capabilities: { readEdition: false, liveControl: git.running },
    });
  }

  // Discover installed packaged web editors (e.g. FigCraft, PhotoCraft) under launcherRoot/<id>/installed.json
  const entries = await NodeFSP.readdir(launcherRoot, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (
      !entry.isDirectory() ||
      entry.name === "blender" ||
      entry.name === "agent-native-git" ||
      entry.name === "projects" ||
      entry.name === "craft-anything"
    )
      continue;
    const manifestPath = NodePath.join(launcherRoot, entry.name, "installed.json");
    const raw = await NodeFSP.readFile(manifestPath, "utf8").catch(() => null);
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw) as { version?: string };
      if (typeof parsed.version !== "string") continue;
      apps.push({
        id: entry.name,
        name: entry.name.charAt(0).toUpperCase() + entry.name.slice(1),
        category: "Editor",
        installed: true,
        version: parsed.version,
        runtimeKind: "packaged-web",
        hostSupport: {
          embeddedMcpApp: true,
          nativeLaunch: true,
          mode: "embedded_mcp_app",
          note: "Web/WASM editor. The ui:// page is a status card; this connector reads the saved edition only. Live selection, actions and Undo run inside Agent Native Desktop and are not reachable from here.",
        },
        resourceUri: `ui://agent-native/app/${entry.name}`,
        capabilities: { readEdition: isEditionEditor(entry.name), liveControl: false },
      });
    } catch {
      // Ignore malformed manifests.
    }
  }

  return { apps, blender };
}
