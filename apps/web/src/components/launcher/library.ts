import { cancelledTrial } from "./localModRefresh";
import { photoFillAccess } from "./photoFillAccess";
import { plannotatorHint } from "~/lib/plannotatorHint";
import type { AppManageResult } from "@t3tools/contracts/agentNativeApps";
import type { ClientTelemetryProperties, DownloadReason } from "@t3tools/contracts/telemetry";
import { connectionFailure, downloadErrors } from "@agent-native/shell/storeDownload";
import type { AnyRouter } from "@tanstack/react-router";
import type { CatalogInstall } from "./installSession";
import {
  defaultMods,
  hasEditorRecommendations,
  editorTheme,
  type EditorTheme,
  runtimeModEnabled,
  runtimeMods,
  withEditorTheme,
} from "./runtimeMods";
import { LABS_ORIGIN, LABS_WORKSPACE_ID, type ShellAppEntry } from "@agent-native/shell/appProfile";
import { requestGuestFrameFocus } from "@agent-native/shell/workspaceAppFocus";
import { firstPartyStoreApps, isDesktopHostId } from "@t3tools/shared/storeLink";
import type { StoreRequest } from "./storeLinks";
import { editorShortcutHref } from "@t3tools/shared/appShortcutLink";
import { macAppIcon } from "./macAppIcon";
import { T3_APP_ID, T3_APP_NAME } from "@agent-native/shell/appNames";
import { forgetPendingInstalls } from "./savedInstalls";
import { setGetStage } from "./getProgress";
import type { DraftId } from "~/composerDraftStore";
import { dispatchMenuAction } from "~/shortcuts/dispatcher";
import { focusComposerOnceVisible } from "~/lib/focusComposerOnceVisible";
import { exploringWithoutAI } from "../../lib/appLauncher";
import type { LauncherControl, LauncherResult } from "@agent-native/shell/launcherControl";
import { randomUUID } from "~/lib/utils";
import { markStoreStep } from "~/lib/storeMilestones";
import { classifyErrorCategory, trackDesktopEvent } from "../../lib/analytics";
import { watchesAppEdits } from "@agent-native/shell/unsavedEditors";
import { t3Guest } from "@agent-native/shell/t3Guest";
import { artcraftCatalog, type ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import {
  editorSourceById,
  isolatedSourceTabs,
  releaseStockApps,
} from "@agent-native/shell/editorSources";
import { skylineRelease } from "@agent-native/shell/skylineSource";
import { jspaintSource } from "@agent-native/shell/jspaintSource";
import { isLocalWebId, isPortableWebEditor, needsAppleSilicon } from "@t3tools/shared/localWebApps";
import { msg } from "gt-react";
import { m } from "~/i18n/messages";
import { appflowyEditionVersion, appflowyLaunch, ensureAppFlowy } from "./appflowyClient";
import {
  isExternalNativeApp,
  isExternalNativeStoreEnabled,
  nativeExternalCatalog,
  nativeExternalListing,
} from "./nativeExternalClient";
import { openApps } from "./openApps";
import { developerToolApps, isDeveloperToolApp } from "./developerToolsCatalog";
import { hasSource, hasT3, hasT3Shortcut, source, type SourceMod } from "./sourceClient";
import { useEffect, useSyncExternalStore } from "react";

export type Schedule = "weekly" | "daily" | "manual";
export type Edition = { url: string; version: string; checkedAt: number };
type Runtime = {
  readonly windowsSupported?: boolean;
  readonly appleSiliconSupported?: boolean;
  readonly macToolsSupported?: boolean;
  readonly immichSupported?: boolean;
  onPhoneEdit?(listener: (input: unknown) => Promise<string | undefined>): () => void;
  onControl?(listener: (command: LauncherControl) => LauncherResult): () => void;
  ensure(
    id: string,
    frequency: Schedule | "open" | "now",
    closedVersion?: string,
  ): Promise<Edition>;
  appOpened?(id: string): Promise<void>;
  status?(id: string): Promise<{
    version?: string;
    sha256?: string;
    previousVersion?: string;
    previousSha256?: string;
    canRollback: boolean;
    skippedSha256?: string;
    skippedVersion?: string;
    sourceVersion?: string;
    rollbackBlockedReason?: string;
  }>;
  rollback?(id: string, expectedVersion: string, expectedSha256?: string): Promise<Edition>;
  remove(id: string): Promise<void>;
};
import {
  formatLauncherError,
  mailCraftQuitMessage,
  nativeInstallRefusal,
  nativeInstallRefusalMessage,
  nativeRemovalBlocked,
  uninstallQuitMessage,
} from "./launcherError";
export { formatLauncherError };

const runtime = (globalThis as typeof globalThis & { launcherPackages?: Runtime }).launcherPackages;
const excalidraw: ArtcraftApp = {
  id: "excalidraw",
  name: "Excalidraw",
  get summary() {
    return m(msg("Sketch diagrams and whiteboards."));
  },
  get category() {
    return m(msg({ context: "application category" })`Drawing`);
  },
  url: "https://excalidraw.com/",
  source: "https://github.com/excalidraw/excalidraw",
};
export const t3App: ArtcraftApp = {
  id: T3_APP_ID,
  name: T3_APP_NAME,
  get summary() {
    return m(msg("Customize the code editor and agent workspace."));
  },
  get category() {
    return m(msg("Developer tools"));
  },
  url: "",
  source: t3Guest.source,
};
const studioApp: ArtcraftApp = {
  id: "hyperframes",
  name: "HyperFrames",
  get summary() {
    return m(msg("Edit video on a timeline and play it back on your device."));
  },
  get category() {
    return m(msg("Video"));
  },
  url: "",
  source: "https://github.com/heygen-com/hyperframes",
};
const opendawApp: ArtcraftApp = {
  id: "opendaw",
  name: "openDAW",
  get summary() {
    return m(msg("Compose, sequence and mix music in a multitrack studio."));
  },
  get category() {
    return m(msg({ context: "application category" })`Music`);
  },
  url: "",
  source: "https://github.com/andremichelle/openDAW",
};
const actualBudgetApp: ArtcraftApp = {
  id: "actual-budget",
  name: "Actual Budget",
  get summary() {
    return m(msg("Plan a monthly budget and track spending in local envelopes."));
  },
  get category() {
    return m(msg("Finance"));
  },
  url: "",
  source: "https://github.com/actualbudget/actual",
};
const affineApp: ArtcraftApp = {
  id: "affine",
  name: "AFFiNE",
  get summary() {
    return m(msg("Write docs, sketch on whiteboards and keep databases in one local workspace."));
  },
  get category() {
    return m(msg("Productivity"));
  },
  url: "",
  source: "https://github.com/toeverything/AFFiNE",
};
const pireelApp: ArtcraftApp = {
  id: "pireel",
  name: "Pireel",
  get summary() {
    return m(
      msg(
        "Edit video on a timeline with captions and export an MP4, all on your Mac. No hosted AI or transcription.",
      ),
    );
  },
  get category() {
    return m(msg("Video"));
  },
  url: "",
  source: "https://github.com/pireel/pireel",
};
export const posthogApp: ArtcraftApp = {
  id: "posthog",
  name: "PostHog",
  get summary() {
    return m(msg("Explore product analytics and dashboards from your PostHog Cloud project."));
  },
  get category() {
    return m(msg({ context: "application category" })`Analytics`);
  },
  url: "",
  source: "https://github.com/PostHog/posthog",
};
export const univerApp: ArtcraftApp = {
  id: "univer",
  name: "Univer Sheets",
  get summary() {
    return m(
      msg("Build spreadsheets that save on this Mac and ask your agent about selected cells."),
    );
  },
  get category() {
    return m(msg({ context: "application category" })`Spreadsheets`);
  },
  url: "",
  source: "https://github.com/dream-num/univer",
};
const designApps: readonly ArtcraftApp[] = [
  {
    id: "openpencil",
    name: "OpenPencil",
    get summary() {
      return m(msg("Design screens and .fig files on a local canvas."));
    },
    get category() {
      return m(msg({ context: "application category" })`Design`);
    },
    url: "",
    source: "https://github.com/open-pencil/open-pencil",
  },
  {
    id: "opendesign",
    name: "OpenDesign",
    get summary() {
      return m(
        msg("Explore a prototype, inspect its code and pin questions to individual elements."),
      );
    },
    get category() {
      return m(msg({ context: "application category" })`Design`);
    },
    url: "",
    source: "https://github.com/nexu-io/open-design",
  },
  {
    id: "openslide",
    name: "Open Slide",
    get summary() {
      return m(
        msg(
          "Build interactive decks in React, refine individual slides and present from the same project.",
        ),
      );
    },
    get category() {
      return m(msg({ context: "application category" })`Presentations`);
    },
    url: "",
    source: "https://github.com/open-slide/open-slide",
  },
  {
    id: "presenton",
    name: "Presenton",
    get summary() {
      return m(msg("Edit slide content and layouts, then ask for feedback on a specific slide."));
    },
    get category() {
      return m(msg({ context: "application category" })`Presentations`);
    },
    url: "",
    source: "https://github.com/presenton/presenton",
  },
];
// These apps have no packaged build. Each is built from its pinned source on this device.
export const isLocalBuildId = (id: string) =>
  id === posthogApp.id || id === univerApp.id || designApps.some((app) => app.id === id);
export const isLocalBuild = (app: ArtcraftApp) => isLocalBuildId(app.id);
const skylineApp: ArtcraftApp = {
  id: "skyline",
  name: "Skyline",
  get summary() {
    return m(msg("Chat on Telegram and ask Claude privately. Unofficial client."));
  },
  get category() {
    return m(msg("Messaging"));
  },
  url: "",
  source: "https://github.com/Ajaxy/telegram-tt",
  ...(skylineRelease ? { web: skylineRelease } : {}),
};
const plannotator: ArtcraftApp = {
  id: "plannotator",
  name: "Plannotator",
  customizationHint: plannotatorHint,
  get summary() {
    return m(msg("Review a local Markdown plan and copy your notes."));
  },
  get category() {
    return m(msg("Developer tools"));
  },
  url: "",
  source: "https://github.com/backnotprop/plannotator",
};
const opencodeApp: ArtcraftApp = {
  id: "opencode",
  name: "OpenCode",
  get summary() {
    return m(msg("Connect your own AI provider and let OpenCode work on a local project."));
  },
  get category() {
    return m(msg("Developer tools"));
  },
  url: "",
  source: "https://github.com/anomalyco/opencode",
};
const memosApp: ArtcraftApp = {
  id: "memos",
  name: "Memos",
  get summary() {
    return m(msg("Capture quick notes and thoughts in a private notebook on this Mac."));
  },
  get category() {
    return m(msg("Notes"));
  },
  url: "",
  source: "https://github.com/usememos/memos",
};
const dbgateApp: ArtcraftApp = {
  id: "dbgate",
  name: "DbGate",
  get summary() {
    return m(msg("Browse databases and run SQL in a private workspace on this Mac."));
  },
  get category() {
    return m(msg("Developer tools"));
  },
  url: "",
  source: "https://github.com/dbgate/dbgate",
};
const codeServerApp: ArtcraftApp = {
  id: "code-server",
  name: "VS Code (OSS)",
  get summary() {
    return m(
      msg(
        "Open-source VS Code editor powered by code-server, with a built-in terminal, Git and Open VSX extensions.",
      ),
    );
  },
  get category() {
    return m(msg("Developer tools"));
  },
  url: "",
  source: "https://github.com/coder/code-server",
};
const openclawApp: ArtcraftApp = {
  id: "openclaw",
  name: "OpenClaw",
  get summary() {
    return m(msg("Run an open-source AI assistant and its Control UI on this Mac."));
  },
  get category() {
    return m(msg("Developer tools"));
  },
  url: "",
  source: "https://github.com/openclaw/openclaw",
};
const syncthingApp: ArtcraftApp = {
  id: "syncthing",
  name: "Syncthing",
  get summary() {
    return m(
      msg(
        "Keep folders in step with your other devices, privately and only once you choose to connect one.",
      ),
    );
  },
  get category() {
    return m(msg("Utilities"));
  },
  url: "",
  source: "https://github.com/syncthing/syncthing",
};
const immichApp: ArtcraftApp = {
  id: "immich",
  name: "Immich",
  get summary() {
    return m(msg("Keep photos and videos in a private library on this computer."));
  },
  get category() {
    return m(msg("Photography"));
  },
  url: "",
  source: "https://github.com/immich-app/immich",
};
const openWebuiApp: ArtcraftApp = {
  id: "open-webui",
  name: "Open WebUI",
  get summary() {
    return m(msg("Chat with AI models you connect, in a private workspace on this Mac."));
  },
  get category() {
    return m(msg("AI chat"));
  },
  url: "",
  source: "https://github.com/open-webui/open-webui",
};
const comfyuiApp: ArtcraftApp = {
  id: "comfyui",
  name: "ComfyUI",
  get summary() {
    return m(msg("Build image workflows from nodes, running on this Mac."));
  },
  get category() {
    return m(msg("Design"));
  },
  url: "",
  source: "https://github.com/Comfy-Org/ComfyUI",
};
const appflowyApp: ArtcraftApp = {
  id: "appflowy",
  name: "AppFlowy",
  get summary() {
    return m(msg("Write and organize notes and docs on this Mac. No account needed."));
  },
  get category() {
    return m(msg({ context: "application category" })`Documents`);
  },
  url: "",
  source: "https://github.com/AppFlowy-IO/AppFlowy",
};
const mailspringApp: ArtcraftApp = {
  id: "mailspring",
  name: "Mailspring",
  get summary() {
    return m(msg("Read mail from several accounts in one fast inbox."));
  },
  get category() {
    return m(msg({ context: "application category" })`Mail`);
  },
  url: "",
  source: "https://github.com/Foundry376/Mailspring",
};
const dbeaverApp: ArtcraftApp = {
  id: "dbeaver",
  name: "DBeaver",
  get summary() {
    return m(msg("Browse and query databases, and ask an assistant about selected SQL."));
  },
  get category() {
    return m(msg("Developer tools"));
  },
  url: "",
  source: "https://github.com/dbeaver/dbeaver",
};
const genofficeApp: ArtcraftApp = {
  id: "genoffice",
  name: "GenOffice",
  alternative: "Microsoft Office",
  get summary() {
    return m(msg("Edit documents, spreadsheets and slides in a separate Mac window."));
  },
  get category() {
    return m(msg({ context: "application category" })`Documents`);
  },
  url: "",
  source: "https://github.com/genspark-ai/genoffice",
};
// Older preloads exposed T3 only on Apple silicon.
const hasAppleSilicon = hasSource && (runtime?.appleSiliconSupported ?? hasT3);
export const hasMacTools = hasSource && (runtime?.macToolsSupported ?? hasAppleSilicon);
const nativeMailCraft = (id: string) => id === "mailcraft" && hasMacTools;
/** Apps built from source into their own Mac app, with no web edition. */
const nativeSource = (id: string) => nativeMailCraft(id) || id === genofficeApp.id;
export async function browserMailbox() {
  if (!runtime || !nativeMailCraft("mailcraft")) throw new Error("MailCraft is unavailable.");
  const tab = liveTab("mailcraft");
  if (!tab || tab.url) return;
  const cached = await runtime.ensure("mailcraft", "manual");
  // Switching replaces the Mac controls, including Restore original. Leave
  // those controls available when the browser edition cannot load.
  const { revoked } = await source({ action: "modRevoked", id: "mailcraft" });
  if (liveTab("mailcraft") !== tab) return;
  if (revoked?.some((mod) => mod.browser)) {
    window.dispatchEvent(new Event("launcher-mods-changed"));
    return;
  }
  setTabEdition("mailcraft", cached.url);
}
export function isNativeApp(app: ArtcraftApp) {
  return (
    nativeMailCraft(app.id) ||
    app.id === appflowyApp.id ||
    app.id === dbeaverApp.id ||
    app.id === mailspringApp.id ||
    app.id === genofficeApp.id ||
    isExternalNativeApp(app)
  );
}
export const editors = [
  artcraftCatalog[0]!,
  artcraftCatalog[1]!,
  excalidraw,
  t3App,
  ...nativeExternalCatalog,
  appflowyApp,
  mailspringApp,
  dbeaverApp,
  genofficeApp,
  studioApp,
  opendawApp,
  actualBudgetApp,
  affineApp,
  pireelApp,
  plannotator,
  posthogApp,
  ...designApps,
  univerApp,
  skylineApp,
  opencodeApp,
  openclawApp,
  memosApp,
  codeServerApp,
  dbgateApp,
  ...developerToolApps,
  syncthingApp,
  immichApp,
  openWebuiApp,
  comfyuiApp,
  ...openApps,
  ...artcraftCatalog.slice(2).map((app): ArtcraftApp => {
    if (!nativeMailCraft(app.id)) return app;
    const { web: _web, ...native } = app;
    return {
      ...native,
      get summary() {
        return m(msg("Manage email, calendars and contacts in a separate Mac window."));
      },
    };
  }),
].filter((app) => !isDesktopHostId(app.id));

// Only editors with a static web build can fall back to GitHub import.
function isGitHubEditor(id: string) {
  return isPortableWebEditor(id) || id === "jsoncrack" || id === "jspaint";
}

const hasWindowsRuntime = hasSource && runtime?.windowsSupported === true;

// Desktop only downloads build tools for Macs. Static sources have no build step.
function canUseSource(id: string) {
  if (!hasSource || hasWindowsRuntime) return false;
  const source = editorSourceById(id);
  return !!source && (runtime?.macToolsSupported !== false || source.kind === "static");
}

function hasWebRuntime(id: string) {
  return hasMacTools || (hasWindowsRuntime && (isPortableWebEditor(id) || isDeveloperToolApp(id)));
}

export function usesLocalWeb(id: string) {
  return isLocalWebId(id) && (hasWebRuntime(id) || !isGitHubEditor(id));
}

export function isAppTab(id: string) {
  return (
    id === "hyperframes" ||
    id === "plannotator" ||
    id === "opencode" ||
    isolatedSourceTabs.has(id) ||
    usesLocalWeb(id) ||
    isDeveloperToolApp(id) ||
    id === "worldmonitor" ||
    id === "drawdb"
  );
}
export function watchesBeforeUnload(id: string) {
  return isAppTab(id) && !isDeveloperToolApp(id) && watchesAppEdits(id);
}
export function canOpenSourceEdition(app: ArtcraftApp) {
  return !app.web && !isAppTab(app.id) && canUseSource(app.id);
}
export function canMakeMod(app: ArtcraftApp) {
  return canLaunch(app) && (app.id === t3App.id ? hasT3 : canUseSource(app.id));
}
export function supportsStoreMods(appId: string) {
  if (appId === t3App.id) return hasT3;
  if (appId === immichApp.id) return canLaunch(immichApp);
  return (
    hasWebRuntime(appId) ||
    (hasWindowsRuntime && hasEditorRecommendations(appId)) ||
    (appId === posthogApp.id && canLaunch(posthogApp))
  );
}

export function canLaunch(app: ArtcraftApp) {
  if (app.id === immichApp.id) return hasSource && runtime?.immichSupported === true;
  if (app.id === "worldmonitor" || app.id === "drawdb") return hasSource;
  if (needsAppleSilicon(app.id)) return hasMacTools && hasAppleSilicon;
  if (isAppTab(app.id)) return hasWebRuntime(app.id);
  if (nativeMailCraft(app.id)) return true;
  if (app.id === genofficeApp.id) return hasMacTools && hasAppleSilicon;
  if (app.id === t3App.id) return hasT3;
  if (isNativeApp(app)) return hasAppleSilicon;
  // Local editors open their release build, or build from pinned source on this device.
  if (isLocalBuild(app)) return canOpenSourceEdition(app);
  return Boolean((runtime && app.web) || app.url || canOpenSourceEdition(app));
}
export function localPackage(app: ArtcraftApp) {
  return Boolean(runtime && app.web);
}
/** Apps withheld from the Store on purpose. Their links don't resolve either. */
export function isUnlistedApp(id: string) {
  return (
    id === skylineApp.id ||
    // Hidden until it has chat control and two mods.
    id === genofficeApp.id ||
    (isExternalNativeApp({ id }) && !isExternalNativeStoreEnabled(id))
  );
}
export function canGet(app: ArtcraftApp) {
  // Keep existing copies openable and removable while these apps are off the Store.
  if (app.id === mailspringApp.id || isUnlistedApp(app.id)) return false;
  if (localPackage(app) || opensWebsite(app)) return true;
  if (nativeMailCraft(app.id)) return true;
  if (app.id === genofficeApp.id) return hasMacTools && hasAppleSilicon;
  if (app.id === t3App.id) return hasT3;
  if (isNativeApp(app)) return hasAppleSilicon;
  if (usesLocalWeb(app.id)) return canLaunch(app);
  if (isAppTab(app.id))
    return app.id !== "worldmonitor" && app.id !== "drawdb" && hasWebRuntime(app.id);
  return canOpenSourceEdition(app);
}
export function canImportEditor(app: ArtcraftApp) {
  return hasSource && isGitHubEditor(app.id) && !canGet(app) && !opensWebsite(app);
}
// JS Paint opens its website when desktop source editing is unavailable and no release package
// is pinned. It must work with no AI connection, so it never goes through the GitHub import.
export function opensWebsite(app: ArtcraftApp) {
  return app.id === jspaintSource.id && !app.web && !!app.url;
}
type Install = { version: string; checkedAt: number; schedule: Schedule; mods: string[] };
type Library = {
  matchEditorTheme?: boolean;
  installed: Record<string, Install>;
  recent: string[];
  pins: string[];
  installedProfiles: string[];
};
export type LocalApp = ArtcraftApp & {
  buildThread?: string;
  hasPreview?: boolean;
  githubImport?: boolean;
  installChat?: boolean;
  localId: string;
  blocked?: boolean;
  isPrivate?: boolean;
  cliMods?: readonly { id: string; name: string }[];
  saved: boolean;
  canRollback: boolean;
};

export function isLocalApp(app: ArtcraftApp): app is LocalApp {
  return "localId" in app;
}

function localApp(id: string, name: string, saved: boolean, canRollback = false): LocalApp {
  return {
    id: `local:${id}`,
    localId: id,
    name,
    saved,
    canRollback,
    get category() {
      return m(msg("Local app"));
    },
    summary: "",
    source: "",
    url: "",
  };
}

export async function readLocalApps() {
  const { apps } = await source({ action: "localList" });
  if (!apps) throw new Error("Missing local app list");
  return apps
    .filter((app) => !isDesktopHostId(app.id))
    .map((app) => {
      const entry = localApp(app.id, app.name, !app.draft, app.canRollback);
      if (app.draft && app.hasPreview) entry.hasPreview = true;
      if (app.buildThread) entry.buildThread = app.buildThread;
      if (app.githubImport) entry.githubImport = true;
      if (app.installChat) entry.installChat = true;
      if (app.isPrivate) entry.isPrivate = true;
      return app.cliMods ? { ...entry, name: app.name + " (an-mod)", cliMods: app.cliMods } : entry;
    });
}

type Tab = {
  buildThread?: string | undefined;
  buildDraft?: DraftId | undefined;
  photo?: File;
  app: ArtcraftApp;
  url: string;
  version: string;
  crossOriginIsolated?: boolean | undefined;
  downloads?: boolean | undefined;
  pendingMods?: ReadonlySet<string>;
  /** Pending changes that replaced code in place. Only a reload clears them, never a later change. */
  updatedMods?: ReadonlySet<string>;
  /** Changes this tab reloaded for whose frame has not painted yet. */
  loadingMods?: ReadonlySet<string>;
  openingJobs?: ReadonlySet<string>;
};
export function canMatchTheme({ app, version, url }: Tab) {
  return (
    !!app.web?.matchTheme &&
    version === app.web.version &&
    url === `${window.location.protocol}//${app.id}.artcraft.invalid/`
  );
}
export type LauncherPage = "home" | "store" | "mods" | "updates";
type NewApp =
  | { tag: "Creating" }
  | { tag: "CreateFailed" }
  | { tag: "Created" | "Opening" | "OpenFailed"; id: string; workspace: string }
  | { tag: "Open"; id: string };

export type InstallFailure = {
  readonly appId: string;
  readonly name: string;
  readonly message: string;
  readonly retry: () => void;
  readonly fixWithAI?: (() => void) | undefined;
};

type Session = {
  appPublication?: "prepare" | { digest: string } | undefined;
  newApp?: NewApp;
  page: LauncherPage;
  visit: number;
  library: Library;
  tabs: Tab[];
  active: string | null;
  busy: string | null;
  getting: readonly string[];
  cancelEditorGet: ReadonlyMap<string, () => void>;
  cancelMeetilyRepair: (() => void) | null;
  installFailures: ReadonlyMap<string, InstallFailure>;
  // The app whose Get is only waiting for the user's choice: nothing is running for it.
  choosing: string | null;
  setupPage?:
    | {
        app: ArtcraftApp;
        retry?: () => void;
        resume?: () => void;
        failureMessage?: string;
      }
    | undefined;
  error: string;
  errorAppId?: string | undefined;
  retry?: (() => void) | undefined;
  fixWithAI?: (() => void) | undefined;
  // The draft route stays attached when both panels are closed or Mods is open.
  sideChat: boolean;
  styleWorkspace: string | null;
  sourceChat: boolean;
  setupDraft?: { id: string } | undefined;
  setupSubmission?: import("./useSourceChat").SetupSubmission | undefined;
  submitSetupDraft?: DraftId | undefined;
  composeMod?: "requested" | "preparing" | undefined;
  proposalMessage?: string | undefined;
  proposalWorkspace?: string | undefined;
  proposalRevision: number;
  panel: "chat" | "mods" | null;
  // Chat stays open next to the Mods drawer while the app pane keeps room.
  modsBesideChat: boolean;
  customMods?: boolean | undefined;
  requestedMod: SourceMod | null;
  // An app page the Store opens with, set by a link from outside the Store.
  requestedDetail: StoreRequest;
  requestedModDigest?: string | undefined;
  // The "+" tab: an empty right pane that offers apps. Any navigation to an app or page closes it.
  pickerOpen: boolean;
  // The person hid the app pane to give the chat the whole window. The tab stays mounted.
  appPaneHidden: boolean;
  // A Recent restores its saved chat layout. Store Open has no chat until the app is ready.
  opening:
    | { app: ArtcraftApp; chat: boolean }
    | { app: ArtcraftApp; chat?: undefined; dismiss: () => void }
    | null;
};
const key = "agent-native:launcher-library:v1";
function loadLibrary(): Library {
  const empty: Library = {
    installed: {},
    recent: [],
    pins: [],
    installedProfiles: [],
  };
  try {
    const data = JSON.parse(localStorage.getItem(key) ?? "null");
    if (!data) return empty;
    const strings = (value: unknown) =>
      Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
    // Keep preferences for retired apps without making them available in the Store.
    for (const id of Object.keys(data.installed ?? {})) {
      if (!/^[a-z0-9-]+$/.test(id)) continue;
      const value = data.installed[id];
      // The old website fallback recorded a visit as version "web", including JS Paint.
      if (
        value?.version === "web" &&
        !value.mods?.length &&
        editors.some((app) => app.id === id && app.url && !app.web && !isAppTab(id))
      )
        continue;
      if (
        typeof value?.version === "string" &&
        typeof value.checkedAt === "number" &&
        Array.isArray(value.mods) &&
        ["weekly", "daily", "manual"].includes(value.schedule)
      )
        empty.installed[id] = value;
    }
    return {
      ...empty,
      ...(data.matchEditorTheme === false && { matchEditorTheme: false }),
      pins: strings(data.pins),
      recent: strings(data.recent),
      // Legacy workspaceProfiles included every launch. Only Get writes installedProfiles.
      installedProfiles: strings(data.installedProfiles),
    };
  } catch {
    return empty;
  }
}
let session: Session = {
  page: "home",
  visit: 0,
  library: loadLibrary(),
  tabs: [],
  active: null,
  busy: null,
  getting: [],
  cancelEditorGet: new Map(),
  cancelMeetilyRepair: null,
  installFailures: new Map(),
  choosing: null,
  error: "",
  sideChat: false,
  styleWorkspace: null,
  sourceChat: false,
  proposalRevision: 0,
  panel: null,
  modsBesideChat: false,
  requestedMod: null,
  requestedDetail: null,
  pickerOpen: false,
  appPaneHidden: false,
  opening: null,
};
// A download may finish after the user switches tabs or goes back to their chats.
let selection = 0;
export function currentSelection() {
  return selection;
}
const subscribers = new Set<() => void>();
function subscribe(fn: () => void) {
  subscribers.add(fn);
  return () => {
    subscribers.delete(fn);
  };
}
if (typeof window !== "undefined") {
  window.addEventListener?.("storage", (event) => {
    if (event.key !== key && event.key !== null) return;
    session = { ...session, library: loadLibrary() };
    for (const fn of subscribers) fn();
  });
}
// Older versions counted a personal Ghostty installation as a Store copy.
// Only retire that cached receipt if the native check still describes this entry.
async function reconcileGhosttyInstall() {
  const previous = session.library.installed.ghostty;
  if (!previous || !hasAppleSilicon) return;
  const reply = await source({ action: "nativeExternalStatus", id: "ghostty" }).catch(() => null);
  const status = reply?.nativeExternal;
  if (
    status?.id !== "ghostty" ||
    !status.supported ||
    status.installed !== false ||
    session.library.installed.ghostty !== previous
  )
    return;
  const installed = { ...session.library.installed };
  delete installed.ghostty;
  patch({ library: { ...session.library, installed } });
}
void reconcileGhosttyInstall();

function snapshot() {
  return session;
}
/** Calls `listener` whenever the active editor changes or closes. */
export function subscribeActiveEditor(listener: (id: string | null) => void) {
  let previous = session.active;
  return subscribe(() => {
    if (session.active === previous) return;
    previous = session.active;
    listener(previous);
  });
}
export function subscribeEditorModLoad(id: string, listener: () => void) {
  let previous = liveTab(id);
  return subscribe(() => {
    const tab = liveTab(id);
    if (tab?.pendingMods === previous?.pendingMods && tab?.loadingMods === previous?.loadingMods)
      return;
    previous = tab;
    listener();
  });
}

export function subscribeEditorMod(id: string, mod: string, listener: (enabled: boolean) => void) {
  let previous: boolean | undefined;
  function update() {
    const enabled = appModFlags(id).includes(mod);
    if (previous === enabled) return;
    previous = enabled;
    listener(enabled);
  }
  update();
  return subscribe(update);
}
// Observe the library, not the editor lifetime. This includes uninstall,
// undo and changes from another window even when PhotoCraft is closed.
subscribeEditorMod("photocraft", runtimeMods.photoFill.id, photoFillAccess.setEnabled);

export function activeSourceChat(workspace: string) {
  return session.sideChat && session.sourceChat && session.styleWorkspace === workspace
    ? session.active
    : null;
}
export function visibleChatEditor() {
  return session.sideChat && isChatShown(session) ? session.active : null;
}
/** The mod workspace of the visible source side chat, if one is open. */
export function visibleSourceWorkspace() {
  return visibleChatEditor() && session.sourceChat ? session.styleWorkspace : null;
}
export const editorPaneHidden = () =>
  session.appPaneHidden ||
  session.pickerOpen ||
  session.panel === "mods" ||
  Boolean(
    session.panel === "chat" &&
    session.active &&
    session.proposalMessage &&
    session.proposalWorkspace,
  );
export function subscribeEditorDeparture(id: string, leave: () => void) {
  let chat = activeEditorChat();
  let active = activeEditor();
  let hidden = editorPaneHidden();
  return subscribe(() => {
    if (
      (active === id && activeEditor() !== id) ||
      (chat === id && activeEditorChat() !== id) ||
      (!hidden && editorPaneHidden())
    )
      leave();
    active = activeEditor();
    chat = activeEditorChat();
    hidden = editorPaneHidden();
  });
}
export function activeEditorChat() {
  return session.styleWorkspace ? null : visibleChatEditor();
}
export function activeCraftChat() {
  const id = visibleChatEditor();
  if (!id) return null;
  if (session.sourceChat)
    return {
      id,
      name: session.tabs.find((tab) => tab.app.id === id)?.app.name ?? id,
      source: true,
      modWorkspace: true,
    };
  if (id === excalidraw.id) return { id, name: excalidraw.name, source: !!session.styleWorkspace };
  const app = artcraftCatalog.find(
    (entry) => entry.id === (id.startsWith("photo-copy-") ? "photocraft" : id),
  );
  return app ? { id, name: app.name, source: !!session.styleWorkspace } : null;
}
export function activeEditor() {
  return session.active;
}
export function liveTab(id: string) {
  return session.tabs.find((tab) => tab.app.id === id);
}
// The browser mailbox runs its own edition, separate from Mac builds and their mods.
export function browserMailTab(tab: Tab) {
  return !!tab.url && nativeMailCraft(tab.app.id);
}

/** The open tabs, hidden ones included, whose frames reload when `appId` switches edition. */
export function editionTabs(appId: string) {
  return session.tabs.filter(
    (tab) =>
      (tab.app.id === appId && !browserMailTab(tab)) ||
      (appId === "photocraft" && tab.app.id.startsWith("photo-copy-")),
  );
}
export function useLibrary() {
  return useSyncExternalStore(subscribe, snapshot);
}
/** Tells the Mac what is installed, so a paired phone can offer to customize it. */
export function useReportInstalledApps() {
  const { installed } = useLibrary().library;
  const ids = Object.keys(installed).sort().join();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keeps the desktop process's copy of the installed apps in step with this window.
  useEffect(() => {
    if (!hasSource) return;
    void Promise.resolve(
      source({ action: "installedApps", installed: ids ? ids.split(",") : [] }),
    ).catch(() => {});
  }, [ids]);
}
function patch(next: Partial<Session>, options?: { requireSave: true }) {
  if ("active" in next || ("panel" in next && next.panel !== "mods")) next.customMods = undefined;
  // A new launcher visit supersedes a direct Open even if both use the index route.
  if ("visit" in next && session.opening && session.opening.chat === undefined) {
    selection++;
    next.opening = null;
  }
  if ("error" in next) {
    if (!next.error) {
      next.retry = undefined;
      next.errorAppId = undefined;
    }
    next.fixWithAI ??= undefined;
  }
  if ("visit" in next || "active" in next || next.pickerOpen) {
    next.setupPage = undefined;
    inlineFailureOwner++;
  } else if ("setupPage" in next && next.setupPage) {
    inlineFailureOwner++;
  }
  if ("active" in next) {
    selection++;
    next.styleWorkspace ??= null;
    next.sourceChat ??= false;
    next.composeMod = undefined;
    next.setupSubmission = undefined;
    if (!next.sourceChat) next.submitSetupDraft = undefined;
    if (next.active && next.active !== session.setupDraft?.id) next.setupDraft = undefined;
    if (session.active !== next.active) next.appPublication = undefined;
    next.pickerOpen ??= false;
    next.appPaneHidden ??= false;
    // A saved app keeps its placeholder until its own tab takes over.
    if (session.opening && next.active !== session.opening.app.id) next.opening = null;
  }
  if (next.library) {
    try {
      const value = JSON.stringify(next.library);
      localStorage.setItem(key, value);
      if (options?.requireSave && localStorage.getItem(key) !== value)
        throw new Error("Launcher preferences were not saved");
    } catch {
      if (options?.requireSave) delete next.library;
      next.error = m(msg("Could not save your app preferences on this device."));
    }
  }
  const updated = { ...session, ...next };
  if ("active" in next || (isChatShown(session) && !isChatShown(updated))) {
    updated.proposalMessage = undefined;
    updated.proposalWorkspace = undefined;
  }
  session = updated;
  for (const fn of subscribers) fn();
}
// Keep this across tab switches. Closing a listing doesn't make that version new again.
const shownListings = new Map<string, string>();
export function rememberShownListing(workspace: string, stamp: string) {
  shownListings.delete(workspace);
  shownListings.set(workspace, stamp);
  if (shownListings.size > 32) {
    const oldest = shownListings.keys().next().value;
    if (oldest !== undefined) shownListings.delete(oldest);
  }
}
export function showModListing(
  workspace: string,
  messageId?: string,
  preparedApp?: string,
  /** Set by automatic opens, which skip a version the listing has already shown. */
  automaticStamp?: string,
) {
  const ordinary = preparedApp && visibleChatEditor() === preparedApp && !session.styleWorkspace;
  if (
    (messageId !== undefined || session.proposalMessage !== undefined) &&
    (activeSourceChat(workspace) ||
      ordinary ||
      (!messageId && session.proposalWorkspace === workspace))
  ) {
    if (automaticStamp !== undefined && shownListings.get(workspace) === automaticStamp) return;
    patch({
      ...(messageId && session.panel === "mods" && session.modsBesideChat
        ? { panel: "chat" as const }
        : {}),
      proposalMessage: messageId,
      proposalWorkspace: messageId ? workspace : undefined,
      proposalRevision: session.proposalRevision + 1,
    });
  }
}
export function selectSourceMod(mod: SourceMod | null, reviewedDigest?: string) {
  if (session.active === t3App.id)
    patch({ requestedMod: mod, requestedModDigest: reviewedDigest, panel: "mods" });
}
export function setEditor(
  id: string | null,
  sideChat = false,
  workspace: string | { source: string } | null = null,
) {
  patch({
    active: id,
    requestedMod: null,
    requestedModDigest: undefined,
    sideChat,
    styleWorkspace: typeof workspace === "string" ? workspace : (workspace?.source ?? null),
    sourceChat: !!workspace && typeof workspace === "object",
    submitSetupDraft: undefined,
    ...(workspace && session.setupDraft?.id === id && { setupDraft: undefined }),
    panel: sideChat ? "chat" : null,
    error: "",
  });
}

async function restoreLocalTab(id: string, chat: boolean, hidden: boolean) {
  // Hide the previous guest before the route can associate it with this thread.
  setEditor(null);
  const requestedFrom = selection;
  try {
    const app = (await readLocalApps()).find((entry) => entry.id === id);
    if (!app || app.cliMods || requestedFrom !== selection) return;
    const tab = await loadLocalTab(app);
    if (requestedFrom !== selection) return;
    patch({ tabs: [...session.tabs, tab] });
    restoreEditorTabInternal(id, chat, hidden, false);
  } catch {
    if (requestedFrom === selection)
      patch({ error: m(msg("Could not open this app. Try again.")) });
  }
}

let pendingRestore: { id: string; selection: number; chat: boolean; hidden: boolean } | undefined;

export function restoreEditorTab(id: string, chat: boolean, hidden = false) {
  return restoreEditorTabInternal(id, chat, hidden, true);
}

function restoreEditorTabInternal(
  id: string,
  chat: boolean,
  hidden: boolean,
  allowFocusRequest: boolean,
) {
  if (allowFocusRequest && !hidden && !chat) requestGuestFrameFocus(id);
  if (!session.tabs.some((tab) => tab.app.id === id)) {
    if (id.startsWith("local:")) return restoreLocalTab(id, chat, hidden);
    // Recents can share a guest. Keep the same open valid while its requested layout changes.
    if (pendingRestore?.id !== id || pendingRestore.selection !== selection) setEditor(null);
    const app = editors.find((entry) => entry.id === id);
    if (!app || !session.library.installed[id]) return;
    if (isExternalNativeApp(app)) {
      // Restoring a conversation must never activate a different macOS window.
      const { version } = session.library.installed[id];
      patch({ tabs: [...session.tabs, { app, url: "", version }] });
      setEditor(id, true);
      if (!chat && !hidden) toggleEditorChat();
      if (hidden) setAppPaneHidden(true);
      return;
    }
    const opening = pendingRestore;
    pendingRestore = { id, selection, chat, hidden };
    // Show the saved layout now so the chat never fills the window while the app starts.
    if (!hidden) patch({ opening: { app, chat } });
    if (opening) return;

    const requestedFrom = selection;
    void acquire(app, "open").then(() => {
      const latest = pendingRestore;
      pendingRestore = undefined;
      const settled = () => {
        if (session.opening?.app.id === id) patch({ opening: null });
      };
      if (!latest) return settled();
      if (latest.selection === requestedFrom) {
        if (session.active !== id || !session.tabs.some((tab) => tab.app.id === id))
          return settled();
      } else {
        // A different selection cancelled this open. Only retry the still-current Recent.
        if (latest.selection !== selection) return settled();
      }
      restoreEditorTabInternal(latest.id, latest.chat, latest.hidden, false);
    });
    return;
  }
  if (
    chat &&
    !hidden &&
    session.active === id &&
    session.panel === "mods" &&
    !session.styleWorkspace
  ) {
    revealEditorChat();
    return;
  }
  // A Store launch can open its review before the scratch draft finishes routing.
  if (!chat && session.active === id && !session.sideChat && session.panel === "mods") {
    patch({ sideChat: true });
    return;
  }
  setEditor(id, true);
  if (hidden) setAppPaneHidden(true);
  else if (!chat) toggleEditorChat();
  if (session.opening) patch({ opening: null });
}
export async function openEditorMods(app: ArtcraftApp, intent?: "compose", router?: AnyRouter) {
  if (!isAppInstalled(app.id) && !liveTab(app.id) && canGet(app)) {
    if (appBusy(app.id)) return;
    const location = router?.state.location;
    const current = () => router?.state.location === location;
    const { startAppInstall } = await import("./installChat");
    if (!current() || appBusy(app.id)) return;
    const install = startAppInstall(app.id, current, { router });
    if ((await acquire(app, { current, install })) || !install.current()) return;
  } else await acquire(app, "open");
  if (session.active !== app.id) return;
  patch(intent === "compose" ? { panel: null, composeMod: "requested" } : { panel: "mods" });
}
export function submitSetupDraft(app: string, workspace: string, id: DraftId) {
  if (activeSourceChat(workspace) === app && visibleChatEditor() === app)
    patch({ submitSetupDraft: id });
}
export function takeSetupSend(id: DraftId) {
  if (session.submitSetupDraft !== id) return false;
  patch({ submitSetupDraft: undefined });
  return true;
}
// Content lives in the regular composer store. Only retain the active setup step here.
export function saveSetupDraft(id: string, hasContent: boolean) {
  if (hasContent) patch({ setupDraft: { id } });
  else if (session.setupDraft?.id === id) patch({ setupDraft: undefined });
}
export function requestModIdea(
  id: string,
  setupSubmission: import("./useSourceChat").SetupSubmission,
) {
  if (session.active !== id) return;
  patch({ composeMod: "requested", setupSubmission });
}
export function takeModRequest(id: string) {
  if (session.active !== id || session.composeMod !== "requested") return;
  const requestedFrom = selection;
  patch({ composeMod: "preparing" });
  return () => {
    if (selection === requestedFrom)
      patch({ composeMod: undefined, setupSubmission: undefined, panel: "mods" });
  };
}
/** Whether the chat column is showing, alone or beside the Mods drawer. */
export function isChatShown(state: Pick<Session, "panel" | "modsBesideChat">) {
  return state.panel === "chat" || (state.panel === "mods" && state.modsBesideChat);
}
/** Opens the Mods drawer if it is closed, keeping the chat as toggleDrawer does. */
export function showModsDrawer() {
  if (session.panel !== "mods") toggleDrawer();
  else if (session.pickerOpen || session.customMods)
    patch({ pickerOpen: false, customMods: undefined });
}
export function showCustomMods() {
  patch({
    panel: "mods",
    customMods: true,
    modsBesideChat: isChatShown(session),
    pickerOpen: false,
  });
}
export function toggleDrawer() {
  if (session.panel === "mods") {
    patch({ panel: isChatShown(session) ? "chat" : null, modsBesideChat: false });
    return;
  }
  // The conversation and its draft stay in view at every width.
  patch({ panel: "mods", modsBesideChat: isChatShown(session), pickerOpen: false });
}
export function openDrawingChat() {
  if (session.active !== excalidraw.id || session.appPaneHidden) return;
  // Keep an existing canvas conversation, but never direct a drawing request to a source checkout.
  if (!session.sideChat || session.styleWorkspace) {
    setEditor(excalidraw.id, true);
    dispatchMenuAction("chat.new");
    return;
  }
  if (session.panel !== "chat") toggleEditorChat();
  focusComposerOnceVisible(() => activeEditorChat() === excalidraw.id);
}
/** Reveal the existing conversation without changing the active editor, document or workspace. */
export function revealEditorChat() {
  if (!session.active) return;
  // An open Mods drawer stays open beside the chat.
  patch(
    session.panel === "mods"
      ? { sideChat: true, modsBesideChat: true, appPaneHidden: false }
      : { sideChat: true, panel: "chat", appPaneHidden: false },
  );
}
export function toggleEditorChat() {
  // Closing the chat must never leave the window with no pane at all.
  if (!session.sideChat || session.appPaneHidden) return;
  selection++;
  // Opening the chat keeps an open Mods drawer, and closing it leaves the drawer.
  if (session.panel === "mods") patch({ modsBesideChat: !session.modsBesideChat });
  else patch({ panel: session.panel === "chat" ? null : "chat" });
}
export function setAppPaneHidden(hidden: boolean) {
  if (session.appPaneHidden === hidden) return;
  selection++;
  // The chat fills the window while the app pane is hidden.
  patch({ appPaneHidden: hidden, ...(hidden && session.sideChat ? { panel: "chat" } : {}) });
}
// Setup is a view of a Get. Leaving it never cancels the underlying request.
export function showSetupPage(app: ArtcraftApp) {
  const page = { app };
  patch({ setupPage: page });
  return (
    actions?: { retry?: () => void; resume?: () => void; failureMessage?: string } | (() => void),
  ) => {
    if (session.setupPage !== page) return;
    const next = typeof actions === "function" ? { resume: actions } : actions;
    patch({
      setupPage:
        next?.retry || next?.resume
          ? {
              app,
              ...(next.retry && { retry: next.retry }),
              ...(next.resume && { resume: next.resume }),
              ...(next.failureMessage && { failureMessage: next.failureMessage }),
            }
          : undefined,
    });
  };
}
export function dismissSetupPage() {
  selection++;
  patch({ setupPage: undefined });
}
export function selectLauncherPage(page: LauncherPage) {
  patch({ page, visit: session.visit + 1, error: "", pickerOpen: false, requestedDetail: null });
}
// The Store opens on this app's page. Navigating to the launcher index shows it.
export function requestStoreDetail(id: StoreRequest) {
  patch({
    page: "store",
    visit: session.visit + 1,
    error: "",
    pickerOpen: false,
    requestedDetail: id,
  });
}
export function clearRequestedDetail() {
  if (session.requestedDetail !== null) patch({ requestedDetail: null });
}
export function setPickerOpen(open: boolean) {
  if (session.pickerOpen === open) return;
  selection++;
  patch({ pickerOpen: open });
}
let inlineFailureOwner = 0;

/**
 * Binds an inline Get's failure to its app. The latest active Get owns the top Store banner, while
 * any other app's failure stays recorded on that app so it shows on its card or page with its own
 * Try again even if the banner belongs to another app or is later dismissed/installed.
 */
export function reserveInstallFailure(appId: string) {
  const token = ++inlineFailureOwner;
  clearInstallFailure(appId);
  return (name: string, retry: () => void, fixWithAI?: () => void, message?: string) => {
    const resolved =
      message ??
      (fixWithAI
        ? m(msg`Could not install ${{ name }}. Try again.`)
        : m(msg`Could not download ${{ name }}`));
    const nextFailures = new Map(session.installFailures);
    nextFailures.set(appId, { appId, name, message: resolved, retry, fixWithAI });
    const ownsBanner =
      inlineFailureOwner === token || !session.error || session.errorAppId === appId;
    patch({
      installFailures: nextFailures,
      ...(ownsBanner && {
        error: resolved,
        errorAppId: appId,
        retry,
        fixWithAI,
      }),
    });
  };
}

export function clearInstallFailure(appId: string) {
  const hadFailure = session.installFailures.has(appId);
  const ownsBanner = session.errorAppId === appId;
  if (!hadFailure && !ownsBanner) return;
  let nextFailures: ReadonlyMap<string, InstallFailure> | undefined;
  if (hadFailure) {
    const copy = new Map(session.installFailures);
    copy.delete(appId);
    nextFailures = copy;
  }
  patch({
    ...(nextFailures && { installFailures: nextFailures }),
    ...(ownsBanner && { error: "", errorAppId: undefined }),
  });
}

export function showInstallFailure(
  name: string,
  retry: () => void,
  fixWithAI?: () => void,
  message?: string,
) {
  patch({
    error:
      message ??
      (fixWithAI
        ? m(msg`Could not install ${{ name }}. Try again.`)
        : m(msg`Could not download ${{ name }}`)),
    errorAppId: undefined,
    retry,
    fixWithAI,
  });
}
export function clearError() {
  const appId = session.errorAppId;
  if (appId && session.installFailures.has(appId)) {
    const nextFailures = new Map(session.installFailures);
    nextFailures.delete(appId);
    patch({ error: "", errorAppId: undefined, installFailures: nextFailures });
    return;
  }
  patch({ error: "", errorAppId: undefined });
}
// Closing the tab is immediate, but disposal of the guest view is asynchronous.
// A rapid Open must finish that disposal before entering the host again.
let closingT3: Promise<void> | undefined;
// Counts closes per app, so a tab reopened under the same id is never taken for the one before it.
const closes = new Map<string, number>();
export function tabGeneration(id: string) {
  return closes.get(id) ?? 0;
}
export function closeEditor(id: string, error = "", options?: { readonly skipSource?: boolean }) {
  closes.set(id, tabGeneration(id) + 1);
  const closing = session.tabs.find((t) => t.app.id === id);
  if (isAppTab(id) && !options?.skipSource)
    void source({ action: "close", id, force: true }).catch(() => {});
  if (id.startsWith("local:") && closing?.crossOriginIsolated) {
    void source({ action: "localViewClose", id: id.slice("local:".length) }).catch(() => {});
  }
  if (id === t3App.id && !closingT3) {
    closingT3 = source({ action: "close" })
      .then(
        () => {
          window.dispatchEvent(new Event("launcher-source-updated"));
        },
        () => {},
      )
      .finally(() => {
        closingT3 = undefined;
      });
  }
  patch({
    tabs: session.tabs.filter((t) => t.app.id !== id),
    ...(session.setupDraft?.id === id && { setupDraft: undefined }),
    ...(session.active === id ? { active: null, sideChat: false, panel: null, error } : {}),
  });
  const app = closing?.photo ? editors.find((entry) => entry.id === "photocraft") : closing?.app;
  if (app?.web && !error && !packageTab(session.tabs, app.id))
    void schedulePackageUpdate(app).catch(() => {});
}

export async function closeAppTab(
  id: string,
  options?: { readonly force?: boolean; readonly reload?: boolean },
): Promise<boolean> {
  if (hasSource && isAppTab(id)) {
    const reply = await source({
      action: "close",
      id,
      ...(options?.force && { force: true }),
      ...(options?.reload && { reload: true }),
    }).catch(() => undefined);
    if (reply?.closed !== true) return false;
    closeEditor(id, "", { skipSource: true });
    return true;
  }
  closeEditor(id);
  return true;
}
export async function createNewApp(chat: (workspace: string, prompt: string) => Promise<DraftId>) {
  const current = session.newApp;
  if (session.busy || current?.tag === "Creating" || current?.tag === "Opening") return;
  let app;
  if (current?.tag === "OpenFailed" || current?.tag === "Created") {
    app = current;
  } else {
    patch({ newApp: { tag: "Creating" } });
    try {
      const { id, workspace } = await source({ action: "create" });
      if (!id || !workspace) throw new Error("Missing local app.");
      app = { tag: "Created", id, workspace } as const;
      patch({ newApp: app });
    } catch {
      patch({ newApp: { tag: "CreateFailed" } });
      return;
    }
  }
  const { id, workspace } = app;
  patch({ newApp: { tag: "Opening", id, workspace } });
  try {
    const draft = await chat(workspace, "");
    startLocalApp(id, draft);
    patch({ newApp: { tag: "Open", id } });
  } catch {
    patch({ newApp: { tag: "OpenFailed", id, workspace } });
  }
}

export function startLocalApp(id: string, buildDraft?: DraftId, name?: string) {
  const app = localApp(id, name?.trim() || m(msg("New app")), false);
  mountLocalTab({ app, url: "", version: "", buildDraft });
}

async function persistBuildThread(id: string, buildThread: string) {
  const persist = () => source({ action: "localStartBuild", id, buildThread });
  await persist().catch(persist);
}

export async function startImportedApp(
  id: string,
  name: string | undefined,
  thread: string,
  signal?: AbortSignal,
) {
  // A lost reply need not mean a failed write. Verification may also have
  // published a preview before there was an editor to receive the event.
  await persistBuildThread(id, thread).catch(() => undefined);
  const stored = await source({ action: "localDraftState", id });
  if (signal?.aborted) return;
  const app = localApp(id, name?.trim() || m(msg("New app")), false);
  app.githubImport = true;
  if (stored.buildThread) app.buildThread = stored.buildThread;
  if (stored.reviewedUrl) app.hasPreview = true;
  const tab = await loadLocalTab(app);
  if (!signal?.aborted) mountLocalTab(tab);
}

function mountLocalTab(tab: Tab) {
  patch({
    tabs: [...session.tabs, tab],
    active: tab.app.id,
    sideChat: true,
    requestedMod: null,
    requestedModDigest: undefined,
    panel: "chat",
    error: "",
  });
}

// Consume the pending reveal once. Showing the pane later is a user action.
export function revealBuiltApp(id: string, buildThread: string) {
  if (
    session.active !== id ||
    session.appPaneHidden ||
    session.panel !== "chat" ||
    session.pickerOpen
  )
    return false;
  const tab = session.tabs.find((item) => item.app.id === id);
  if (tab?.buildThread !== buildThread) return false;
  patch({
    tabs: session.tabs.map((item) =>
      item === tab ? { ...item, buildDraft: undefined, buildThread: undefined } : item,
    ),
  });
  return true;
}

export interface LocalAppEdition {
  readonly url: string;
  readonly crossOriginIsolated: boolean;
  readonly downloads: boolean;
}

export async function localAppEdition(
  action: "localOpen" | "localPreview" | "localOpenPreview",
  id: string,
): Promise<LocalAppEdition> {
  const reply = await source({ action, id });
  if (!reply.url) throw new Error("Missing local app URL");
  return {
    url: reply.url,
    crossOriginIsolated: reply.crossOriginIsolated === true,
    downloads: reply.downloads === true,
  };
}

export type StagedLocalPreview = {
  readonly id: string;
  readonly url: string;
  readonly crossOriginIsolated: boolean;
  readonly downloads?: boolean;
};

const stagedLocalPreviewListeners = new Set<(preview: StagedLocalPreview) => void>();

export function stageVerifiedLocalPreview(preview: StagedLocalPreview) {
  for (const listener of stagedLocalPreviewListeners) listener(preview);
}

export function subscribeVerifiedLocalPreview(
  id: string,
  listener: (preview: StagedLocalPreview) => void,
) {
  const wrapped = (preview: StagedLocalPreview) => {
    if (preview.id === id) listener(preview);
  };
  stagedLocalPreviewListeners.add(wrapped);
  return () => {
    stagedLocalPreviewListeners.delete(wrapped);
  };
}

// Electron keeps the error message but drops CommunityAppsError.code.
export function isBlockedLocalApp(error: unknown) {
  return formatLauncherError(error, "").endsWith(
    "This app revision was blocked and can’t be installed.",
  );
}

async function loadLocalTab(app: LocalApp): Promise<Tab> {
  const tab = { app, url: "", version: "" };
  try {
    if (!app.saved && !app.hasPreview) {
      if (app.githubImport) await source({ action: "localCheckImport", id: app.localId });
      return { ...tab, buildThread: app.buildThread };
    }
    const edition = await localAppEdition(
      app.saved ? "localOpen" : "localOpenPreview",
      app.localId,
    );
    return { ...tab, ...edition };
  } catch (error) {
    if (!app.saved && app.hasPreview) {
      // Keep in another window retires the preview while My Apps still lists it.
      const current = (await readLocalApps()).find((item) => item.id === app.id);
      if (current?.saved) return loadLocalTab(current);
    }
    if (isBlockedLocalApp(error)) {
      const blockedApp: LocalApp = { ...app, blocked: true };
      return { ...tab, app: blockedApp };
    }
    if (!app.saved) throw error;
    const { workspace } = await source({ action: "localWorkspace", id: app.localId });
    if (!workspace) throw error;
    return tab;
  }
}

export function canPublishApp(app: LocalApp) {
  return app.saved && !app.cliMods && !app.isPrivate;
}

export function reviewAppListing(id: string, digest: string) {
  if (visibleChatEditor() === id) patch({ appPublication: { digest } });
}

export function takeAppPublication(id: string) {
  if (session.active !== id || !session.appPublication) return;
  const intent = session.appPublication;
  patch({ appPublication: undefined });
  return intent;
}

export async function openLocalApp(app: LocalApp, publish = false) {
  if (session.busy) return;
  if (app.cliMods) {
    patch({ busy: app.id, error: "" });
    try {
      const result = await source({ action: "cliOpen", id: app.localId });
      if (result.opened) recordLaunch(app.id, "an-mod");
      patch({ busy: null });
      return result.opened;
    } catch (error) {
      patch({
        busy: null,
        error: formatLauncherError(error, m(msg("Could not open this app. Try again."))),
      });
    }
    return;
  }
  // A direct open supersedes a pending Recent lookup before its URL is ready.
  const requestedFrom = ++selection;
  const mounted = liveTab(app.id);
  if (!mounted) {
    patch({ busy: app.id, error: "" });
    try {
      // Without a preview there is no open request to detect Keep or removal in another window.
      const current =
        !app.saved && !app.hasPreview
          ? (await readLocalApps()).find((item) => item.id === app.id)
          : app;
      if (!current || requestedFrom !== selection) return patch({ busy: null });
      const tab = await loadLocalTab(current);
      if (requestedFrom !== selection) return patch({ busy: null });
      patch({ busy: null, tabs: [...session.tabs, tab] });
    } catch (error) {
      trackDesktopEvent("desktop.app.open_failed", {
        appId: app.id,
        appKind: "local",
        errorCategory: classifyErrorCategory(error),
      });
      patch({ busy: null, error: m(msg("Could not open this app. Try again.")) });
      return;
    }
  }
  if (
    mounted &&
    !app.saved &&
    isLocalApp(mounted.app) &&
    !mounted.app.saved &&
    (mounted.app.name !== app.name || mounted.app.hasPreview !== app.hasPreview)
  )
    updateLocalApp(app, mounted.url);
  recordLaunch(app.id, "local");
  setEditor(app.id);
  if (publish && canPublishApp(app)) patch({ appPublication: "prepare" });
}

export async function attachBuildThread(app: LocalApp, buildThread: string) {
  await persistBuildThread(app.localId, buildThread);
  if (liveTab(app.id)?.app !== app) return;
  patch({
    tabs: session.tabs.map((tab) =>
      tab.app === app ? { ...tab, app: { ...app, buildThread }, buildThread } : tab,
    ),
  });
}

export function updateLocalApp(
  app: LocalApp,
  url: string,
  capabilities?: { crossOriginIsolated?: boolean; downloads?: boolean },
) {
  patch({
    tabs: session.tabs.map((t) =>
      t.app.id === app.id
        ? {
            ...t,
            app,
            url,
            ...(capabilities
              ? {
                  crossOriginIsolated: capabilities.crossOriginIsolated,
                  downloads: capabilities.downloads,
                }
              : {}),
          }
        : t,
    ),
  });
}

export function forgetLocalApp(app: LocalApp) {
  trackDesktopEvent("desktop.app.removed", { appId: app.id, appKind: "local" });
  const wasEditing = session.active === app.id && session.sideChat;
  closeEditor(app.id);
  const library = session.library;
  patch({
    library: {
      ...library,
      recent: library.recent.filter((id) => id !== app.id),
      pins: library.pins.filter((id) => id !== app.id),
    },
  });
  return wasEditing;
}

function appKindFor(id: string): string {
  if (id === t3App.id) return "t3";
  if (isAppTab(id)) return "app_tab";
  if (isExternalNativeApp({ id })) return "native";
  const catalogApp = artcraftCatalog.find((entry) => entry.id === id);
  if (!catalogApp) return "local";
  if (isNativeApp(catalogApp)) return "native";
  if (canOpenSourceEdition(catalogApp)) return "source";
  if (catalogApp.web) return "web";
  return "other";
}

/** Call once, after the host confirmed the removal. Failed and cancelled removals send nothing. */
function trackAppRemoved(id: string | undefined, kind = appKindFor(id ?? "")) {
  trackDesktopEvent("desktop.app.removed", {
    ...(id ? { appId: id } : {}),
    appKind: kind,
    outcome: "succeeded",
  });
}

export function recordLaunch(
  app: string | { readonly profileId: string },
  sourceKind = "launcher",
) {
  const id = typeof app === "string" ? app : app.profileId;
  if (typeof app === "string" && !id.startsWith("local:")) {
    void runtime?.appOpened?.(id).catch(() => {});
  }
  markStoreStep("app-opened");
  trackDesktopEvent("desktop.app.opened", {
    appId: id,
    appKind: appKindFor(id),
    source: sourceKind,
  });
  const library = session.library;
  patch({
    library: {
      ...library,
      recent: [id, ...library.recent.filter((v) => v !== id)].slice(0, 16),
    },
  });
}
export function togglePin(id: string) {
  const library = session.library;
  const pinned = !library.pins.includes(id);
  trackDesktopEvent("desktop.app.pinned", {
    appId: id,
    appKind: appKindFor(id),
    pinned,
  });
  patch({
    library: {
      ...library,
      pins: pinned ? [id, ...library.pins] : library.pins.filter((v) => v !== id),
    },
  });
}
// The installer talks to the built-in Labs workspace. A connected app can share its name.
export function isWorkspaceApp(app: ShellAppEntry) {
  return (
    app.workspaceId === LABS_WORKSPACE_ID &&
    app.catalogId &&
    app.url === `${LABS_ORIGIN}/${app.catalogId}`
  );
}

export function isLauncherApp(app: ShellAppEntry) {
  return (
    app.appId !== "browser" &&
    !(app.workspaceId === LABS_WORKSPACE_ID && app.catalogId === "dispatch") &&
    !isDesktopHostId(app.appId) &&
    !isDesktopHostId(app.catalogId)
  );
}

export function isWorkspaceInstalled(app: { readonly profileId: string }) {
  return session.library.installedProfiles.includes(app.profileId);
}
export function setWorkspaceInstalled(
  app: { readonly profileId: string } | ShellAppEntry,
  installed: boolean,
) {
  const { profileId } = app;
  const library = session.library;
  if (isWorkspaceInstalled({ profileId }) === installed) return true;
  const withoutApp = (ids: string[]) => ids.filter((id) => id !== profileId);
  const next = installed
    ? { ...library, installedProfiles: [...library.installedProfiles, profileId] }
    : {
        ...library,
        installedProfiles: withoutApp(library.installedProfiles),
        pins: withoutApp(library.pins),
        recent: withoutApp(library.recent),
      };
  patch({ library: next, error: "" }, { requireSave: true });
  if (session.library !== next) return false;
  // Only the bundled catalog ID is sent; a connected app's own name or path never is.
  if (!installed) {
    trackAppRemoved(
      "catalogId" in app && isWorkspaceApp(app) ? app.catalogId : undefined,
      "workspace",
    );
  }
  return true;
}
export function preferences(id: string, change: Partial<Pick<Install, "mods" | "schedule">>) {
  const library = session.library,
    prev = library.installed[id];
  if (prev)
    patch(
      {
        library: { ...library, installed: { ...library.installed, [id]: { ...prev, ...change } } },
      },
      { requireSave: true },
    );
  if (prev && change.schedule && change.schedule !== prev.schedule) writeScheduledAttempt(id);
  if (prev && change.mods) globalThis.window?.dispatchEvent?.(new Event("launcher-mods-changed"));
}
/** The app's runtime mod flags, as subscribeEditorMod reads them. */
export function appModFlags(id: string): readonly string[] {
  const flags = session.library.installed[id]?.mods ?? defaultMods(id);
  if (
    id !== "t3" &&
    runtimeMods.theme.supports(id) &&
    session.library.matchEditorTheme === false &&
    editorTheme(flags) === "default"
  )
    return [...flags, runtimeMods.theme.id];
  return flags;
}

export function personalLinkKey(id: string) {
  return "launcher.personal." + id;
}
export function installedModFlags(id: string) {
  return session.library.installed[id]?.mods ?? defaultMods(id);
}

export function setEditorThemeDefault(matchEditorTheme: boolean) {
  patch({ library: { ...session.library, matchEditorTheme } }, { requireSave: true });
}

export function setEditorTheme(id: string, theme: EditorTheme) {
  const installed = session.library.installed[id];
  if (installed && id !== "t3" && runtimeMods.theme.supports(id))
    preferences(id, { mods: withEditorTheme(installed.mods, theme) });
}

export function editorMatchesTheme(id: string) {
  return runtimeModEnabled(runtimeMods.theme, appModFlags(id));
}
export function isAppInstalled(id: string) {
  return !!session.library.installed[id];
}
export function toggleMod(id: string, mod: string, enabled: boolean) {
  const mods = session.library.installed[id]?.mods ?? [];
  trackDesktopEvent("desktop.mod.toggled", {
    appId: id,
    modId: mod,
    modKind: "app_mod",
    action: enabled ? "enable" : "disable",
  });
  if (mod === runtimeMods.theme.id && id !== "t3") {
    setEditorTheme(
      id,
      enabled ? "own" : session.library.matchEditorTheme === false ? "match" : "default",
    );
    return;
  }
  preferences(id, { mods: enabled ? [...new Set([...mods, mod])] : mods.filter((v) => v !== mod) });
}
function withInstall(id: string, version: string, checkedAt: number) {
  const library = session.library;
  const latest = library.installed[id];
  const saved: Install = {
    version,
    checkedAt,
    schedule: latest?.schedule ?? "weekly",
    mods: latest?.mods ?? defaultMods(id),
  };
  return { ...library, installed: { ...library.installed, [id]: saved } };
}

// The pinned web download runs in the shell process and reports nothing of its own.
function downloading<T>(id: string, work: Promise<T>) {
  setGetStage(id, "downloading");
  return work;
}

function rememberInstall(app: ArtcraftApp, result: Edition) {
  clearInstallFailure(app.id);
  // A mod can join an ordinary Get. Both paths need a saved parent before enabling it.
  patch({ library: withInstall(app.id, result.version, result.checkedAt) }, { requireSave: true });
}

// A mod can finish installing its app while a different app is opening.
export function rememberNativeInstall(id: string, version: string) {
  clearInstallFailure(id);
  patch({ library: withInstall(id, version, Date.now()) }, { requireSave: true });
}

function openTab(app: ArtcraftApp, result: Edition, openingJobs?: ReadonlySet<string>) {
  recordLaunch(app.id);
  patch({
    tabs: [
      ...session.tabs,
      { app, url: result.url, version: result.version, ...(openingJobs?.size && { openingJobs }) },
    ],
    active: app.id,
    requestedMod: null,
    requestedModDigest: undefined,
    panel: session.setupDraft?.id === app.id && !isExternalNativeApp(app) ? "mods" : null,
    modsBesideChat: false,
    sideChat: false,
  });
}

export const subscribePhoneEdits = (router: AnyRouter) =>
  runtime?.onPhoneEdit?.(async (request) => {
    const { startPhoneEdit } = await import("./phoneEdit");
    return startPhoneEdit(router, request);
  });

export function subscribeLauncherControl(
  visible: (command: LauncherControl) => boolean,
  workspaceNotes?: (
    environmentId: string,
  ) => Omit<Extract<LauncherResult, { status: "workspace" }>, "status"> | undefined,
) {
  let previous:
    | {
        target: string;
        tab: Tab;
        install: Install;
        selection: number;
        editionId: string;
        generation: number;
        environmentId: string;
        undo: string[] | undefined;
        themeDefault: boolean | undefined;
      }
    | undefined;
  return runtime?.onControl?.((command) => {
    if (command.action === "workspaceNotes") {
      const current =
        command.expires > Date.now() && visible(command) && workspaceNotes?.(command.environmentId);
      return current && (command.appId === "notes" || command.appId === current.appId)
        ? { status: "workspace", ...current }
        : { status: "stale_target" };
    }
    const { appId, version, editionId, action, generation, environmentId } = command;
    const app = artcraftCatalog.find((entry) => entry.id === appId);
    const tab = session.tabs.find((entry) => entry.app.id === appId);
    const url = window.location.protocol + "//" + appId + ".artcraft.invalid/";
    if (
      !app?.web ||
      session.busy ||
      session.getting.includes(appId) ||
      !visible(command) ||
      command.expires <= Date.now() ||
      (tab && (tab.version !== version || tab.url !== url || tab.pendingMods?.size))
    )
      return { status: "stale_target" };
    if (action === "open") {
      if (tab) {
        if (!generation) return { status: "stale_target" };
        recordLaunch(appId);
        setEditor(appId);
      } else {
        const installed = { url, version, checkedAt: command.checkedAt };
        rememberInstall(app, installed);
        openTab(app, installed);
      }
      return { status: "opened" };
    }
    const install = session.library.installed[appId];
    if (
      !tab ||
      !install ||
      session.active !== appId ||
      install.version !== version ||
      !canMatchTheme(tab)
    )
      return { status: "unavailable" };
    if (
      previous?.tab !== tab ||
      previous.install !== install ||
      previous.themeDefault !== session.library.matchEditorTheme ||
      previous.selection !== selection ||
      previous.editionId !== editionId ||
      previous.generation !== generation ||
      previous.environmentId !== environmentId
    )
      previous = undefined;
    const matches = editorMatchesTheme(appId);
    if (action !== "inspect") {
      if (!previous || command.target !== previous.target) return { status: "stale_target" };
      const next = action === "undo" ? previous.undo && !matches : command.enabled;
      if (typeof next !== "boolean" || next === matches) return { status: "stale_target" };
      if (action === "undo" && previous.undo) preferences(appId, { mods: previous.undo });
      else toggleMod(appId, "independent-theme", !next);
      const saved = session.library.installed[appId];
      if (!saved || editorMatchesTheme(appId) !== next) {
        previous = { ...previous, target: randomUUID() };
        return { status: "save_failed" };
      }
      previous = {
        target: randomUUID(),
        tab,
        install: saved,
        selection,
        editionId,
        generation,
        environmentId,
        themeDefault: session.library.matchEditorTheme,
        undo: action === "undo" ? undefined : install.mods,
      };
    }
    previous ??= {
      target: randomUUID(),
      tab,
      install,
      selection,
      editionId,
      generation,
      environmentId,
      themeDefault: session.library.matchEditorTheme,
      undo: undefined,
    };
    return {
      status: "ok",
      target: previous.target,
      canUndo: previous.undo !== undefined,
      matchTheme: editorMatchesTheme(appId),
    };
  });
}

// An optional mod can be picked before its app finishes opening. Share the
// verified setup result without waiting for dismissal of the optional screen.
const openingForMods = new Map<string, { promise: Promise<boolean>; jobs: Set<string> }>();
const prerequisiteErrors = new Map<string, string>();

export function consumePrerequisiteError(appId: string): string | undefined {
  const reason = prerequisiteErrors.get(appId);
  prerequisiteErrors.delete(appId);
  return reason;
}

export async function syncInstalledSourceApp(appId: string): Promise<void> {
  if (session.library.installed[appId]) return;
  const app = editors.find((candidate) => candidate.id === appId);
  if (!app || !canOpenSourceEdition(app)) return;
  const status = await source({ action: "editorStatus", id: appId }).catch(() => null);
  if (!status?.editionUrl) return;
  rememberInstall(app, {
    url: status.editionUrl,
    version: status.activeVersion ?? status.version ?? "web",
    checkedAt: Date.now(),
  });
}

// Only the optional choices made during this acquisition belong to its first chat.
export function pendingAppSetup(appId: string, jobId?: string) {
  const opening = openingForMods.get(appId);
  if (jobId) opening?.jobs.add(jobId);
  return opening?.promise;
}

// Cancel only this mod's wait. The Store and other selections still need the same download.
export async function waitForAppSetup(opening: Promise<boolean>, signal: AbortSignal) {
  if (signal.aborted) return false;
  const cancelled = Promise.withResolvers<false>();
  const stop = () => cancelled.resolve(false);
  signal.addEventListener("abort", stop, { once: true });
  try {
    return (await Promise.race([opening, cancelled.promise])) && !signal.aborted;
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

// The Store holds the exact mod selection. Preparing its prerequisite never
// switches tabs, even if the original Store view unmounts during the download.
export async function acquireForMod(
  app: ArtcraftApp,
  signal: AbortSignal,
  tool?: { authorized: true },
): Promise<boolean> {
  if (signal.aborted || !canLaunch(app)) return false;
  if (app.id === "worldmonitor" || (app.id === "drawdb" && !usesLocalWeb(app.id))) return true;
  const previous = session.library.installed[app.id];
  if (previous) {
    if (!isExternalNativeApp(app)) return true;
    // A native app can be removed outside the launcher. A saved mod flag is not a receipt.
    const status = await source({ action: "nativeExternalStatus", id: app.id });
    if (signal.aborted) return false;
    if (status.nativeExternal?.id === app.id && status.nativeExternal.installed) return true;
  }
  const opening = pendingAppSetup(app.id);
  if (opening) return waitForAppSetup(opening, signal);
  if (appBusy(app.id)) {
    await new Promise<void>((resolve) => {
      const done = () => {
        off();
        signal.removeEventListener("abort", done);
        resolve();
      };
      const off = subscribe(() => {
        if (!appBusy(app.id)) done();
      });
      signal.addEventListener("abort", done, { once: true });
    });
    return acquireForMod(app, signal, tool);
  }
  if (!tool) {
    const { startAppInstall } = await import("./installChat");
    if (signal.aborted) return false;
    const install = startAppInstall(app.id, () => false);
    signal.addEventListener("abort", install.cancel, { once: true });
    try {
      return await runStoreInstall(
        app.id,
        install,
        (visible) => acquireCatalogApp(app, "get", visible, install.signal),
        () => isAppInstalled(app.id),
      );
    } finally {
      signal.removeEventListener("abort", install.cancel);
    }
  }
  prerequisiteErrors.delete(app.id);
  const action = app.url && canOpenSourceEdition(app) ? "open" : "get";
  await acquire(app, action, undefined, false, undefined, signal);
  if (signal.aborted) return false;
  if (session.library.installed[app.id] && session.library.installed[app.id] !== previous)
    return true;
  // Source-only apps without a published stock archive defer their first build to
  // ReviewedInstaller so mod Get runs one checksum-pinned build with no modal prompt.
  return !app.web && !app.url && canOpenSourceEdition(app) && !prerequisiteErrors.has(app.id);
}

function prepareGuest(app: ArtcraftApp, signal: AbortSignal) {
  return cancellableGet(
    {
      action: "open",
      background: true,
      ...(app.id !== t3App.id && { id: app.id }),
    },
    signal,
  );
}

// The host owns the inactivity deadline only while this exact Get is in flight.
const nativeTransfers = new WeakSet<AbortSignal>();
export function nativeTransferActive(signal: AbortSignal) {
  return !signal.aborted && nativeTransfers.has(signal);
}

export async function cancellableGet(request: Parameters<typeof source>[0], signal?: AbortSignal) {
  const requestId = randomUUID();
  let drain: Promise<unknown> | undefined;
  const cancel = () => {
    drain = source({ action: "cancelOpen", requestId }).catch(() => undefined);
  };
  signal?.throwIfAborted();
  signal?.addEventListener("abort", cancel, { once: true });
  const transfer = request.action === "nativeExternalInstall" && signal;
  if (transfer) nativeTransfers.add(transfer);
  try {
    return await source({ ...request, requestId });
  } finally {
    if (transfer) nativeTransfers.delete(transfer);
    signal?.removeEventListener("abort", cancel);
    await drain;
  }
}

let captureStore: ((appId: string) => () => void) | undefined;
export function onStoreOpen(capture: (appId: string) => () => void) {
  captureStore = capture;
  return () => {
    if (captureStore === capture) captureStore = undefined;
  };
}

const changingPackages = new Set<string>();
function appBusy(id: string) {
  return changingPackages.has(id) || session.busy === id || session.getting.includes(id);
}

async function dockIcon(id: string) {
  const { openAppArtwork } = await import("./openAppIcons");
  return macAppIcon(openAppArtwork(id) ?? (await import("./icons")).artcraftIcons[id]);
}

export type AppAcquireAction = "get" | "open" | "pin_to_dock";

/** Chat entry to the same acquire the Get and Open buttons run: same target, progress and retry. */
export async function acquireById(
  id: string,
  action: AppAcquireAction,
  visible: () => boolean = () => true,
  front = false,
) {
  if ([...firstPartyStoreApps].some(([catalogId, slug]) => id === catalogId || id === slug)) {
    const { workspaceAppEntries, openWorkspaceApp } = await import("@agent-native/shell");
    const app = workspaceAppEntries().find(
      (entry) =>
        isWorkspaceApp(entry) &&
        entry.catalogId &&
        (entry.catalogId === id || firstPartyStoreApps.get(entry.catalogId) === id),
    );
    if (
      action === "pin_to_dock" ||
      !app?.catalogId ||
      (action === "open" && !isWorkspaceInstalled(app))
    )
      return { status: "unavailable" as const };
    const finishGet =
      action === "get" ? measureGet({ appId: app.catalogId, appKind: "workspace" }) : undefined;
    let outcome: "installed" | "unverified" = "unverified";
    try {
      if (action === "get" && !setWorkspaceInstalled(app, true))
        return { status: "failed" as const, detail: session.error };
      if (!visible()) {
        outcome = "installed";
        return { status: "superseded" as const, detail: app.displayName };
      }
      const opened = await openWorkspaceApp(app, "panel", { persist: false }).catch(() => null);
      if (!opened)
        return { status: "failed" as const, detail: m(msg("Could not open this app. Try again.")) };
      recordLaunch(app, "agent");
      outcome = "installed";
      return { status: "opened" as const, detail: app.displayName, workspace: true };
    } finally {
      finishGet?.(outcome);
    }
  }
  if (action === "open" && hasSource && /^app-[a-f0-9]{24}$/.test(id)) {
    const requestedFrom = selection;
    const projects = await readLocalApps().catch(() => []);
    const project = projects.find((item) => item.localId === id && item.saved && !item.cliMods);
    if (!project) return { status: "unavailable" as const };
    if (session.busy) return { status: "busy" as const };
    if (selection !== requestedFrom) return { status: "superseded" as const, detail: project.name };
    await openLocalApp(project);
    if (session.error) return { status: "failed" as const, detail: session.error };
    return session.active === project.id
      ? { status: "opened" as const, detail: project.name }
      : { status: "superseded" as const, detail: project.name };
  }
  if (action === "open" && hasSource && (id === "an-mod" || /^cli-[a-f0-9]{64}$/.test(id))) {
    const requestedFrom = selection;
    const projects = await readLocalApps().catch(() => null);
    if (!projects) return { status: "failed" as const };
    if (!visible()) return { status: "unavailable" as const };
    if (id === "an-mod") {
      const choices = projects
        .filter((item) => item.saved && item.cliMods)
        .map((item) => ({ id: item.localId, name: item.name }));
      return { status: choices.length ? ("choose" as const) : ("none" as const), choices };
    }
    const project = projects.find((item) => item.localId === id && item.saved && item.cliMods);
    if (!project) return { status: "unavailable" as const };
    if (session.busy) return { status: "busy" as const };
    if (selection !== requestedFrom) return { status: "superseded" as const, detail: project.name };
    const opened = await openLocalApp(project);
    if (session.error) return { status: "failed" as const, detail: session.error };
    if (opened === undefined)
      return {
        status: "failed" as const,
        // oxlint-disable-next-line t3code/no-untranslated-copy -- A tool response for the agent.
        detail: "This an-mod project has no launch command. Its folder was revealed in Finder.",
      };
    return opened
      ? { status: "opened" as const, detail: project.name, external: true }
      : { status: "declined" as const, detail: project.name };
  }
  const app = editors.find((entry) => entry.id === id);
  return acquireCatalogApp(app, action, visible, undefined, false, undefined, front);
}

async function acquireCatalogApp(
  app: ArtcraftApp | undefined,
  action: AppAcquireAction,
  visible: () => boolean,
  signal?: AbortSignal,
  direct = false,
  atCatalogOrigin?: () => boolean,
  front = false,
) {
  if (!app || !canLaunch(app) || (action === "get" && !canGet(app)))
    return { status: "unavailable" as const };
  if (action === "pin_to_dock") {
    const id = app.id;
    if (!hasT3Shortcut || (id !== "t3" && !session.library.installed[id]))
      return { status: "unavailable" as const };
    try {
      const icon = id === "t3" ? undefined : await dockIcon(id);
      const result = await source({
        action: "macAppPin",
        id,
        ...(id === "t3"
          ? {}
          : { macApp: { name: app.name, url: editorShortcutHref(id), ...(icon ? { icon } : {}) } }),
      });
      if (result.enabled) return { status: "pinned" as const, detail: app.name };
      return { status: "failed" as const };
    } catch (cause) {
      return { status: "failed" as const, detail: cause instanceof Error ? cause.message : "" };
    }
  }
  let issue: string | undefined;
  let downloadReason: DownloadReason | undefined;
  let repairable = false;
  const outcome = await acquire(app, {
    action,
    current: visible,
    signal,
    direct,
    atCatalogOrigin,
    front,
    reportIssue: (message, canRepair = false, reason) => {
      downloadReason = reason;
      issue = message;
      repairable = canRepair;
    },
  });
  if (signal?.aborted) return { status: "declined" as const, detail: app.name };
  if (outcome === "busy") return { status: "busy" as const };
  if (issue)
    return {
      status: "failed" as const,
      detail: issue,
      ...(downloadReason && { downloadReason }),
      ...(repairable ? { repairable: true } : {}),
    };
  // The app's tab stays selected after a failed Open, so check this before calling it opened.
  if (outcome === "failed") return { status: "failed" as const, detail: session.error ?? "" };
  if (outcome === "superseded" || outcome === "declined")
    return { status: outcome, detail: app.name };
  if (
    (session.active === app.id && !session.appPaneHidden && liveTab(app.id)) ||
    (isExternalNativeApp(app) && !!session.library.installed[app.id] && !session.error)
  )
    return { status: "opened" as const, detail: app.name };
  if (session.error) return { status: "failed" as const, detail: session.error };
  return { status: "declined" as const, detail: app.name };
}

// Private context for install turns. Only the localised summary is rendered.
const installHints = {
  memory:
    "The build ran out of JavaScript heap memory. Check the managed build’s Node memory limit before retrying. Keep any changes local to this build.",
  dependencies:
    "The managed app needs its pinned dependencies. Check the package manager and install the missing dependencies in its managed checkout before retrying.",
  rust: "The managed build needs Rust nightly, rust-src and the wasm32-unknown-unknown target.",
  space: "There is insufficient storage. Do not delete personal files.",
  download: "The download failed. Check connectivity and the managed download before retrying.",
  unknown: "The automatic install did not finish. Check the app’s current state first.",
};
const INSTALL_DOWNLOAD_CODES = new Set([
  "ENOTFOUND",
  "EAI_AGAIN",
  "ECONNRESET",
  "ETIMEDOUT",
  "EPIPE",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ERR_NAME_NOT_RESOLVED",
  "ERR_INTERNET_DISCONNECTED",
  "ERR_NETWORK_CHANGED",
  "ERR_CONNECTION_TIMED_OUT",
  "ERR_CONNECTION_RESET",
  "ERR_TLS_CERT_ALTNAME_INVALID",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "CERT_HAS_EXPIRED",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_SOCKET",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "E403",
  "E404",
  "E429",
  "E500",
  "E502",
  "E503",
  "E504",
]);

const INSTALL_NON_DOWNLOAD_CODES = new Set([
  "EACCES",
  "EPERM",
  "EROFS",
  "ENOENT",
  "EEXIST",
  "EISDIR",
  "ENOTDIR",
  "EADDRINUSE",
  "ECONNREFUSED",
  "EMFILE",
  "ENOMEM",
  "EBUSY",
  "ENOTEMPTY",
  "EINVAL",
  "ESRCH",
  "ERR_ABORTED",
]);

const INSTALL_DOWNLOAD_CODE_WORD = new RegExp(`\\b(?:${[...INSTALL_DOWNLOAD_CODES].join("|")})\\b`);

const INSTALL_DOWNLOAD_STEPS = new Set(["node", "npm", "export tools", "download"]);

function collectErrorMeta(error: unknown): {
  codes: string[];
  steps: string[];
  messages: string[];
  loopback: boolean;
} {
  const codes: string[] = [];
  const steps: string[] = [];
  const messages: string[] = [];
  let loopback = false;
  let current: unknown = error;
  const seen = new Set<unknown>();
  for (let depth = 0; depth < 6 && current && typeof current === "object"; depth++) {
    if (seen.has(current)) break;
    seen.add(current);
    const code = "code" in current && typeof current.code === "string" ? current.code : undefined;
    if (code) codes.push(code.toUpperCase());
    const step = "step" in current && typeof current.step === "string" ? current.step : undefined;
    if (step) steps.push(step);
    const address =
      "address" in current && typeof current.address === "string" ? current.address : undefined;
    if (address && /^(?:127\.\d+\.\d+\.\d+|::1|::ffff:127\.\d+\.\d+\.\d+)$/i.test(address)) {
      loopback = true;
    }
    const message = current instanceof Error ? formatLauncherError(current, "") : "";
    if (message) {
      messages.push(message);
      if (/\b(?:127\.0\.0\.1|localhost)\b|\[::1\]/i.test(message)) loopback = true;
    }
    current = "cause" in current ? (current as { cause?: unknown }).cause : undefined;
  }
  return { codes, steps, messages, loopback };
}

export function unreachableDownloadMessage() {
  return m(msg("Can’t reach the download address. Check your connection and try again."));
}

function isKnownHostDownloadMessage(detail: string): boolean {
  const trimmed = detail.trim();
  return (
    connectionFailure(trimmed) !== undefined ||
    // AppTab.ts
    /^Could not download [^.\n/\\]+\. Check your connection and try again\.$/.test(trimmed) ||
    // T3BuildTools.ts / HyperFramesExport.ts
    /^Could not download (?:Node\.js(?: 24)?|Chrome Headless Shell|FFmpeg|pnpm|Git)\.$/.test(
      trimmed,
    ) ||
    // EditorBuildTools.ts:224, DBeaverSource.ts:113
    /^Could not download build tool \(\d{3}\)\.?$/.test(trimmed) ||
    // EditorStock.ts:215, AppFlowySource.ts:556, MailspringApp.ts:597, T3Host.ts:325, LauncherPackages.ts:562
    /^[A-Za-z0-9 .()-]{1,40} download failed \(\d{3}\)\.?$/.test(trimmed) ||
    // DBeaverApp.ts:591, NativeExternalApp.ts:2845
    /^[A-Za-z0-9 .()-]{1,40} download returned HTTP \d{3}\.?$/.test(trimmed) ||
    // LauncherPackages.ts:625, 869, 954
    /^PhotoCraft font download failed$/.test(trimmed) ||
    /^The Agent Native download (?:failed|is unavailable)\./.test(trimmed) ||
    // Inactivity and model HTTP errors are safe to categorize without exposing paths.
    trimmed === "Download stalled for five minutes. Check your connection and try again." ||
    /^Meetily model download failed \(HTTP \d{3}\)\.$/.test(trimmed) ||
    // Node/undici fetch error crossing IPC as text
    /^(?:fetch failed|Failed to fetch)$/.test(trimmed)
  );
}

function installIssue(detail: string, error?: unknown): keyof typeof installHints {
  // Classify by raw error code first across the cause chain.
  const { codes, steps, messages, loopback } = collectErrorMeta(error);
  const texts = detail && !messages.includes(detail) ? [detail, ...messages] : messages;
  const isLocal = loopback || texts.some((t) => /\b(?:127\.0\.0\.1|localhost)\b|\[::1\]/i.test(t));
  if (codes.some((code) => code === "ENOSPC" || code === "EDQUOT")) return "space";
  if (!isLocal && codes.some((code) => INSTALL_DOWNLOAD_CODES.has(code))) return "download";
  // Known non-download codes (such as EACCES) stop message fallback; unknown codes do not.
  if (codes.some((code) => INSTALL_NON_DOWNLOAD_CODES.has(code))) return "unknown";

  // Package managers and toolchains can wrap the host's disk guard.
  if (
    texts.some((t) =>
      /not enough (?:free )?space|free up (?:some )?disk space|free \d+\s*(?:mb|gb)|disk is (?:almost )?full|no space left|ENOSPC/i.test(
        t,
      ),
    )
  )
    return "space";
  if (!isLocal && steps.some((step) => INSTALL_DOWNLOAD_STEPS.has(step))) return "download";
  if (
    texts.some((t) =>
      /write permissions|permission denied|blocks installation|conflicting files/i.test(t),
    )
  )
    return "unknown";
  if (
    texts.some((t) =>
      /JavaScript heap out of memory|reached heap limit|ineffective mark-compacts near heap limit/i.test(
        t,
      ),
    )
  )
    return "memory";
  if (
    texts.some((t) =>
      /missing .*dependencies|dependency install|dependencies are incomplete|cannot find (?:module|package)|module_not_found|ERESOLVE|node_modules/i.test(
        t,
      ),
    )
  )
    return "dependencies";
  if (texts.some((t) => /rust nightly|rustup|rust-src|wasm32-unknown-unknown/i.test(t)))
    return "rust";
  // Download only from a known code, known download step, whole-word download code in text, or
  // exact anchored host download message (wrong-size/checksum mismatches stay general).
  if (
    !isLocal &&
    texts.some((t) => isKnownHostDownloadMessage(t) || INSTALL_DOWNLOAD_CODE_WORD.test(t))
  ) {
    return "download";
  }
  return "unknown";
}

function installRepairable(
  detail: string,
  category: keyof typeof installHints,
  error?: unknown,
): boolean {
  if (category === "space" || category === "memory") return false;
  if (category === "dependencies" || category === "rust" || category === "download") return true;
  // Keep the agent's automatic repair turn as wide as public main without widening the
  // user-facing "Check your connection" message.
  const { messages } = collectErrorMeta(error);
  const texts = detail && !messages.includes(detail) ? [detail, ...messages] : messages;
  return texts.some((t) => /download|fetch failed|network|offline/i.test(t));
}

export type ContinueInstall = (visible: () => boolean) => ReturnType<typeof acquireCatalogApp>;

type StoreInstall = {
  current: () => boolean;
  install: CatalogInstall;
  restore?: (signal: AbortSignal) => Promise<boolean>;
};

function measureGet(
  app: { appId: string; appKind: string; modId?: string; source?: "store" },
  startedAt = Date.now(),
) {
  trackDesktopEvent("desktop.app.install_started", app);
  return (
    outcome: "installed" | "cancelled" | "unverified",
    errorCategory?: string,
    evidence?: Pick<
      ClientTelemetryProperties,
      "installAttempts" | "installRecovery" | "downloadReason"
    > & { stage?: "agent_timeout" },
  ) => {
    const { downloadReason, ...metrics } = evidence ?? {};
    const result = {
      ...app,
      durationMs: Math.max(0, Date.now() - startedAt),
      ...metrics,
    };
    if (outcome === "installed") {
      const version =
        app.appKind === "workspace" ? undefined : session.library.installed[app.appId]?.version;
      trackDesktopEvent("desktop.app.installed", { ...result, ...(version ? { version } : {}) });
    } else if (outcome === "cancelled") {
      trackDesktopEvent("desktop.app.install_cancelled", result);
    } else if (app.source === "store" && errorCategory === undefined) {
      trackDesktopEvent("desktop.app.install_unverified", { ...result, action: "get" });
    } else {
      trackDesktopEvent("desktop.app.install_failed", {
        ...result,
        action: "get",
        errorCategory: errorCategory ?? "unknown",
        ...(downloadReason && { downloadReason }),
      });
    }
  };
}

// Both a direct Get and an agent tool must produce a verified host receipt.
async function runStoreInstall(
  id: string,
  install: CatalogInstall,
  run: ContinueInstall,
  verified: () => boolean,
): Promise<boolean> {
  if (appBusy(id) || install.signal.aborted) {
    install.finish("cancelled");
    return false;
  }
  // One accepted selection includes connection, agent turns and any prerequisite repair.
  const finishGet = measureGet({
    appId: id,
    appKind: firstPartyStoreApps.has(id) ? "workspace" : appKindFor(id),
    source: "store",
  });
  let errorCategory: string | undefined;
  let downloadReason: DownloadReason | undefined;
  const readiness = { ...Promise.withResolvers<boolean>(), jobs: new Set<string>() };
  openingForMods.set(id, readiness);
  ++selection;
  patch({
    getting: [...session.getting, id],
    cancelEditorGet: new Map(session.cancelEditorGet).set(id, install.cancel),
    error: "",
  });
  // Count only calls that passed this Get's reservation and cancellation checks.
  let attempts = 0;
  let receipt = false;
  let declined = false;
  let complete = false;
  let running: ReturnType<ContinueInstall> | undefined;
  try {
    const resume: ContinueInstall = async (visible) => {
      if (
        running ||
        install.signal.aborted ||
        declined ||
        receipt ||
        openingForMods.get(id) !== readiness
      )
        return { status: "declined" as const, detail: id };
      // Opening the install thread itself restores its tab. Only changes
      // after the tool begins should invalidate this presentation.
      const started = selection;
      const current = () => started === selection && install.current() && visible();
      attempts++;
      running = run(current);
      const result = await running;
      running = undefined;
      downloadReason = "downloadReason" in result ? result.downloadReason : undefined;
      errorCategory = result.status === "failed" ? classifyErrorCategory(result.detail) : undefined;
      if (errorCategory === "unknown" && result.status === "failed" && result.detail) {
        // The agent receives a bounded hint instead of the original host diagnostic.
        errorCategory =
          Object.entries(installHints).find(([, hint]) => hint === result.detail)?.[0] ?? "unknown";
      }
      declined = result.status === "declined" || install.signal.aborted;
      receipt =
        !declined && (result.status === "opened" || result.status === "superseded") && verified();
      // Registration is independent of whether the guest could take focus.
      // Give the calling agent the same evidence the install chip uses.
      if (receipt)
        return {
          ...result,
          installed: true,
          ...(result.status === "superseded" && !current() && { background: true }),
        };
      if (result.status === "opened")
        return { status: "failed" as const, detail: installHints.unknown };
      return result;
    };
    const hasVerifiedReceipt = () => receipt && verified();
    const claimed = await install.run(resume, hasVerifiedReceipt);
    complete = claimed && !install.signal.aborted && hasVerifiedReceipt();
    return complete;
  } catch (cause) {
    errorCategory = classifyErrorCategory(cause);
    return false;
  } finally {
    // A stopped turn may settle before its host IPC. Keep this app reserved until it drains.
    if (running) await running.catch(() => undefined);
    readiness.resolve(complete);
    openingForMods.delete(id);
    const cancelEditorGet = new Map(session.cancelEditorGet);
    cancelEditorGet.delete(id);
    patch({
      getting: session.getting.filter((item) => item !== id),
      cancelEditorGet,
    });
    const outcome = complete
      ? "installed"
      : declined || install.signal.aborted
        ? "cancelled"
        : "unverified";
    const timeout = install.failureCategory === "timeout";
    const recovery = install.firstRecovery ?? (attempts > 1 ? "installer_retry" : undefined);
    finishGet(
      install.failureCategory && !complete ? "unverified" : outcome,
      timeout ? errorCategory : (install.failureCategory ?? errorCategory),
      {
        ...(timeout && { stage: "agent_timeout" }),
        ...(downloadReason && { downloadReason }),
        installAttempts: attempts === 0 ? "none" : attempts === 1 ? "once" : "multiple",
        ...(recovery && { installRecovery: recovery }),
      },
    );
    install.finish(outcome);
  }
}

export function acquireWorkspace(
  app: ShellAppEntry,
  install: CatalogInstall,
  open: () => void | Promise<boolean | void>,
) {
  if (!isWorkspaceApp(app) || !app.catalogId || !firstPartyStoreApps.has(app.catalogId)) {
    install.finish("unverified");
    return;
  }
  return runStoreInstall(
    app.catalogId,
    install,
    async (visible) => {
      if (!setWorkspaceInstalled(app, true))
        return { status: "failed" as const, detail: session.error };
      if (!visible()) return { status: "superseded" as const, detail: app.displayName };
      if ((await open()) === false)
        return { status: "failed" as const, detail: m(msg("Could not open this app. Try again.")) };
      if (!visible()) return { status: "superseded" as const, detail: app.displayName };
      return { status: "opened" as const, detail: app.displayName, workspace: true };
    },
    () => isWorkspaceInstalled(app),
  );
}

// The request belongs to the acquisition, so closing and reopening the Store keeps
// the same cancel action. The editor stays busy until the host drains the build.
async function installEditor(id: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const requestId = randomUUID();
  function clear() {
    if (session.cancelEditorGet.get(id) !== cancel) return;
    const remaining = new Map(session.cancelEditorGet);
    remaining.delete(id);
    patch({ cancelEditorGet: remaining });
  }
  function cancel() {
    if (!signal && session.cancelEditorGet.get(id) !== cancel) return;
    clear();
    void source({ action: "cancelOpen", requestId }).catch(() => undefined);
  }
  if (signal) signal.addEventListener("abort", cancel, { once: true });
  else patch({ cancelEditorGet: new Map(session.cancelEditorGet).set(id, cancel) });
  try {
    return await source({ action: "editorInstall", id, authorized: true, requestId });
  } finally {
    signal?.removeEventListener("abort", cancel);
    clear();
  }
}

export async function acquire(
  app: ArtcraftApp,
  input:
    | "get"
    | "open"
    | "storeOpen"
    | "check"
    | StoreInstall
    | {
        action: "get" | "open";
        reportIssue: (message: string, repairable?: boolean, reason?: DownloadReason) => void;
        direct?: boolean;
        atCatalogOrigin?: (() => boolean) | undefined;
        current: () => boolean;
        signal?: AbortSignal | undefined;
        /** Someone pressed Open, so a Mac app comes to the front. */
        front?: boolean;
      },
  modId?: string,
  retryStartup = false,
  beforeOpen?: () => Promise<void>,
  prerequisite?: AbortSignal,
) {
  if (typeof input !== "string" && "install" in input) {
    const { install } = input;
    let failureReason:
      | "unreachable"
      | "spaceFailed"
      | "downloadFailed"
      | ReturnType<typeof nativeInstallRefusal>;
    const done = await runStoreInstall(
      app.id,
      install,
      async (visible) => {
        if (input.restore && !(await input.restore(install.signal)))
          return { status: "declined" as const, detail: app.name };
        const result = await acquireCatalogApp(
          app,
          "get",
          visible,
          install.signal,
          "direct" in install,
          "direct" in install ? undefined : install.atCatalogOrigin,
        );
        if (result.status === "failed") {
          if (result.detail === installHints.space) failureReason = "spaceFailed";
          else if (result.detail === installHints.download)
            failureReason =
              result.downloadReason && Object.hasOwn(downloadErrors, result.downloadReason)
                ? "unreachable"
                : "downloadFailed";
          else failureReason = nativeInstallRefusal(app.id, result.detail);
        }
        return result;
      },
      () => isAppInstalled(app.id),
    );
    if (!done && failureReason) return failureReason;
    return done ? undefined : ("declined" as const);
  }
  const chatRequest = typeof input !== "string" ? input : undefined;
  const request = typeof input === "string" ? input : input.action;
  const action = request === "storeOpen" ? "open" : request;
  const continuing = !!chatRequest?.signal;
  const signal = chatRequest?.signal ?? prerequisite;
  if (signal?.aborted) return "declined" as const;
  let parallel = action === "get" || !!prerequisite;
  if ((!continuing && appBusy(app.id)) || (!parallel && session.busy)) return "busy" as const;
  if (!canLaunch(app) || (action === "get" && !canGet(app))) return;
  const foreground = !prerequisite && (typeof input === "string" || input.current());
  const current = session.tabs.find((tab) => tab.app.id === app.id);
  if (!foreground && current) return "superseded" as const;
  const rememberStore = request === "storeOpen" || continuing ? captureStore?.(app.id) : undefined;
  // A separate window can close independently of its retained launcher tab.
  const reopenNative =
    current &&
    (((app.id === appflowyApp.id || app.id === dbeaverApp.id) && action === "open") ||
      (nativeSource(app.id) && action !== "check"));
  // A package update replaces the files behind a stable origin. Keep its open document intact.
  if (current && !reopenNative && !isExternalNativeApp(app)) {
    if (action === "get" && opensWebsite(app)) {
      rememberNativeInstall(app.id, "hosted");
      if (isAppInstalled(app.id)) setEditor(app.id);
      return;
    }
    if (modId) toggleMod(app.id, modId, true);
    if (action !== "open" && app.id !== t3App.id && !chatRequest) return;
    rememberStore?.();
    recordLaunch(app.id);
    setEditor(app.id);
    return;
  }
  if (action === "check" && (isAppTab(app.id) || packageTab(session.tabs, app.id))) return;
  const requestedFrom =
    !continuing && foreground && (action === "get" || (action === "open" && session.getting.length))
      ? ++selection
      : selection;
  const stillHere = () =>
    foreground &&
    !signal?.aborted &&
    selection === requestedFrom &&
    (typeof input === "string" || input.current());
  const startedAt = Date.now();
  const kind = appKindFor(app.id);
  // A Store continuation is one attempt inside runStoreInstall, including any repair.
  const finishGet =
    action === "get" && !continuing
      ? measureGet({ appId: app.id, appKind: kind, ...(modId ? { modId } : {}) }, startedAt)
      : undefined;
  let getOutcome: "installed" | "cancelled" | "unverified" = "cancelled";
  let errorCategory: string | undefined;
  let downloadReason: DownloadReason | undefined;
  // Collect selections while stock downloads. The existing mod queue waits on this
  // acquisition instead of attempting a second Get or starting a source checkout.
  const readiness = beforeOpen
    ? { ...Promise.withResolvers<boolean>(), jobs: new Set<string>() }
    : null;
  if (readiness) openingForMods.set(app.id, readiness);
  const opening =
    request === "storeOpen" && !beforeOpen && !isNativeApp(app)
      ? {
          app,
          dismiss() {
            if (session.opening !== opening) return;
            // Return to the mounted listing. A late guest must not reclaim the pane.
            selection++;
            patch({ opening: null });
          },
        }
      : null;
  if (!continuing)
    patch({
      ...(parallel ? { getting: [...session.getting, app.id] } : { busy: app.id }),
      ...(foreground && { error: "" }),
      ...(opening && { opening }),
    });
  // Only a Store click can dispatch a turn. A tool invocation runs the installer
  // itself, so it cannot recursively open another conversation.
  // Only messages authored by the launcher may be rendered when chat is unavailable.
  let installSummary: string | undefined;
  function installFailure(summary: string, cause?: unknown) {
    installSummary = summary;
    return new Error(summary, { cause });
  }
  try {
    if (app.id === t3App.id && closingT3) await closingT3;
    signal?.throwIfAborted();
    const old = session.library.installed[app.id];
    const appTab = isAppTab(app.id);
    if (isolatedSourceTabs.has(app.id) && action === "get") {
      const built = await installEditor(app.id, signal);
      if (built.setupIssue === "cancelled" || signal?.aborted) {
        return "declined" as const;
      }
      if (!built.saved || built.setupIssue) {
        throw new Error(
          built.setupError || m(msg`Could not prepare ${{ name: app.name }} source. Try again.`),
        );
      }
    }
    // A mod owns its initial package download. Use the same cancellable Get as guest apps.
    const rustPackage = prerequisite && app.web && editorSourceById(app.id)?.kind === "rust-trunk";
    const background = prerequisite ?? (!stillHere() ? chatRequest?.signal : undefined);
    const guest =
      !stillHere() && isolatedSourceTabs.has(app.id)
        ? {
            version: editorSourceById(app.id)?.version,
            setupIssue: undefined,
            cancelled: false,
            skippedOpen: true,
          }
        : background &&
            (rustPackage ||
              app.id === "hyperframes" ||
              app.id === "opencode" ||
              usesLocalWeb(app.id) ||
              app.id === "plannotator" ||
              app.id === t3App.id)
          ? await prepareGuest(app, background)
          : appTab
            ? await source({ action: "open", id: app.id })
            : app.id === t3App.id
              ? await source({
                  action: "open",
                  ...(retryStartup && { retryStartup: true }),
                  ...(exploringWithoutAI() ? { deferMacAgents: true } : {}),
                })
              : null;
    if (
      (rustPackage && prerequisite?.aborted) ||
      guest?.cancelled ||
      guest?.setupIssue === "cancelled" ||
      (prerequisite && guest && (guest.setupIssue || !guest.version))
    ) {
      return "declined" as const;
    }
    if (chatRequest?.signal?.aborted) {
      if (guest && !background && !("skippedOpen" in guest))
        await source({
          action: "close",
          ...(app.id !== t3App.id && { id: app.id, force: true }),
        }).catch(() => undefined);
      return "declined" as const;
    }
    if (chatRequest?.signal && guest && !guest.version) throw new Error("No installed version");
    if (guest?.setupIssue && action === "get") throw new Error("Setup failed");
    if (!background && app.id === t3App.id)
      window.dispatchEvent(new Event("launcher-source-updated"));
    let mailVersion: string | undefined;
    if (runtime && nativeMailCraft(app.id)) {
      let status = await source({ action: "editorStatus", id: app.id });
      if (!status.nativeReady && action === "open") {
        // Open never starts a build. The browser tab survives a failed or cancelled Get.
        if (current) {
          setEditor(app.id);
          return;
        }
        const cached = await runtime.ensure(app.id, "manual");
        if (stillHere()) {
          rememberStore?.();
          openTab(app, cached);
        }
        return;
      }
      if (!status.nativeReady && action === "get") {
        status = await installEditor(app.id, signal);
        if (status.setupIssue === "cancelled" || signal?.aborted) return "declined" as const;
        if (!status.nativeReady)
          throw new Error(status.setupError || m(msg("Could not install MailCraft.")));
      }
      mailVersion = status.activeVersion ?? status.version ?? editorSourceById(app.id)?.version;
    }
    let genOfficeVersion: string | undefined;
    if (app.id === genofficeApp.id) {
      let status = await source({ action: "editorStatus", id: app.id });
      // The raw reason can name local paths, so the person only sees these sentences.
      const failed = (cause: unknown) => {
        const category = installIssue(formatLauncherError(cause, ""), cause);
        return installFailure(
          category === "download"
            ? m(msg`Could not download ${{ name: app.name }}. Check your connection and try again.`)
            : category === "space"
              ? m(
                  msg`Not enough free space to install ${{ name: app.name }}. Free up disk space and try again.`,
                )
              : m(msg("Could not install GenOffice.")),
          cause,
        );
      };
      if (!status.nativeReady && action === "get") {
        status = await installEditor(app.id, signal).catch((cause: unknown) => {
          throw failed(cause);
        });
        if (status.setupIssue === "cancelled" || signal?.aborted) return "declined" as const;
      }
      if (!status.nativeReady && action !== "check") throw failed(new Error(status.setupError));
      genOfficeVersion =
        status.activeVersion ?? status.version ?? editorSourceById(app.id)?.version;
    }
    const appFlowyVersion =
      app.id === appflowyApp.id
        ? action === "check"
          ? await appflowyEditionVersion()
          : await ensureAppFlowy(signal)
        : undefined;
    // A declined native download returns the original uninstalled status.
    if (appFlowyVersion === null) {
      return "declined" as const;
    }
    const nativeMailspring =
      app.id === mailspringApp.id ? await source({ action: "mailspringStatus" }) : null;
    const nativeDBeaver =
      app.id === dbeaverApp.id
        ? await source({
            action:
              action === "get"
                ? "dbeaverInstall"
                : action === "open" && stillHere()
                  ? "dbeaverLaunch"
                  : "dbeaverStatus",
          })
        : null;
    if (action === "get" && nativeDBeaver && !nativeDBeaver.dbeaver?.installed)
      throw new Error("No installed version");
    if (isExternalNativeApp(app)) {
      const listing = nativeExternalListing(app.id);
      const present = (version: string) => {
        rememberStore?.();
        if (current) {
          recordLaunch(app.id);
          setEditor(app.id, !!chatRequest && !chatRequest.direct);
        } else {
          openTab(app, { url: "", version, checkedAt: Date.now() });
          if (chatRequest && !chatRequest.direct) revealEditorChat();
        }
      };
      if (action === "check") {
        const reply = await source({ action: "nativeExternalStatus", id: app.id });
        const version = reply.nativeExternal?.version ?? old?.version ?? listing?.version ?? "";
        if (reply.nativeExternal?.installed && reply.nativeExternal.id === app.id && version) {
          rememberInstall(app, { url: "", version, checkedAt: Date.now() });
        }
        return;
      }
      if (action === "get") {
        if (app.id === "meetily") {
          const { requestConfirmDialog } = await import("~/confirmDialog");
          // Thread visibility controls launching and focus. The unchanged catalog
          // route can also host this question for its own active, authorized Get.
          const canConfirm = () =>
            !signal?.aborted &&
            selection === requestedFrom &&
            (stillHere() || chatRequest?.atCatalogOrigin?.() === true);
          if (!canConfirm()) return "declined" as const;
          const approved = await requestConfirmDialog(
            m(
              msg(
                "Download Meetily Community 0.5.1 (48.1 MB) from Zackriya Solutions and five local model files (3.41 GB) from Hugging Face? Parakeet transcribes recordings and Qwen generates summaries on this Mac.",
              ),
            ),
            { variant: "default" },
          );
          if (approved !== true || !canConfirm()) return "declined" as const;
        }
        const install = {
          action: "nativeExternalInstall",
          id: app.id,
          ...(app.id === "meetily" ? { consented: true } : {}),
        } as const;
        const installed =
          app.id === "meetily" || app.id === "openwhispr"
            ? await cancellableGet(install, signal)
            : await source(install);
        if (signal?.aborted || installed.setupIssue === "cancelled") return "declined" as const;
        if (!installed.nativeExternal?.installed || installed.nativeExternal.id !== app.id) {
          throw new Error(m(msg`Could not install ${{ name: app.name }}. Try again.`));
        }
        const version =
          installed.nativeExternal.version ??
          installed.nativeExternal.pinnedVersion ??
          listing?.version ??
          "";
        readiness?.resolve(true);
        if (chatRequest?.direct) {
          // Show the app’s mods without launching its external window or starting a chat.
          rememberInstall(app, { url: "", version, checkedAt: Date.now() });
          getOutcome = isAppInstalled(app.id) ? "installed" : "unverified";
          if (!stillHere()) return "superseded" as const;
          if (getOutcome === "installed") present(version);
          return;
        }
        if (beforeOpen && stillHere()) await beforeOpen();
        if (stillHere()) {
          setGetStage(app.id, "opening");
          const launched = await source({ action: "nativeExternalLaunch", id: app.id });
          if (!launched.nativeExternal?.installed || launched.nativeExternal.id !== app.id) {
            throw new Error(m(msg`Could not open ${{ name: app.name }}. Try again.`));
          }
          signal?.throwIfAborted();
          rememberInstall(app, {
            url: "",
            version: launched.nativeExternal.version ?? version,
            checkedAt: Date.now(),
          });
        } else {
          rememberInstall(app, { url: "", version, checkedAt: Date.now() });
        }
        getOutcome = isAppInstalled(app.id) ? "installed" : "unverified";
        if (!stillHere()) return "superseded" as const;
        present(version);
        return;
      }
      setGetStage(app.id, "opening");
      const open = {
        action: "nativeExternalLaunch",
        id: app.id,
        ...((request === "storeOpen" || chatRequest?.front) && { front: true }),
      } as const;
      let launched = await source(open);
      if (app.id === "meetily" && launched.meetilyRepairRequired) {
        const { requestConfirmDialog } = await import("~/confirmDialog");
        if (!stillHere()) return "superseded" as const;
        const approved = await requestConfirmDialog(
          m(
            msg(
              "Repair Meetily’s local models? Download missing or changed files from Hugging Face (up to 3.41 GB). Changed files will be kept as backups.",
            ),
          ),
          { variant: "default" },
        );
        if (approved !== true || !stillHere()) return "declined" as const;
        // A repair starts as Open. Once approved it belongs to this app alone,
        // just like Get, so other apps can open while the host drains a cancellation.
        const controller = signal ? undefined : new AbortController();
        const cancel = () => controller?.abort();
        const repairSignal = signal ?? controller?.signal;
        if (controller) {
          parallel = true;
          patch({
            busy: null,
            getting: [...session.getting, app.id],
            cancelEditorGet: new Map(session.cancelEditorGet).set(app.id, cancel),
            cancelMeetilyRepair: cancel,
          });
        }
        try {
          setGetStage(app.id, "downloading");
          const repaired = await cancellableGet(
            {
              action: "nativeExternalInstall",
              id: app.id,
              consented: true,
              repairOnly: true,
            },
            repairSignal,
          );
          if (repaired.setupIssue === "cancelled" || repairSignal?.aborted)
            return "declined" as const;
          if (!stillHere()) return "superseded" as const;
          if (repaired.nativeExternal?.id !== app.id || !repaired.nativeExternal.installed)
            throw new Error(m(msg`Could not install ${{ name: app.name }}. Try again.`));
        } catch (cause) {
          if (repairSignal?.aborted) return "declined" as const;
          throw cause;
        } finally {
          if (session.cancelMeetilyRepair === cancel) {
            const cancelEditorGet = new Map(session.cancelEditorGet);
            if (cancelEditorGet.get(app.id) === cancel) cancelEditorGet.delete(app.id);
            patch({ cancelEditorGet, cancelMeetilyRepair: null });
          }
        }
        setGetStage(app.id, "opening");
        launched = await source(open);
      }
      if (!launched.nativeExternal?.installed || launched.nativeExternal.id !== app.id) {
        throw new Error(m(msg`Could not open ${{ name: app.name }}. Try again.`));
      }
      rememberInstall(app, {
        url: "",
        version:
          launched.nativeExternal.version ??
          launched.nativeExternal.pinnedVersion ??
          listing?.version ??
          "",
        checkedAt: Date.now(),
      });
      if (!stillHere()) return "superseded" as const;
      present(launched.nativeExternal.version ?? listing?.version ?? "");
      return;
    }
    const sourceEditable = !nativeSource(app.id) && !rustPackage && canOpenSourceEdition(app);
    // A verified production build ships with the release. Opening it needs no checkout;
    // source setup waits until the user edits or adds a mod.
    const stockStatus =
      sourceEditable &&
      !modId &&
      // Get with optional extensions opens a website-backed editor right away, so its first
      // Open is a Get too.
      (action === "get" ||
        (action === "open" && (!app.url || (!old && releaseStockApps.has(app.id)))))
        ? // Fetches the pinned release build when there is one. A failed download stops
          // here with Retry: it never falls back to the website or to source setup.
          await source({ action: "editorStock", id: app.id }).catch((cause: unknown) => {
            const category = installIssue(formatLauncherError(cause, ""), cause);
            if (category !== "download") {
              if (chatRequest) throw cause;
              throw installFailure(
                category === "space"
                  ? m(
                      msg`Not enough free space to install ${{ name: app.name }}. Free up disk space and try again.`,
                    )
                  : m(msg`Could not install ${{ name: app.name }}. Try again.`),
                cause,
              );
            }
            throw installFailure(m(msg`Could not download ${{ name: app.name }}`), cause);
          })
        : null;
    signal?.throwIfAborted();
    const stockReady = !!stockStatus?.editionUrl;
    if (!stockReady && prerequisite && sourceEditable && !app.web && !app.url) {
      return "declined" as const;
    }
    // A plain Get without a release build builds the editable local edition, also for an editor
    // with a website: such a Get never ends on the website, which is no edition of the app. A Get
    // that adds a mod only prepares source; the mod's own build makes the edition.
    const buildsEdition = action === "get" && (isLocalBuild(app) || (sourceEditable && !modId));
    let installedEdition: Awaited<ReturnType<typeof source>> | null = null;
    if (!stockReady && buildsEdition) {
      // The build can reject with compiler output containing local paths.
      const installed = await installEditor(app.id, signal).catch((cause: unknown) => {
        if (chatRequest) throw cause;
        throw installFailure(
          m(msg`Could not prepare ${{ name: app.name }} source. Try again.`),
          cause,
        );
      });
      if (installed.setupIssue === "cancelled") {
        return "declined" as const;
      }
      if (!installed.editionUrl && installed.setupError && chatRequest)
        throw new Error(installed.setupError);
      if (!installed.editionUrl)
        throw installFailure(
          m(
            msg`Could not set up ${{ name: app.name }} source. Check your connection and free space, then try again.`,
          ),
        );
      installedEdition = installed;
    } else if (
      !stockReady &&
      sourceEditable &&
      (action === "get" || (action === "open" && !app.url))
    ) {
      const prepared = await source({
        action: "editorPrepare",
        id: app.id,
        ...(action === "get" ? { authorized: true } : {}),
      });
      // Declining the desktop's setup prompt is a choice, not an error. Nothing is installed.
      if (prepared.setupIssue === "cancelled") {
        return "declined" as const;
      }
      if (!prepared.workspace) throw new Error(m(msg("Could not set up this app. Try again.")));
    }
    const waitForChoice = async () => {
      readiness?.resolve(!guest || (!!guest.version && !guest.setupIssue));
      if (!stillHere() || !beforeOpen) return;
      patch({ choosing: app.id });
      try {
        await beforeOpen();
      } finally {
        if (session.choosing === app.id) patch({ choosing: null });
      }
    };
    // A hosted editor is ready immediately. A mod can finish while the picker
    // is open, before there is a tab to notify, so choose the edition at Open.
    const hostedEditor = sourceEditable && !!app.url;
    if (beforeOpen && hostedEditor) await waitForChoice();
    // A mod can finish while a hosted editor's picker is open, so read the status again.
    // A status that could not be read is not "no edition": it never sends a hosted editor to its
    // website. Only a status that answers without an edition keeps Open on the website.
    let statusFailed = false;
    const readStatus = async () => {
      const status = await source({ action: "editorStatus", id: app.id }).catch(() => {
        statusFailed = true;
        return null;
      });
      return status?.editionUrl ? status : (installedEdition ?? status);
    };
    const managedSourceEdition =
      action !== "check" && sourceEditable
        ? stockReady && !(beforeOpen && hostedEditor)
          ? stockStatus
          : await readStatus()
        : null;
    if (
      action !== "check" &&
      sourceEditable &&
      (!app.url || buildsEdition || statusFailed) &&
      !managedSourceEdition?.editionUrl
    ) {
      throw new Error(m(msg("Could not open this app. Try again.")));
    }
    const result = guest
      ? { url: "", version: guest.version ?? "", checkedAt: old?.checkedAt ?? 0 }
      : mailVersion || genOfficeVersion || appFlowyVersion || nativeDBeaver
        ? {
            url: "",
            version:
              mailVersion ??
              genOfficeVersion ??
              appFlowyVersion ??
              nativeDBeaver?.dbeaver?.version ??
              "26.3.0",
            checkedAt: Date.now(),
          }
        : nativeMailspring
          ? {
              url: "",
              version: nativeMailspring.mailspring?.version ?? "1.26.2",
              checkedAt: Date.now(),
            }
          : app.web && runtime
            ? await downloading(
                app.id,
                runtime.ensure(
                  app.id,
                  action === "check"
                    ? "now"
                    : !old
                      ? "weekly"
                      : old.schedule === "manual"
                        ? "manual"
                        : "open",
                ),
              )
            : managedSourceEdition?.editionUrl
              ? {
                  url: managedSourceEdition.editionUrl,
                  version:
                    managedSourceEdition.activeVersion ?? managedSourceEdition.version ?? "web",
                  checkedAt: Date.now(),
                }
              : { url: app.url, version: "web", checkedAt: Date.now() };
    if (beforeOpen && !hostedEditor) await waitForChoice();
    if (appFlowyVersion && action !== "check" && stillHere()) {
      setGetStage(app.id, "opening");
      const launched = await appflowyLaunch();
      if (
        !launched.installed ||
        launched.source !== "edition" ||
        launched.version !== appFlowyVersion
      )
        throw new Error(m(msg("Could not open this app. Try again.")));
    }
    if (genOfficeVersion && action !== "check" && stillHere()) {
      setGetStage(app.id, "opening");
      await source({ action: "genofficeLaunch" });
    }
    signal?.throwIfAborted();
    if (opensWebsite(app)) {
      if (action === "get") {
        rememberNativeInstall(app.id, "hosted");
        if (!isAppInstalled(app.id)) {
          getOutcome = "unverified";
          return;
        }
      }
    } else if (
      old ||
      action === "get" ||
      result.url !== app.url ||
      !app.url ||
      modId ||
      prerequisite
    ) {
      rememberInstall(app, result);
    }
    getOutcome = isAppInstalled(app.id) ? "installed" : "unverified";
    if (prerequisite) return;
    if (modId) toggleMod(app.id, modId, true);
    if (!stillHere()) {
      if (!background && appTab && guest && !("skippedOpen" in guest))
        await source({ action: "close", id: app.id, force: true });
      return "superseded" as const;
    }
    const openAfterGet =
      action === "get" &&
      (localPackage(app) || opensWebsite(app) || isNativeApp(app) || appTab || sourceEditable);
    if (action === "open" || openAfterGet || app.id === t3App.id) {
      rememberStore?.();
      if (reopenNative) {
        // The inline Mac install only changes the buttons above the live browser.
        // Selecting this tab again would detach its side chat and hide the pane.
        if (action === "get" && browserMailTab(current)) return;
        // A browser draft may have changed while Get was running. Keep its frame mounted.
        if (nativeMailCraft(app.id) && !current.url)
          window.dispatchEvent(new Event("mailcraft-open"));
        recordLaunch(app.id);
        setEditor(app.id);
      } else {
        openTab(app, result, openingForMods.get(app.id)?.jobs);
      }
    }
  } catch (error) {
    // The user-facing summary hides why it failed; the wrapped cause names the real category.
    errorCategory = classifyErrorCategory(error);
    if (errorCategory === "unknown" && error instanceof Error && error.cause)
      errorCategory = classifyErrorCategory(error.cause);
    getOutcome = signal?.aborted ? "cancelled" : "unverified";
    if (action !== "get") {
      trackDesktopEvent("desktop.app.open_failed", {
        appId: app.id,
        appKind: kind,
        action,
        ...(modId ? { modId } : {}),
        durationMs: Math.max(0, Date.now() - startedAt),
        errorCategory,
      });
    }
    if (prerequisite) {
      const reason = formatLauncherError(error, "");
      if (reason) prerequisiteErrors.set(app.id, reason);
      return;
    }
    if (action === "get") {
      // Only known categories are safe for the model. Build logs may contain private paths.
      const detail = formatLauncherError(error, "");
      const category = installIssue(detail, error);
      if (category === "download") {
        const { messages } = collectErrorMeta(error);
        downloadReason =
          messages.map(connectionFailure).find(Boolean) ??
          (messages.some((message) => /(?:HTTP |\()\d{3}\)?\.?$/.test(message))
            ? "http"
            : "unknown");
      }
      if (errorCategory === "unknown") errorCategory = category;
      let issue = installHints[category];
      let repairable = installRepairable(detail, category, error);
      if (downloadReason && Object.hasOwn(downloadErrors, downloadReason))
        installSummary = unreachableDownloadMessage();
      else if (app.web?.teamOnly && category === "download")
        installSummary = m(msg`Could not download ${{ name: app.name }}`);
      if (
        app.id === appflowyApp.id &&
        /^(?:AppFlowy needs full Xcode with the macOS SDK\.|Open Xcode and finish its setup before getting AppFlowy\.)/.test(
          detail,
        )
      ) {
        installSummary = m(
          msg("AppFlowy needs full Xcode with the macOS SDK. Open Xcode and finish its setup."),
        );
        issue = installSummary;
        repairable = false;
      }
      const refusal = nativeInstallRefusal(app.id, detail);
      if (refusal) {
        issue = detail;
        installSummary = nativeInstallRefusalMessage(refusal);
        repairable = false;
      }
      if (nativeMailCraft(app.id) && detail === mailCraftQuitMessage()) {
        installSummary = issue = detail;
        repairable = false;
      }
      if (chatRequest) {
        chatRequest.reportIssue(issue, repairable, downloadReason);
        return;
      }
      if (!stillHere()) return;
      return patch({
        error: installSummary ?? m(msg`Could not install ${{ name: app.name }}. Try again.`),
        retry: () => void acquire(app, input, modId, true),
      });
    }
    if (!stillHere()) return "superseded" as const;
    const rawReason = formatLauncherError(error, m(msg("Could not open this app. Try again.")));
    const blocked = nativeInstallRefusal(app.id, rawReason);
    const reason = blocked ? nativeInstallRefusalMessage(blocked) : rawReason;
    patch({
      error:
        app.id === t3App.id &&
        /^(?:T3 download failed|fetch failed|Failed to fetch)\b/i.test(reason)
          ? m(msg`Could not download ${{ name: app.name }}`)
          : reason,
      retry: () => void acquire(app, input, modId, true),
    });
    return "failed" as const;
  } finally {
    finishGet?.(getOutcome, errorCategory, downloadReason ? { downloadReason } : undefined);
    if (opening && session.opening === opening) patch({ opening: null });
    setGetStage(app.id, null);
    if (readiness) {
      readiness.resolve(false);
      openingForMods.delete(app.id);
    }
    if (!continuing)
      patch(parallel ? { getting: session.getting.filter((id) => id !== app.id) } : { busy: null });
  }
}
// A background build changes what will load next. Never reload a live document or chat.
// Track the difference on this tab only. Undoing a change cancels its pending flag.
export function noteModChanges(
  changes: readonly { appId: string; id: string; update?: boolean }[],
) {
  if (!changes.length) return;
  const tabs = session.tabs.map((tab) => {
    if (browserMailTab(tab)) return tab;
    const relevant = changes.filter(
      ({ appId }) => appId === (tab.photo ? "photocraft" : tab.app.id),
    );
    if (!relevant.length) return tab;
    const pendingMods = new Set(tab.pendingMods);
    const updatedMods = new Set(tab.updatedMods);
    // The next requested change can refresh normally. Until that reload settles,
    // even undoing it won't put the saved app back in sync with the running trial.
    for (const { id, update } of relevant) {
      const replacesTrial = id !== cancelledTrial && pendingMods.delete(cancelledTrial);
      if (replacesTrial) updatedMods.delete(cancelledTrial);
      // An update leaves the mod installed but changes its code, so no later change gives the
      // frame back the code it runs. Such a change stays pending until a reload settles it.
      if (update || replacesTrial) {
        pendingMods.add(id);
        updatedMods.add(id);
      } else if (pendingMods.has(id) && !updatedMods.has(id)) {
        pendingMods.delete(id);
      } else {
        if (!pendingMods.has(id)) updatedMods.delete(id);
        pendingMods.add(id);
      }
    }
    return { ...tab, pendingMods, updatedMods };
  });
  if (tabs.some((tab, index) => tab !== session.tabs[index])) patch({ tabs });
}

// Tabs whose frame reports its own first paint after a reload. Others count as loaded at once.
const paintedFrames = new Map<string, number>();

export function trackFramePaint(appId: string) {
  paintedFrames.set(appId, (paintedFrames.get(appId) ?? 0) + 1);
  return () => {
    const count = (paintedFrames.get(appId) ?? 1) - 1;
    if (count) paintedFrames.set(appId, count);
    else paintedFrames.delete(appId);
  };
}

// What the loaded frame itself reported. A tab's address is only a request; a paint from the
// exact frame the tab shows now (same address, same open) is the evidence that the guest is up.
const paintReceipts = new Map<string, { generation: number; url: string }>();

export function framePainted(appId: string, url: string) {
  const receipt = paintReceipts.get(appId);
  return !!receipt && receipt.generation === tabGeneration(appId) && receipt.url === url;
}

/** A new document is loading in the frame, so an earlier paint no longer vouches for it. */
export function forgetFramePaint(appId: string) {
  paintReceipts.delete(appId);
}

/** The guest answered that it painted. Only this, never a timeout, vouches for it. */
export function noteGuestVerified(appId: string, url: string) {
  // A late answer from a guest the tab has already left must not vouch for the one it shows now.
  if (session.tabs.some((tab) => tab.app.id === appId && tab.url === url))
    paintReceipts.set(appId, { generation: tabGeneration(appId), url });
}

/** The frame showing `url` is done loading, so the changes it reloaded for are on screen. */
export function noteFramePainted(appId: string, url: string) {
  const tabs = session.tabs.map((tab) =>
    tab.app.id === appId && tab.url === url && tab.loadingMods?.size
      ? { ...tab, loadingMods: new Set<string>() }
      : tab,
  );
  if (tabs.some((tab, index) => tab !== session.tabs[index])) patch({ tabs });
}

/**
 * Resolves true once every tab that held `changeId` painted it. A change no tab held, a closed
 * tab or `timeoutMs` passing resolves false: nothing on screen shows the change.
 */
export function waitForModLoaded(changeId: string, timeoutMs: number) {
  const holds = (tab: Tab) => !!(tab.pendingMods?.has(changeId) || tab.loadingMods?.has(changeId));
  const holders = session.tabs.filter(holds).map((tab) => tab.app.id);
  if (!holders.length) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    const stop = subscribe(() => {
      if (holders.some((id) => !session.tabs.some((tab) => tab.app.id === id))) finish(false);
      else if (!session.tabs.some(holds)) finish(true);
    });
    const timer = setTimeout(() => finish(false), timeoutMs);
    function finish(value: boolean) {
      stop();
      clearTimeout(timer);
      resolve(value);
    }
  });
}

const t3ReloadListeners = new Set<() => void>();

export function subscribeT3Reload(listener: () => void) {
  t3ReloadListeners.add(listener);
  return () => {
    t3ReloadListeners.delete(listener);
  };
}

export function didReloadT3(expected?: ReadonlySet<string>) {
  const tab = session.tabs.find((item) => item.app.id === t3App.id);
  if (!tab?.pendingMods?.size || (expected && expected !== tab.pendingMods)) return;
  // Publish the new document before setTabEdition resolves waitForModLoaded.
  for (const listener of t3ReloadListeners) listener();
  setTabEdition(t3App.id, tab.url);
}

/**
 * A frame reloaded onto the saved edition, which already holds `loaded`. Those changes are no
 * longer pending, but a change noted since then still is: it is not in the loaded edition.
 */
export function settleTabMods(id: string, loaded: ReadonlySet<string>) {
  const tabs = session.tabs.map((tab) => {
    if (tab.app.id !== id || !tab.pendingMods?.size) return tab;
    const pendingMods = new Set([...tab.pendingMods].filter((mod) => !loaded.has(mod)));
    return pendingMods.size === tab.pendingMods.size ? tab : { ...tab, pendingMods };
  });
  if (tabs.some((tab, index) => tab !== session.tabs[index])) patch({ tabs });
}

/**
 * `painted`: the caller already saw the new frame on screen, as a staged swap does.
 * `loaded`: only these pending changes were in the frame, so a newer one stays pending.
 */
export function setTabEdition(
  id: string,
  url: string,
  version?: string,
  painted = false,
  loaded?: ReadonlySet<string>,
) {
  const current = session.tabs.find((tab) => tab.app.id === id);
  if (!current) return;
  const nextVersion = version ?? current.version;
  const installed = session.library.installed[id];
  const loadingMods =
    painted || !paintedFrames.has(id)
      ? new Set<string>()
      : new Set([...(current.loadingMods ?? []), ...(current.pendingMods ?? [])]);
  patch({
    tabs: session.tabs.map((tab) =>
      tab.app.id === id
        ? {
            ...tab,
            url,
            version: nextVersion,
            pendingMods: loaded
              ? new Set([...(tab.pendingMods ?? [])].filter((mod) => !loaded.has(mod)))
              : new Set<string>(),
            loadingMods,
          }
        : tab,
    ),
    ...(installed && installed.version !== nextVersion
      ? {
          library: {
            ...session.library,
            installed: {
              ...session.library.installed,
              [id]: { ...installed, version: nextVersion, checkedAt: Date.now() },
            },
          },
        }
      : {}),
  });
}

// Photo copies use their own tab ids but share PhotoCraft's package origin.
export function packageTab(tabs: readonly Tab[], id: string) {
  return tabs.find((tab) => tab.app.id === id || (id === "photocraft" && tab.photo));
}

export async function packageHistory(app: ArtcraftApp) {
  if (!app.web || !runtime?.status || !runtime.rollback) return;
  const { id } = app;
  const before = session.library.installed[id];
  const {
    version,
    sha256,
    previousVersion,
    previousSha256,
    canRollback,
    skippedSha256,
    sourceVersion,
    rollbackBlockedReason,
  } = await runtime.status(id);
  const { library } = session;
  const saved = library.installed[id];
  if (
    !saved ||
    !version?.trim() ||
    saved.version !== before?.version ||
    saved.checkedAt !== before.checkedAt
  )
    return;
  if (version !== saved.version) {
    // A verified fallback records the failed archive as skipped. Older desktops may
    // instead report stale history for the failed version, which must not replace it.
    if (skippedSha256 && !canRollback && !packageTab(session.tabs, id)) {
      patch({
        library: { ...library, installed: { ...library.installed, [id]: { ...saved, version } } },
      });
    }
    return;
  }
  const mismatch = !!sourceVersion && sourceVersion !== version;
  const sameVersion = previousVersion?.trim() === version;
  const distinctPackage =
    !!previousVersion?.trim() &&
    (sameVersion
      ? Boolean(sha256 && previousSha256 && sha256 !== previousSha256)
      : !sha256 || !previousSha256 || sha256 !== previousSha256);
  const restorable = canRollback && !rollbackBlockedReason && !mismatch && distinctPackage;
  return {
    version,
    sourceVersion,
    mismatch,
    rollbackBlockedReason,
    previousVersion: restorable ? previousVersion : undefined,
    previousSha256: restorable ? previousSha256 : undefined,
  };
}

type PackageResult = typeof AppManageResult.Type;
const packageMessages = {
  busy: "An open document or another operation is using this app. Do not close it.",
  changed: "The requested version changed. Inspect its current state before continuing.",
  blocked: "Saved edits or an active source change prevent switching versions. Keep them intact.",
  verified: "Verified the installed package.",
  failed: "The package could not be verified. Check the installed version and retained copy.",
};

type ScheduledAttempt = { readonly sha256: string; readonly at: number };
const scheduledUpdateAttemptKey = "agent-native:launcher-update-attempt:v1";
const scheduledUpdateAttempts = new Map<string, ScheduledAttempt>();

function parseScheduledAttempts(raw: string | null): {
  readonly data: Record<string, ScheduledAttempt>;
  readonly repaired: boolean;
} {
  if (!raw) return { data: {}, repaired: false };
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { data: {}, repaired: true };
    }
    const data: Record<string, ScheduledAttempt> = {};
    let repaired = false;
    for (const [key, value] of Object.entries(parsed)) {
      if (
        value &&
        typeof value === "object" &&
        typeof (value as { sha256?: unknown }).sha256 === "string" &&
        typeof (value as { at?: unknown }).at === "number" &&
        Number.isFinite((value as { at?: unknown }).at)
      ) {
        data[key] = {
          sha256: (value as { sha256: string }).sha256,
          at: (value as { at: number }).at,
        };
      } else {
        repaired = true;
      }
    }
    return { data, repaired };
  } catch {
    return { data: {}, repaired: true };
  }
}

