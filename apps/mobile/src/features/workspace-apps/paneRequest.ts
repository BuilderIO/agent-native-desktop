import { resolveWorkspaceAppPath } from "@t3tools/contracts/workspaceAppPath";
import {
  type WorkspaceAppPaneInput,
  type WorkspaceAppPaneResult,
} from "@t3tools/contracts/agentNativeApps";

import { WORKSPACE_APP_SCREEN_LIMIT } from "./guestScript";

/** The signed-in page of a hosted app, shown in this thread's companion. */
export interface PaneGuest {
  readonly evaluate: (expression: string) => Promise<unknown>;
}

export interface PaneHost {
  /** Shows the app on `url` and resolves with its page once loaded; null when it never mounted. */
  readonly show: (target: {
    readonly app: string;
    readonly name: string;
    readonly baseUrl: string;
    readonly url: string;
    /** No path was asked for: anywhere inside the app counts as already there. */
    readonly wholeApp: boolean;
    /** The person chose this page: an item or view open on top of it is not already there. */
    readonly exact?: boolean;
  }) => Promise<PaneGuest | null>;
  /** The loaded page for this app, without changing what is shown. */
  readonly mounted: (baseUrl: string) => PaneGuest | null;
}

interface Snapshot {
  readonly url: string;
  readonly title: string;
  readonly screen: string;
  readonly contentKey: string;
  readonly busy: boolean;
  readonly signIn: boolean;
  readonly textLength: number;
}

const MIN_TEXT = 40;
const call = (baseUrl: string) => JSON.stringify(baseUrl);
const snapshotOf = async (guest: PaneGuest, baseUrl: string) =>
  (await guest.evaluate(
    `window.__anWorkspace.screen(${call(baseUrl)}, ${WORKSPACE_APP_SCREEN_LIMIT})`,
  )) as Snapshot;
const settle = (guest: PaneGuest, baseUrl: string, previous?: string, timeoutMs?: number) =>
  guest.evaluate(
    `window.__anWorkspace.settle(${call(baseUrl)}, ${WORKSPACE_APP_SCREEN_LIMIT}, ${JSON.stringify(previous)}, ${timeoutMs ?? 2500})`,
  );

/** Answers one pane request the way the desktop's pane does, on the phone's companion. */
export async function runPaneRequest(
  input: WorkspaceAppPaneInput,
  appName: string,
  host: PaneHost,
): Promise<WorkspaceAppPaneResult> {
  const fail = (
    code: "pane_not_available" | "navigation_failed" | "sign_in_required" | "invalid_request",
    message: string,
  ): WorkspaceAppPaneResult => ({ app: input.app, status: "error", code, message });
  if (input.operation === "claimTab")
    return fail("pane_not_available", "The phone's pane takes its tab through the path instead.");
  if (input.operation === "readContext")
    return fail(
      "pane_not_available",
      "Background calendar identity reads require a connected desktop.",
    );
  if (input.click !== undefined || input.type !== undefined)
    return fail(
      "invalid_request",
      "Clicking and typing in the app are not available on the phone yet. Use the app's tools.",
    );

  if (input.toolDone && input.path === undefined) {
    const guest = host.mounted(input.baseUrl);
    if (!guest)
      return fail(
        "pane_not_available",
        "The write succeeded; no mounted pane is available to refresh.",
      );
    try {
      const previous = (await snapshotOf(guest, input.baseUrl)).contentKey;
      await guest.evaluate(`window.__anWorkspace.toolDone(${JSON.stringify(input.toolDone)})`);
      await settle(guest, input.baseUrl, previous);
      const current = await snapshotOf(guest, input.baseUrl);
      return { app: input.app, url: current.url, title: current.title, screen: current.screen };
    } catch {
      return fail(
        "pane_not_available",
        "The write succeeded; its mounted pane could not be refreshed.",
      );
    }
  }

  let url: string;
  try {
    url = resolveWorkspaceAppPath(input.baseUrl, input.path);
  } catch {
    return fail("invalid_request", "That path is outside this app.");
  }
  try {
    const guest = await host.show({
      app: input.app,
      name: appName,
      baseUrl: input.baseUrl,
      url,
      wholeApp: input.path === undefined,
    });
    if (!guest)
      return fail(
        "navigation_failed",
        "The app is still loading in the pane. Retry opening it now.",
      );
    let current = await snapshotOf(guest, input.baseUrl);
    if (current.signIn)
      return fail(
        "sign_in_required",
        "The visible app requires sign-in. No credentials were entered.",
      );
    if (current.busy || current.textLength < MIN_TEXT) {
      await settle(guest, input.baseUrl);
      current = await snapshotOf(guest, input.baseUrl);
    }
    if (current.signIn)
      return fail(
        "sign_in_required",
        "The visible app requires sign-in. No credentials were entered.",
      );
    if (current.busy || current.textLength < MIN_TEXT)
      return fail(
        "navigation_failed",
        "The requested page did not render in the visible pane. Retry opening it.",
      );
    return { app: input.app, url: current.url, title: current.title, screen: current.screen };
  } catch {
    return fail("navigation_failed", "The visible app could not be read. Retry opening it.");
  }
}
