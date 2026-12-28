import type { LocalWebMod } from "../../../../agent-native/upstream/packages/mods/desktop/localWeb/types.ts";
export type { LocalWebMod } from "../../../../agent-native/upstream/packages/mods/desktop/localWeb/types.ts";
// A local web app is data: where to get it, how to start it, and what to add. The runner in
// LocalWebApp.ts owns download, verification, the private profile, the private socket, the
// token gateway and the isolated tab, so a new app adds one manifest and no new plumbing.
import type { LocalWebId } from "@t3tools/shared/localWebApps";
import type { LocalWebPythonPackages } from "./LocalWebPython.ts";

// A direct file response from one GET route on this app's private gateway.
export interface ServerDownload {
  readonly path: string;
  readonly extension: string;
  readonly contentType: string;
  readonly filename: (query: URLSearchParams) => string | null;
}

export interface LocalWebRelease {
  readonly url: string;
  readonly bytes: number;
  readonly sha256: string;
  // Paths inside the archive to extract. `entry` must be one of them.
  readonly extract: readonly string[];
  // The file to run after extraction (relative to the staged folder).
  readonly entry: string;
  // Expected digest of `entry`. The runner re-checks it before every launch.
  readonly entrySha256: string;
  // Set only when the vendor signs with an Apple team. Unsigned builds rely on the pinned hashes.
  readonly teamId?: string;
}

export interface LocalWebLaunchContext {
  // Private Unix socket the app must listen on. Empty when `run.transport` is "loopback".
  readonly socket: string;
  // Ephemeral 127.0.0.1 TCP port allocated only when `run.transport` is "loopback".
  readonly port?: number;
  // The app's private profile. Everything it writes lives here and nowhere else.
  readonly profile: string;
  // The folder the pinned release was unpacked into. A Python app finds its packages here.
  readonly runtime: string;
  // A per-launch random secret, for apps that need a credential of their own.
  readonly secret: string;
  // The folder the person picked, for apps that work on a project. Undefined when none applies.
  readonly project?: string;
}

export interface LocalWebAssistantAction {
  readonly id: string;
  readonly label: string;
}

export interface LocalWebStaticSite {
  // Folder inside the unpacked runtime served over the private socket.
  readonly root: string;
  // The prior export keeps its own network permissions until the next launch.
  readonly previous?: { readonly version: string; readonly allowedReadOrigins?: readonly string[] };
  // Optional pnpm workspace export when upstream ships source instead of a prebuilt bundle.
  readonly build?: {
    readonly sourceRoot: string;
    readonly prereqFilters?: readonly string[];
    readonly prepare?: (source: string) => Promise<void>;
    readonly buildFilter: string;
    readonly outputDir: string;
    readonly env?: Readonly<Record<string, string>>;
  };
}

export interface LocalWebManifest {
  readonly id: LocalWebId;
  readonly name: string;
  readonly version: string;
  readonly repo: string;
  readonly license: string;
  // Oldest macOS version that can run the app, when an upstream dependency sets one.
  readonly minMacOS?: number;
  // Leave out x64 when upstream ships no Intel build.
  readonly release: { readonly arm64: LocalWebRelease; readonly x64?: LocalWebRelease };
  // For a Python app, `release` is the pinned interpreter and these two files are everything pip
  // installs on top of it, by hash. The interpreter is the entry that runs.
  readonly python?: LocalWebPythonPackages;
  // For a static client-side web app, the launcher serves `root` directly over the private socket.
  readonly staticSite?: LocalWebStaticSite;
  readonly run: {
    // Defaults to a private Unix socket. Opt into "loopback" only when the upstream app cannot
    // listen on a Unix socket; loopback apps must authenticate upstream requests per launch.
    readonly transport?: "socket" | "loopback";
    readonly args: (context: LocalWebLaunchContext) => readonly string[];
    // Layered over a clean environment whose home, config, cache and temp folders sit in the profile.
    readonly env?: (context: LocalWebLaunchContext) => Readonly<Record<string, string>>;
    // Folders to create inside the profile before the first start.
    readonly folders?: readonly string[];
    // Files to seed in the profile at first setup, by simple relative path. A file that already
    // exists is never touched, so the person's edits survive every later launch.
    readonly files?: (context: LocalWebLaunchContext) => Readonly<Record<string, string>>;
    // Starter files for the person to use or delete, by simple relative path. Each is written at most
    // once per profile: a file already present counts as seeded, and a deleted one stays deleted.
    readonly starters?: (context: LocalWebLaunchContext) => Readonly<Record<string, string>>;
    // The app is ready when this path answers 200 over its transport.
    readonly ready: string;
    // Optional headers for the readiness probe when `ready` requires per-launch authentication.
    readonly readyHeaders?: (context: LocalWebLaunchContext) => Readonly<Record<string, string>>;
    // The gateway adds these request headers on every upstream call, so the page never holds the
    // credential. A `cookie` value is merged into the page's own cookies.
    readonly upstreamHeaders?: (context: LocalWebLaunchContext) => Readonly<Record<string, string>>;
    // Cookies the gateway owns. The page never sends them and never receives them.
    readonly hiddenCookies?: readonly string[];
    // Where the tab opens, as a path and query on the gateway. Defaults to the front page.
    readonly startPath?: (context: LocalWebLaunchContext) => string;
    // Forward WebSocket upgrades (editors need them; note apps do not).
    readonly websockets?: boolean;
  };
  // Extra reach for the isolated tab. Without it the tab loads only its own gateway.
  readonly guest?: {
    readonly allowedReadOrigins?: readonly string[];
    readonly blobUrls?: boolean;
    // Direct downloads from the page, without installing the file picker.
    readonly downloadFilenames?: readonly string[];
    readonly allowBlobExport?: (name: string, mimeType: string) => boolean;
    readonly imageDataExtensions?: readonly ("png" | "jpeg" | "svg")[];
    readonly serverDownload?: ServerDownload;
    readonly saveExtensions?: readonly string[];
    readonly defaultSaveExtension?: string;
  };
  // A fix for the app's own page that is always added. It is not a mod: the person cannot turn it off.
  readonly pageFix?: string;
  // When true, emit pageFix as a blocking <script> in <head> so it runs before body scripts.
  readonly pageFixEarly?: boolean;
  // Actions the host offers in the tab's context menu on a text selection. Choosing one tells the
  // shell, which shows the person what would be sent and only sends after they confirm.
  readonly assistant?: { readonly actions: readonly LocalWebAssistantAction[] };
  // Built-in mods toggle independently; each enabled entry contributes its own gateway assets. stylesOnly applies to custom edits.
  readonly mods?: readonly LocalWebMod[];
  // What the assistant needs to know to restyle or extend this app, such as its page structure.
  readonly promptHint?: string;
  // Changes a person asks an assistant for may change styles only. A script is refused before it is
  // published and ignored when the app starts, for apps where a page script could reach settings.
  readonly stylesOnly?: boolean;
}