function readScheduledAttempt(id: string) {
  const cached = scheduledUpdateAttempts.get(id);
  if (cached) return cached;
  try {
    const entry = parseScheduledAttempts(localStorage.getItem(scheduledUpdateAttemptKey)).data[id];
    if (entry) {
      scheduledUpdateAttempts.set(id, entry);
      return entry;
    }
  } catch {
    // Ignore unreadable localStorage; the memory map still bounds retries in this session.
  }
  return undefined;
}

function writeScheduledAttempt(id: string, entry?: ScheduledAttempt) {
  const hadCached = scheduledUpdateAttempts.has(id);
  if (entry) scheduledUpdateAttempts.set(id, entry);
  else scheduledUpdateAttempts.delete(id);
  try {
    const raw = localStorage.getItem(scheduledUpdateAttemptKey);
    if (!entry && !hadCached && !raw) return;
    const { data, repaired } = parseScheduledAttempts(raw);
    if (!entry && !repaired && !(id in data)) return;
    if (entry) data[id] = entry;
    else delete data[id];
    localStorage.setItem(scheduledUpdateAttemptKey, JSON.stringify(data));
  } catch {
    // Ignore storage failures; the in-memory throttle still prevents retry loops.
  }
}

async function schedulePackageUpdate(app: ArtcraftApp) {
  const saved = session.library.installed[app.id];
  if (!saved || !app.web || !runtime?.status || saved.schedule === "manual" || appBusy(app.id))
    return;
  const interval = (saved.schedule === "daily" ? 1 : 7) * 86_400_000;
  const now = Date.now();
  const priorAttempt = readScheduledAttempt(app.id);
  const lastAttempt =
    priorAttempt?.sha256 === app.web.sha256 && now >= priorAttempt.at
      ? Math.max(saved.checkedAt, priorAttempt.at)
      : saved.checkedAt;
  if (now >= lastAttempt && now - lastAttempt < interval) return;
  const status = await runtime.status(app.id).catch(() => null);
  if (
    !status?.version ||
    saved !== session.library.installed[app.id] ||
    status.version !== saved.version ||
    status.skippedSha256 === app.web.sha256 ||
    status.skippedVersion === app.web.version ||
    packageTab(session.tabs, app.id)
  )
    return;
  if (
    status.version === app.web.version &&
    (status.sha256 ? status.sha256 === app.web.sha256 : !status.skippedSha256)
  )
    return;
  writeScheduledAttempt(app.id, { sha256: app.web.sha256, at: Date.now() });
  const result = await requestPackageChange(app, undefined, saved);
  if (result?.status === "ok") writeScheduledAttempt(app.id);
}

