import type * as Electron from "electron";

export const DEVELOPER_TOOL_APP_IDS = ["chrome-devtools", "storybook"] as const;

export type DeveloperToolAppId = (typeof DEVELOPER_TOOL_APP_IDS)[number];

export function isDeveloperToolAppId(value: unknown): value is DeveloperToolAppId {
  return typeof value === "string" && (DEVELOPER_TOOL_APP_IDS as readonly string[]).includes(value);
}

export type DeveloperToolDockMode = "right" | "bottom";
export type DeveloperToolPresentation = "tab" | "window";
export type DeveloperToolViewportPreset = "desktop" | "tablet" | "mobile";

export interface DeveloperToolModDefinition {
  readonly id: string;
  readonly name: string;
  readonly description: string;
}

export interface DeveloperToolModState extends DeveloperToolModDefinition {
  readonly enabled: boolean;
}

export const DEVELOPER_TOOL_MODS: Readonly<
  Record<DeveloperToolAppId, readonly DeveloperToolModDefinition[]>
> = {
  "chrome-devtools": [
    {
      id: "responsive-bar",
      name: "Responsive Viewport Bar",
      description:
        "Switch the inspected page between 390px mobile, 768px tablet, and full width from the top bar, and check whether the page overflows sideways.",
    },
    {
      id: "quick-ports",
      name: "Quick Dev Server Presets",
      description:
        "Fill common local framework URLs (Vite, Next.js, Astro, Storybook) in one click without port scanning.",
    },
  ],
  storybook: [
    {
      id: "story-jump",
      name: "Quick Story Jump",
      description:
        "Jump straight to any story from your local Storybook index directly from the top bar, and check whether the page overflows sideways.",
    },
    {
      id: "viewport-bar",
      name: "Responsive Viewport Bar",
      description:
        "Preview stories at 390px mobile, 768px tablet, or full width from the Storybook top bar, and check whether a story overflows sideways.",
    },
  ],
};

export interface StorybookStoryEntry {
  readonly id: string;
  readonly title: string;
  readonly name: string;
}

export interface ValidatedLoopbackTarget {
  readonly url: string;
  readonly origin: string;
  readonly host: "127.0.0.1" | "localhost" | "[::1]";
  readonly port: number;
}

export interface StorybookCheckResult {
  readonly url: string;
  readonly origin: string;
  readonly ok: boolean;
  readonly protocol: "v5" | "v3" | "iframe" | null;
  readonly storyCount: number;
  readonly stories?: readonly StorybookStoryEntry[] | undefined;
  readonly error?: string | undefined;
}

export interface DeveloperToolTabHandle {
  open(owner: Electron.WebContents): Promise<{ readonly version: string }>;
  bounds(owner: Electron.WebContents, rect: Electron.Rectangle | null): void;
  capture(owner: Electron.WebContents): Electron.WebContents | undefined;
  close(): Promise<void>;
  remove(): Promise<void>;
}

export interface CreateDeveloperToolsAppsOptions {
  /** Host shell, T3 server, or launcher loopback origins that developer tools may never target. */
  readonly blockedOrigins?: readonly string[] | (() => readonly string[]) | undefined;
  /** Override path to `agent-native/upstream/mods` (defaults to bundled or repo path). */
  readonly modsRoot?: string | undefined;
  /** Optional fetch implementation for explicit user-initiated Storybook verification. */
  readonly fetchImpl?: typeof fetch | undefined;
  /** Set false in headless tests so isolated BrowserWindows never steal OS focus. */
  readonly showWindows?: boolean | undefined;
  /** Optional notification hook when a tab stops unexpectedly. */
  readonly onTabStopped?:
    | ((id: DeveloperToolAppId, owner: Electron.WebContents) => void)
    | undefined;
}

export interface DeveloperToolsAppsController {
  readonly tabs: ReadonlyMap<DeveloperToolAppId, DeveloperToolTabHandle>;
  mods(id: DeveloperToolAppId): Promise<readonly DeveloperToolModState[]>;
  setMod(
    id: DeveloperToolAppId,
    modId: string,
    enabled: boolean,
  ): Promise<readonly DeveloperToolModState[]>;
  dispose(): Promise<void>;
}
