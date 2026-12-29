import {
  MAC_FOLDER_ACCESS_SETTINGS_URL,
  MAC_PERMISSION_SETTINGS_URLS,
} from "../permissions/MacPermission.ts";
import {
  isLocalEditorFileUrl,
  REMOTE_CAPABLE_EDITOR_IDS,
  remoteSchemeForEditor,
} from "@t3tools/contracts/editor";
import type { SystemSettingsPane } from "@t3tools/contracts/ipc";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as Electron from "electron";

import { openInPinnedBrowserProfile, pinnedBrowserProfileDir } from "./PinnedBrowserProfile.ts";

// Remote editor deep links and local editor file links must reach the OS handler.
const SAFE_WEB_PROTOCOLS = new Set(["http:", "https:"]);
const REMOTE_EDITOR_PROTOCOLS = new Set(
  REMOTE_CAPABLE_EDITOR_IDS.flatMap((id) => {
    const scheme = remoteSchemeForEditor(id);
    return scheme === undefined ? [] : [`${scheme}:`];
  }),
);

// "Use Agent-Native in another app" opens these apps (apps/web/src/components/mcp/mcpApps.ts). Match
// each exact link shape the wizard sends, never a whole scheme.
const isAppLaunchUrl = (url: URL) =>
  url.protocol === "grokbot:" &&
  url.host === "app" &&
  url.pathname === "/v1/prompt" &&
  url.username.length === 0 &&
  url.password.length === 0 &&
  url.hash.length === 0 &&
  [...url.searchParams.keys()].join() === "text";

// Agent-Native share links (buildAgentShareDeepLink) hand a prompt to Claude or Codex. Match only
// those exact destinations with a single non-empty `q`.
const AGENT_SHARE_DESTINATIONS = new Set([
  "claude:claude.ai/new",
  "claude:code/new",
  "codex:threads/new",
]);

const isAgentShareUrl = (url: URL) =>
  AGENT_SHARE_DESTINATIONS.has(`${url.protocol.slice(0, -1)}:${url.host}${url.pathname}`) &&
  url.username.length === 0 &&
  url.password.length === 0 &&
  url.port.length === 0 &&
  url.hash.length === 0 &&
  [...url.searchParams.keys()].join() === "q" &&
  (url.searchParams.get("q") ?? "").length > 0;

function parseAgentShareUrl(rawUrl: unknown): Option.Option<string> {
  if (typeof rawUrl !== "string") return Option.none();
  try {
    const url = new URL(rawUrl);
    return isAgentShareUrl(url) ? Option.some(url.href) : Option.none();
  } catch {
    return Option.none();
  }
}

export function handleAgentShareNavigation(
  rawUrl: unknown,
  preventDefault: () => void,
  openExternal: (url: string) => void,
): boolean {
  const agentShareUrl = parseAgentShareUrl(rawUrl);
  if (Option.isNone(agentShareUrl)) return false;
  preventDefault();
  openExternal(agentShareUrl.value);
  return true;
}

// Zed embeds [user@]host in the path; reject passwords and ports there.
const ZED_SSH_PATHNAME = /^\/(?:[^/@:]+@)?[^/@:]+\/.*$/;

const isRemoteEditorUrl = (url: URL) =>
  REMOTE_EDITOR_PROTOCOLS.has(url.protocol) &&
  url.username.length === 0 &&
  url.password.length === 0 &&
  (url.protocol === "zed:"
    ? url.host === "ssh" && ZED_SSH_PATHNAME.test(url.pathname)
    : url.protocol === "jetbrains:"
      ? url.host === "gateway" &&
        url.pathname === "/ssh/environment" &&
        (url.searchParams.get("h") ?? "").length > 0
      : url.host === "vscode-remote" &&
        url.pathname.startsWith("/ssh-remote+") &&
        url.pathname.length > "/ssh-remote+".length);

export function parseSafeExternalUrl(rawUrl: unknown): Option.Option<string> {
  if (typeof rawUrl !== "string") {
    return Option.none();
  }

  try {
    const url = new URL(rawUrl);
    if (
      process.env.AGENT_NATIVE_DESKTOP_SMOKE === "1" &&
      (url.protocol === "http:" || url.protocol === "https:") &&
      !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
    )
      return Option.none();
    return SAFE_WEB_PROTOCOLS.has(url.protocol) ||
      isAppLaunchUrl(url) ||
      isAgentShareUrl(url) ||
      isRemoteEditorUrl(url) ||
      isLocalEditorFileUrl(url)
      ? Option.some(url.href)
      : Option.none();
  } catch {
    return Option.none();
  }
}

/** Links that open in the browser, for callers such as popups that carry no identity. */
export const parseWebExternalUrl = (rawUrl: unknown): Option.Option<string> =>
  Option.filter(parseSafeExternalUrl(rawUrl), (url) =>
    SAFE_WEB_PROTOCOLS.has(new URL(url).protocol),
  );

export class ElectronShell extends Context.Service<
  ElectronShell,
  {
    readonly openExternal: (rawUrl: unknown) => Effect.Effect<boolean>;
    readonly openSystemSettings: (pane: SystemSettingsPane) => Effect.Effect<boolean>;
    readonly copyText: (text: string) => Effect.Effect<void>;
    /** Selects the file in Finder, Explorer or the file manager. */
    readonly showItemInFolder: (path: string) => Effect.Effect<void>;
    /** Moves to the Trash, so the user can put it back; false when the OS refuses. */
    readonly trashItem: (path: string) => Effect.Effect<boolean>;
  }
>()("@t3tools/desktop/electron/ElectronShell") {}

/** @public */
export const make = ElectronShell.of({
  openExternal: Effect.fn("ElectronShell.openExternal")(function (rawUrl) {
    return Option.match(parseSafeExternalUrl(rawUrl), {
      onNone: () => Effect.succeed(false),
      onSome: (externalUrl) =>
        Effect.promise(() => {
          const pinned = SAFE_WEB_PROTOCOLS.has(new URL(externalUrl).protocol)
            ? pinnedBrowserProfileDir()
            : undefined;
          return pinned === undefined
            ? Electron.shell.openExternal(externalUrl).then(
                () => true,
                () => false,
              )
            : openInPinnedBrowserProfile(externalUrl, pinned);
        }),
    });
  }),
  openSystemSettings: Effect.fn("ElectronShell.openSystemSettings")(function (pane) {
    return Effect.promise(() =>
      Electron.shell
        .openExternal(
          pane === "files-and-folders"
            ? MAC_FOLDER_ACCESS_SETTINGS_URL
            : MAC_PERMISSION_SETTINGS_URLS[pane],
        )
        .then(
          () => true,
          () => false,
        ),
    );
  }),
  copyText: Effect.fn("ElectronShell.copyText")(function (text) {
    return Effect.promise(() => Electron.clipboard.writeText(text).catch(() => undefined));
  }),
  showItemInFolder: Effect.fn("ElectronShell.showItemInFolder")(function (path) {
    return Effect.sync(() => Electron.shell.showItemInFolder(path));
  }),
  trashItem: Effect.fn("ElectronShell.trashItem")(function (path) {
    return Effect.promise(() =>
      Electron.shell.trashItem(path).then(
        () => true,
        () => false,
      ),
    );
  }),
});

export const layer = Layer.succeed(ElectronShell, make);