export async function confirmPackageRestore(
  app: ArtcraftApp,
  version: string,
  sourceVersion?: string,
  sameVersion = false,
) {
  const { requestConfirmDialog } = await import("~/confirmDialog");
  return requestConfirmDialog(
    sameVersion
      ? m(msg`Restore the previous version of ${{ name: app.name }}?`)
      : sourceVersion
        ? m(
            msg`Restore ${{ name: app.name }} and your saved source build to ${{ version }}? This switches to the edits saved for that version.`,
          )
        : m(
            msg`Restore ${{ name: app.name }} to ${{ version }}? Your mod settings will stay in place. Use Check now to install this update again.`,
          ),
    { variant: "default" },
  );
}

type Restore = {
  version: string;
  sha256?: string | undefined;
  sourceVersion?: string | undefined;
};
export async function requestPackageChange(
  app: ArtcraftApp,
  restore?: Restore,
  automatic?: Install,
  router?: AnyRouter,
) {
  const before = session.library.installed[app.id];
  if (!before) return;
  const { openWaitingInstall, runBackgroundAction } = await import("./backgroundAction");
  if (router && (await openWaitingInstall(router, app.id))) return;
  if (appBusy(app.id) || packageTab(session.tabs, app.id)) return;
  const result = await runBackgroundAction({
    appId: app.id,
    action: restore ? "restore" : "update",
    title: restore
      ? restore.version === before.version
        ? m(msg("Restore previous version"))
        : m(msg`Restore ${{ version: restore.version }}`)
      : m(msg`Update ${{ name: app.name }}`),
    retryable: !restore,
    execute: (signal) => applyPackageChange(app, signal, restore, automatic, before),
  });
  if (router && result.status === "busy") await openWaitingInstall(router, app.id);
  if (!automatic && result.status === "unavailable")
    patch({
      error:
        globalThis.navigator?.onLine === false
          ? m(msg("Check your connection."))
          : m(msg("Connect AI to continue.")),
      retry: undefined,
    });
  return result;
}

export async function applyPackageChange(
  app: ArtcraftApp,
  signal: AbortSignal,
  restore?: Restore,
  automatic?: Install,
  before = session.library.installed[app.id],
): Promise<PackageResult> {
  const { id } = app;
  const blocked = () => appBusy(id) || !!packageTab(session.tabs, id);
  const stale = () =>
    signal.aborted ||
    !before ||
    before !== session.library.installed[id] ||
    (automatic && automatic !== before);
  if (!app.web || !runtime?.status || stale())
    return { status: "unavailable", message: packageMessages.changed };
  if (blocked()) return { status: "busy", message: packageMessages.busy };
  changingPackages.add(id);
  if (!automatic) patch({ error: "" });
  try {
    if (restore) {
      const history = await packageHistory(app);
      if (history?.rollbackBlockedReason || history?.mismatch)
        return { status: "busy", message: packageMessages.blocked };
      if (
        !runtime.rollback ||
        history?.previousVersion !== restore.version ||
        (restore.sha256 && history?.previousSha256 !== restore.sha256) ||
        history.sourceVersion !== restore.sourceVersion
      )
        return { status: "unavailable", message: packageMessages.changed };
    }
    if (stale() || packageTab(session.tabs, id))
      return { status: "busy", message: packageMessages.changed };
    const result = restore
      ? restore.sha256
        ? await runtime.rollback!(id, restore.version, restore.sha256)
        : await runtime.rollback!(id, restore.version)
      : await runtime.ensure(id, automatic?.schedule ?? "now", before!.version);
    const after = await runtime.status(id);
    const expected = restore?.version ?? app.web.version;
    if (!restore && after.skippedSha256 === app.web.sha256 && after.sha256 !== app.web.sha256)
      return { status: "busy", message: packageMessages.blocked };
    if (
      after.version !== result.version ||
      result.version !== expected ||
      (restore
        ? restore.sha256 && after.sha256 !== restore.sha256
        : after.sha256 && after.sha256 !== app.web.sha256) ||
      (after.sourceVersion && after.sourceVersion !== expected) ||
      !session.library.installed[id]
    )
      return { status: "failed", message: packageMessages.failed };
    rememberInstall(app, result);
    if (session.library.installed[id]?.version !== expected)
      return { status: "failed", message: packageMessages.failed };
    writeScheduledAttempt(id);
    return {
      status: "ok",
      message: packageMessages.verified,
      version: expected,
      installed: true,
    };
  } catch (error) {
    const detail = formatLauncherError(error, "");
    if (!automatic)
      patch({
        error: /^(Keep or discard |Could not merge saved |Source editing is pinned )/.test(detail)
          ? detail
          : restore
            ? m(msg("Could not restore this version."))
            : m(msg`Couldn’t update ${{ name: app.name }}`),
        retry: undefined,
      });
    return {
      status: "failed",
      message: /merge|preview|edits/i.test(detail)
        ? packageMessages.blocked
        : packageMessages.failed,
    };
  } finally {
    changingPackages.delete(id);
  }
}

// Hold the exact receipt the user confirmed. Another Get can replace it while
// a dialog or a recovery chat is open, even at the same version.
export function removalReceipt(id: string) {
  return session.library.installed[id];
}

export async function removeEditor(
  app: ArtcraftApp,
  verify?: () => Promise<boolean>,
  onFailure?: (message: string) => void,
) {
  const receipt = removalReceipt(app.id);
  if (session.busy || appBusy(app.id)) return false;
  clearInstallFailure(app.id);
  patch({ busy: app.id, error: "" });
  // A refused removal must leave the native pane or source document open.
  const sourceEditor = nativeMailCraft(app.id) || (canOpenSourceEdition(app) && !opensWebsite(app));
  const closeAfterRemoval = sourceEditor || isNativeApp(app);
  if (!closeAfterRemoval) {
    if (isAppTab(app.id)) {
      if (liveTab(app.id) && !(await closeAppTab(app.id, { force: true }))) {
        patch({ busy: null });
        return false;
      }
    } else closeEditor(app.id);
  }
  try {
    if (app.id === t3App.id) {
      await closingT3;
      await source({ action: "t3Remove" });
    } else if (app.id === studioApp.id) await source({ action: "studioRemove" });
    else if (app.id === plannotator.id) await source({ action: "reviewRemove" });
    else if (app.id === opencodeApp.id) await source({ action: "opencodeRemove" });
    else if (usesLocalWeb(app.id)) await source({ action: "localWebRemove", id: app.id });
    else if (isDeveloperToolApp(app.id))
      await source({ action: "developerToolRemove", id: app.id });
    else if (app.id === appflowyApp.id) await source({ action: "appflowyRemove" });
    else if (app.id === mailspringApp.id) await source({ action: "mailspringRemove" });
    else if (app.id === dbeaverApp.id) await source({ action: "dbeaverRemove" });
    else if (isExternalNativeApp(app)) await source({ action: "nativeExternalRemove", id: app.id });
    else if (sourceEditor || app.web || isolatedSourceTabs.has(app.id)) {
      if (!runtime) throw new Error(m(msg("Could not remove this app.")));
      await runtime.remove(app.id);
    }
    const library = session.library;
    if (library.installed[app.id] !== receipt || (verify && !(await verify())))
      throw new Error(m(msg("Could not verify that all mods were removed. Try again.")));
    // Another app can finish installing while its sibling is being checked.
    const latest = session.library;
    if (latest.installed[app.id] !== library.installed[app.id])
      throw new Error(m(msg("This app changed. Try again.")));
    const installed = { ...latest.installed };
    delete installed[app.id];
    patch(
      {
        busy: null,
        library: {
          ...latest,
          installed,
          pins: latest.pins.filter((v) => v !== app.id),
          recent: latest.recent.filter((v) => v !== app.id),
        },
      },
      { requireSave: true },
    );
    if (isAppInstalled(app.id)) return false;
    forgetPendingInstalls(app.id);
    writeScheduledAttempt(app.id);
    const link = personalLinkKey(app.id);
    if (localStorage.getItem(link)) localStorage.removeItem(link);
    window.dispatchEvent(new Event("launcher-mods-changed"));
    if (closeAfterRemoval) {
      if (isAppTab(app.id)) {
        if (liveTab(app.id)) await closeAppTab(app.id, { force: true });
      } else closeEditor(app.id);
    }
    if (receipt) trackAppRemoved(app.id);
    return true;
  } catch (error) {
    if (isNativeApp(app) && nativeRemovalBlocked(app, error)) {
      patch({ busy: null, error: uninstallQuitMessage(app) });
      return "busy" as const;
    }
    const fallback = m(msg("Could not remove this app."));
    const detail = formatLauncherError(error, fallback);
    // Keep filesystem paths and command output out of the notification.
    const message = /[\\/\r\n]/.test(detail) ? fallback : detail;
    patch({ busy: null, error: message });
    onFailure?.(message);
    return false;
  }
}

export async function openPhotoCopy(file: File) {
  const app = editors.find((a) => a.id === "photocraft");
  if (
    session.busy ||
    !runtime ||
    !app ||
    app.web?.version !== "0.24.6" ||
    session.active !== "figcraft"
  )
    throw Error();
  const started = selection;
  const { url, version } = await runtime.ensure(app.id, "manual");
  if (
    session.busy ||
    started !== selection ||
    url !== window.location.protocol + "//photocraft.artcraft.invalid/" ||
    version !== app.web.version
  )
    throw Error();
  const copy = { ...app, id: "photo-copy-" + started, name: file.name };
  patch({ tabs: [...session.tabs, { app: copy, url, version, photo: file }] });
  setEditor(copy.id, true);
}
