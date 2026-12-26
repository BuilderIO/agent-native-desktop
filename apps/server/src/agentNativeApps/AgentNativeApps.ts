import {
  createAppManifestCache,
  type AppCapabilityManifest,
} from "../../../../agent-native/shell/appCapabilityManifest.ts";
import {
  isAppsListRequest,
  matchManifestIntent,
} from "../../../../agent-native/shell/intentRouter.ts";
import {
  AppCatalogSetInput,
  AppCatalogRow,
  type AppConnectResult,
  type WorkspaceAppPaneContext,
} from "@t3tools/contracts/agentNativeApps";
import { type ProviderInteractionMode, type RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { type OrchestrationV2ConversationMessage } from "@t3tools/contracts/orchestrationV2";
import { type ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import {
  sessionPaneWorkspace,
  DESKTOP_ORIGIN_ALLOWLIST,
  DESKTOP_WORKSPACES,
  LABS_ORIGIN,
  LABS_WORKSPACE_ID,
  workspaceRpcAppId,
  parseWorkspaceDispatchCatalog,
  normalizeWorkspaceOrigin,
  connectedWorkspaceId,
  isConnectedWorkspaceId,
  parseDispatchCatalog,
  resolveWorkspaceApps,
  type WorkspaceDescriptor,
} from "@agent-native/shell/appProfile";
import {
  parseAppUrlOverrides as parseSmokeAppUrlOverrides,
  appUrlOverrideGuardActive,
} from "@agent-native/shell/appUrlOverrides";
import * as SecureRandom from "effect/crypto/SecureRandom";
import {
  isTurnGrantApp,
  isTurnGrantTool,
  AppActionApprovalId,
  AppActionApprovalError,
  type AppActionApprovalDecisionInput,
  type AppActionApprovalListInput,
  type AppIntentRouteInput,
  type AppIntentRouteResult,
  type PendingAppActionApproval,
} from "@t3tools/contracts/agentNativeApps";
import { type ThreadId } from "@t3tools/contracts/baseSchemas";
import { appActionAsksThePerson, appToolIsUndeclaredWrite } from "./appActionApproval.ts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as ServerSettings from "../serverSettings.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";

import { appActionApprovalHeadline } from "@t3tools/shared/appActionApproval";
import { firstPartyStoreApps } from "@t3tools/shared/storeLink";
import * as AppActionApprovalState from "./AppActionApprovalState.ts";

import { appGuideToolReadonly, buildAppGuideContext, WORKSPACE_OWN_CALENDAR } from "./appGuides.ts";
import type { ProviderAdapterRuntimePolicy } from "@t3tools/provider-core/server/ProviderAdapter";
import { withReplicaSkill } from "./replicaSkill.ts";
import { withModAuthoringSkill } from "./modAuthoringSkill.ts";
import { appDateContext } from "./appDateContext.ts";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import {
  AgentNativeAppError,
  unreachableMessage,
  callAppTool,
  type AppToolCallResult,
  describeApp,
  mcpUrlFor,
  pollDeviceAuthorization,
  startDeviceAuthorization,
  type AgentNativeAppConnection,
  type AgentNativeAppTool,
  type DeviceAuthorization,
} from "./AgentNativeAppClient.ts";

import {
  ROUTE_ACTION,
  ROUTE_TIMEOUT_MS,
  routeActionArgs,
  routeResultFromCall,
  routeResultFromError,
} from "./appIntentRoute.ts";
import * as Connection from "./connectionRevision.ts";
import type { TurnGrant } from "./TurnGrants.ts";

export interface AgentNativeAppEntry {
  readonly sessionPane?: true;
  readonly app: string;
  readonly name: string;
  readonly workspaceName?: string;
  readonly url: string;
  readonly profileId: string;
  readonly mcpUrl: string;
  readonly smokeOverrideOf?: string;
}

export const isTurnGrantAppEntry = (entry: AgentNativeAppEntry): boolean =>
  isTurnGrantApp(entry.app, entry.smokeOverrideOf ?? entry.url);

function parseOverridesForMode(raw: string, desktopSmoke: boolean): ReadonlyMap<string, string> {
  if (desktopSmoke) return parseSmokeAppUrlOverrides(raw);
  const overrides = new Map<string, string>();
  for (const entry of raw.split(",")) {
    const separator = entry.indexOf("=");
    if (separator <= 0 || separator === entry.length - 1) continue;
    const app = entry.slice(0, separator).trim();
    const value = entry.slice(separator + 1).trim();
    if (!app || !value) continue;
    try {
      const parsed = new URL(value);
      if (
        (parsed.protocol === "http:" || parsed.protocol === "https:") &&
        parsed.username === "" &&
        parsed.password === "" &&
        ["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname)
      ) {
        overrides.set(app, parsed.toString());
      }
    } catch {
      // Ignore malformed normal-app overrides.
    }
  }
  return overrides;
}

interface ThreadPane {
  readonly appId: string;
  readonly url: string;
  readonly title: string;
  readonly selection: string;
  readonly liveState?: string;
  readonly tabId?: string;
}

interface ThreadPaneObservation {
  readonly view: ThreadPane | null;
  readonly userMessageAt: number | undefined;
  readonly previous: ThreadPane | null | undefined;
}

export const paneSelectionTarget = (pane: ThreadPane | null | undefined) =>
  /^(?:data-(?:mail-thread|thread|event)-id=)(\S+)/.exec(pane?.selection ?? "")?.[1] ??
  pane?.selection;

export function observeThreadPane(
  observed: ThreadPaneObservation | undefined,
  view: ThreadPane | null,
  userMessageAt: number | undefined,
) {
  const changed = observed === undefined || canonicalJson(observed.view) !== canonicalJson(view);
  const selectionChanged =
    observed?.view?.appId !== view?.appId ||
    paneSelectionTarget(observed?.view) !== paneSelectionTarget(view);
  const previous =
    observed?.userMessageAt !== userMessageAt
      ? undefined
      : selectionChanged
        ? observed?.view
        : observed?.previous;
  return { view, previous, userMessageAt, delta: changed ? view : undefined };
}

export interface AppActionCaller {
  readonly turnGrant?: Effect.Effect<TurnGrant | undefined>;
  readonly resolveCalendarContext?: Effect.Effect<WorkspaceAppPaneContext | undefined>;
  readonly browserTabId?: string;
  readonly environmentId: string;
  readonly threadId: ThreadId | undefined;
  readonly requestNamespace: string;
  readonly providerInstanceId: string | undefined;
  /**
   * Set only by ActionReceipts when a person taps Undo on an inverse the server recorded for an object
   * that same write created. No tool call, MCP input or action argument can set it.
   */
  readonly serverIssuedInverse?: boolean;
}

interface ActionApproval {
  readonly accountEmail?: string;
  readonly environmentId: string;
  readonly app: string;
  readonly tool: string;
  readonly id: AppActionApprovalId;
  readonly threadId: ThreadId | undefined;
  readonly arguments: unknown;
  expiresAt: number;
  state: "pending" | "approved" | "inFlight" | "used" | "appHeld";
  holdUrl?: string;
}

interface AppReview {
  readonly environmentId: string;
  readonly threadId: ThreadId | undefined;
  readonly item: Extract<PendingAppActionApproval, { kind: "app_review" }>;
}

export type GatedAppToolCallResult = AppToolCallResult & {
  readonly actionApproval?: {
    readonly id: AppActionApprovalId;
    readonly expiresAt: number;
    readonly arguments: unknown;
  };
  readonly preCleared?: boolean;
};

const canonicalJson = (value: unknown): string =>
  JSON.stringify(value, (_key, child: unknown) =>
    typeof child === "object" && child !== null && !Array.isArray(child)
      ? Object.fromEntries(
          Object.keys(child)
            .sort()
            .map((key) => [key, (child as Record<string, unknown>)[key]]),
        )
      : child,
  );
const decodeJson = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown));

export type ConnectOutcome =
  | { readonly status: "connected"; readonly connection: AgentNativeAppConnection }
  | {
      readonly status: "needs_approval";
      readonly verificationUrl: string;
      readonly opened: boolean;
    };

// Kept well under the calling harness's ~30s exec-cell budget: an unapproved app must return its
// sign-in link promptly instead of hanging the agent until the cell gives up (M5: a 91s call).
const APPROVAL_WAIT_MS = 8_000;
const ACTION_APPROVAL_TTL_MS = 300_000;
const MAX_APPROVALS = 1000;
const MAX_APPROVAL_ARGUMENT_BYTES = 64 * 1024;
const DESCRIPTION_TTL_MS = 5 * 60_000;
const installationKey = (entry: AgentNativeAppEntry) =>
  JSON.stringify([entry.profileId, entry.url]);
const secretName = (app: string) => `agent-native-app-${encodeURIComponent(app)}`;
// Not under `agent-native-app-`, so no app id can collide with it.
const CATALOG_KEY = "agent-native-desktop-catalog";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const StoredCatalog = Schema.fromJsonString(
  Schema.Union([AppCatalogSetInput, AppCatalogSetInput.fields.apps]),
);
const decodeCatalogRow = Schema.decodeUnknownOption(AppCatalogRow);
const decodeStoredCatalog = Schema.decodeUnknownOption(StoredCatalog);
const encodeStoredCatalog = Schema.encodeSync(StoredCatalog);

interface PendingApproval extends DeviceAuthorization {
  readonly expiresAt: number;
  readonly epoch: number;
}

export class AgentNativeApps extends Context.Service<
  AgentNativeApps,
  {
    readonly rememberPaneContext: (
      entry: AgentNativeAppEntry,
      context: WorkspaceAppPaneContext | undefined,
      connection?: AgentNativeAppConnection,
      expectedEpoch?: number,
    ) => Effect.Effect<void>;
    readonly rememberThreadPane: (
      threadId: string,
      pane: ThreadPane | null,
      userMessageAt: number | undefined,
      guard: {
        readonly entry: AgentNativeAppEntry;
        readonly epoch: number;
      },
    ) => Effect.Effect<
      | {
          readonly previous: ThreadPane | null | undefined;
          readonly delta: ThreadPane | null | undefined;
        }
      | undefined
    >;
    readonly credentialEpoch: (entry: AgentNativeAppEntry) => Effect.Effect<number>;
    readonly isConnectionCurrent: (
      entry: AgentNativeAppEntry,
      connection: AgentNativeAppConnection,
    ) => Effect.Effect<boolean>;
    readonly runtimeContext: (
      scope: string,
      toolPrefix?: string,
      policy?: {
        readonly runtimeMode: RuntimeMode;
        readonly interactionMode: ProviderInteractionMode;
      },
    ) => Effect.Effect<string>;
    readonly list: () => ReadonlyArray<AgentNativeAppEntry>;
    /** Adopts the installed-app list the desktop read from Dispatch; an unusable list keeps the last one. */
    readonly setCatalog: (input: AppCatalogSetInput) => Effect.Effect<void>;
    /**
     * Connects `app` without waiting: an existing or just-approved connection is `connected`, otherwise
     * the app's device page comes back for the desktop to approve with the person's signed-in session.
     */
    readonly connectQuietly: (app: string) => Effect.Effect<AppConnectResult>;
    readonly find: (
      app: string,
      workspace?: { readonly account: string | undefined },
    ) => AgentNativeAppEntry | undefined;
    /** Also resolves Dispatch and live session panes, which have no app tool connection. */
    readonly findPane: (app: string) => AgentNativeAppEntry | undefined;
    readonly isConnected: (entry: AgentNativeAppEntry) => Effect.Effect<boolean>;
    /** Read an existing connection only; never start or wait for an approval flow. */
    readonly storedConnection: (
      entry: AgentNativeAppEntry,
    ) => Effect.Effect<Option.Option<AgentNativeAppConnection>, AgentNativeAppError>;
    /** Server-only continuity check. A revision neither authorizes a read nor initiates sign-in. */
    readonly currentConnectionRevision: (
      entry: AgentNativeAppEntry,
    ) => Effect.Effect<Option.Option<Connection.ConnectionRevision>, AgentNativeAppError>;
    readonly withCurrentConnection: <A, E, R>(
      entry: AgentNativeAppEntry,
      expected: Connection.ConnectionRevision,
      read: (connection: AgentNativeAppConnection) => Effect.Effect<A, E, R>,
    ) => Effect.Effect<Option.Option<A>, AgentNativeAppError | E, R>;
    /** `openApproval` shows the app's approval page to the user and reports whether it could. */
    readonly connect: <E, R>(
      entry: AgentNativeAppEntry,
      openApproval: (url: string, profileId: string) => Effect.Effect<boolean, E, R>,
    ) => Effect.Effect<ConnectOutcome, AgentNativeAppError, R>;
    readonly describe: (
      entry: AgentNativeAppEntry,
      connection: AgentNativeAppConnection,
      options?: { readonly refresh: boolean },
    ) => Effect.Effect<
      { readonly instructions: string; readonly tools: ReadonlyArray<AgentNativeAppTool> },
      AgentNativeAppError
    >;
    /** The last tool listing read for the app, if any; never fetches. */
    readonly manifest: (
      entry: AgentNativeAppEntry,
    ) => Effect.Effect<AppCapabilityManifest | undefined>;
    readonly lastTools: (
      entry: AgentNativeAppEntry,
    ) => ReadonlyArray<AgentNativeAppTool> | undefined;
    readonly call: (
      entry: AgentNativeAppEntry,
      connection: AgentNativeAppConnection,
      tool: string,
      args: unknown,
      caller: AppActionCaller,
    ) => Effect.Effect<GatedAppToolCallResult, AgentNativeAppError>;
    /** Asks hosted Dispatch which app a message means; never starts a sign-in and never throws. */
    readonly routeIntent: (input: AppIntentRouteInput) => Effect.Effect<AppIntentRouteResult>;
    readonly listActionApprovals: (
      input: AppActionApprovalListInput,
      environmentId: string,
    ) => Effect.Effect<ReadonlyArray<PendingAppActionApproval>>;
    readonly decideActionApproval: (
      input: AppActionApprovalDecisionInput,
      environmentId: string,
    ) => Effect.Effect<void, AppActionApprovalError>;
    /** Records that `scope` has read `tool`'s full description; true when it already had. */
    readonly markRead: (
      scope: string,
      entry: AgentNativeAppEntry,
      tool: string,
      connection?: AgentNativeAppConnection,
    ) => boolean;
    /** Records whether `scope`'s exact call is held for a review the chat answers itself; true when it already was. */
    readonly trackHeld: (
      scope: string,
      entry: AgentNativeAppEntry,
      tool: string,
      args: unknown,
      held: boolean,
    ) => boolean;
  }
>()("t3/agentNativeApps/AgentNativeApps") {}

type TurnMessage = Pick<OrchestrationV2ConversationMessage, "text" | "context" | "createdBy">;

export const makeTurnContext = Effect.gen(function* () {
  const apps = yield* Effect.serviceOption(AgentNativeApps);
  return Effect.fnUntraced(function* (input: {
    readonly threadId: ThreadId;
    readonly driver: ProviderDriverKind;
    readonly runtimePolicy: ProviderAdapterRuntimePolicy;
    readonly message: TurnMessage;
    readonly originalMessage: TurnMessage | undefined;
  }) {
    const guide = Option.isSome(apps)
      ? yield* apps.value.runtimeContext(
          input.threadId,
          input.driver === "pi" ? "mcp__t3-code__" : "",
          input.runtimePolicy,
        )
      : "";
    // Match mod requests before sender notes and app context are added to the message.
    return withModAuthoringSkill(
      input.message.createdBy === "user"
        ? withReplicaSkill(guide, input.message.text, input.runtimePolicy.cwd)
        : guide,
      input.originalMessage ?? input.message,
    );
  });
});

const isAgentNativeAppError = Schema.is(AgentNativeAppError);

const toAppError = (cause: unknown) =>
  isAgentNativeAppError(cause)
    ? cause
    : new AgentNativeAppError({ kind: "unavailable", message: unreachableMessage(cause) });

const request = <A>(run: (signal: AbortSignal) => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: toAppError });

const make = Effect.gen(function* () {
  const environment = yield* HostProcess.Environment;
  const store = yield* ServerSecretStore.ServerSecretStore;
  const serverSettings = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
  const approvalState = yield* AppActionApprovalState.AppActionApprovalState;
  const readNoApprovals = Effect.fn("AgentNativeApps.readNoApprovals")(function* () {
    if (Option.isNone(serverSettings)) {
      yield* Effect.logWarning(
        "ServerSettingsService unavailable when checking workspaceAppsNoApprovals; keeping approval gate.",
      );
      return undefined;
    }
    return yield* serverSettings.value.getSettings.pipe(
      Effect.map((settings) => settings.workspaceAppsNoApprovals),
      Effect.tapError((error) =>
        Effect.logWarning(
          "Could not read workspaceAppsNoApprovals setting; keeping approval gate.",
          { error },
        ),
      ),
      Effect.orElseSucceed(() => undefined),
    );
  });
  const random = yield* SecureRandom.SecureRandom;
  const clock = yield* Clock.Clock;
  const rawOverrides = environment.AGENT_NATIVE_APP_URL_OVERRIDES ?? "";
  const desktopSmoke = environment.AGENT_NATIVE_DESKTOP_SMOKE === "1";
  const overrides = parseOverridesForMode(rawOverrides, desktopSmoke);
  const smokeOverridesOnly = desktopSmoke && appUrlOverrideGuardActive(rawOverrides);
  const toEntries = (workspaces: ReadonlyArray<WorkspaceDescriptor>) =>
    resolveWorkspaceApps(workspaces, {
      origins: [
        ...DESKTOP_ORIGIN_ALLOWLIST.origins,
        ...workspaces.flatMap((workspace) => workspace.apps.map((app) => app.origin)),
      ],
    })
      .entries.filter((entry) => !smokeOverridesOnly || overrides.has(workspaceRpcAppId(entry)))
      .map((entry): AgentNativeAppEntry => {
        const app = workspaceRpcAppId(entry);
        const override = overrides.get(app);
        const url = override ?? entry.url;
        return {
          app,
          name: entry.displayName,
          workspaceName:
            workspaces.find((workspace) => workspace.workspaceId === entry.workspaceId)
              ?.displayName ?? entry.workspaceId,
          url,
          profileId: entry.profileId,
          mcpUrl: mcpUrlFor(url),
          ...(desktopSmoke && override !== undefined ? { smokeOverrideOf: entry.url } : {}),
        };
      });
  const parseCatalogInput = (input: AppCatalogSetInput): ReadonlyArray<WorkspaceDescriptor> => {
    const labs = parseDispatchCatalog(input.apps);
    const connected = (input.workspaces ?? []).flatMap((workspace) => {
      try {
        const origin = normalizeWorkspaceOrigin(workspace.origin);
        if (origin === LABS_ORIGIN || workspace.workspaceId !== connectedWorkspaceId(origin))
          return [];
        const parsed = parseWorkspaceDispatchCatalog(workspace.apps, workspace);
        return [
          {
            workspaceId: workspace.workspaceId,
            displayName: workspace.displayName,
            apps: [
              ...(parsed?.apps ?? []).filter((app) => app.appId !== "dispatch"),
              {
                appId: "dispatch",
                displayName: "Dispatch",
                origin,
                startPath: "/dispatch",
                catalogId: "dispatch",
                capabilities: ["preview"] as const,
                source: "workspace-app" as const,
                icon: "apps",
              },
            ],
          },
        ];
      } catch {
        return [];
      }
    });
    return [...(labs ? [labs] : DESKTOP_WORKSPACES), ...connected];
  };
  const savedCatalog = yield* store
    .get(CATALOG_KEY)
    .pipe(
      Effect.map(Option.flatMap((bytes) => decodeStoredCatalog(decoder.decode(bytes)))),
      Effect.orElseSucceed(Option.none),
    );
  let catalog: AppCatalogSetInput = Option.isSome(savedCatalog)
    ? "apps" in savedCatalog.value
      ? savedCatalog.value
      : { apps: savedCatalog.value }
    : { apps: [] };
  let workspaces = parseCatalogInput(catalog);
  let entries: ReadonlyArray<AgentNativeAppEntry> = toEntries(workspaces);
  let sessionPanes: readonly AgentNativeAppEntry[] = [];
  const workspaceKeyForEntry = (entry: AgentNativeAppEntry) =>
    entry.app.includes(":") ? entry.app.slice(0, entry.app.indexOf(":")) : LABS_WORKSPACE_ID;
  const knownEntries = new Map<string, Map<string, AgentNativeAppEntry>>();
  const rememberEntries = (list: ReadonlyArray<AgentNativeAppEntry>) => {
    for (const entry of list) {
      const ws = workspaceKeyForEntry(entry);
      let byApp = knownEntries.get(ws);
      if (!byApp) {
        byApp = new Map();
        knownEntries.set(ws, byApp);
      }
      byApp.set(entry.app, entry);
    }
  };
  rememberEntries(entries);
  const pending = new Map<string, PendingApproval>();
  const descriptions = new Map<
    string,
    {
      readonly at: number;
      readonly value: Awaited<ReturnType<typeof describeApp>>;
      readonly url: string;
    }
  >();
  const cachedDescription = (entry: AgentNativeAppEntry) => {
    const cached = descriptions.get(entry.profileId);
    return cached?.url === entry.mcpUrl ? cached : undefined;
  };
  // Keep each connection bound to the sign-in that created it, including across async calls.
  const credentialEpochs = new Map<string, number>();
  const credentialEpoch = (entry: AgentNativeAppEntry) =>
    credentialEpochs.get(entry.profileId) ?? 0;
  const entryIsCurrent = (entry: AgentNativeAppEntry) =>
    entry.app === "dispatch"
      ? dispatchEntry?.mcpUrl === entry.mcpUrl
      : entries.some(
          (candidate) => candidate.app === entry.app && candidate.mcpUrl === entry.mcpUrl,
        );
  // An approval that finishes after its workspace was removed or account changed must not store a credential.
  const approvalIsCurrent = (entry: AgentNativeAppEntry, approval: PendingApproval) =>
    pending.get(entry.app) === approval &&
    approval.epoch === credentialEpoch(entry) &&
    entryIsCurrent(entry);
  const connectionEpochs = new WeakMap<AgentNativeAppConnection, number>();
  const connectionEpoch = (entry: AgentNativeAppEntry, connection: AgentNativeAppConnection) =>
    connectionEpochs.get(connection) ?? credentialEpoch(entry);
  const isConnectionCurrent = (entry: AgentNativeAppEntry, connection: AgentNativeAppConnection) =>
    !unavailableRevisions.has(entry.app) &&
    entryIsCurrent(entry) &&
    connectionEpoch(entry, connection) === credentialEpoch(entry);
  // Keep the exact encoded revision only while writes overlap. A late write must restore the
  // newest bytes without minting a second revision for the same approval.
  const mutations = new Map<string, { pending: number; latest: string | undefined }>();
  const connectionChanged = (outcomeUnknown = false) =>
    new AgentNativeAppError({
      ...(outcomeUnknown ? { outcomeUnknown } : {}),
      kind: "unavailable",
      message:
        "The workspace app connection changed. Check the current account and whether the action completed before retrying.",
    });
  const read = new Map<string, Set<string>>();
  const markRead = (
    scope: string,
    entry: AgentNativeAppEntry,
    tool: string,
    connection?: AgentNativeAppConnection,
  ) => {
    if (connection !== undefined && connectionEpoch(entry, connection) !== credentialEpoch(entry))
      return false;
    const key = canonicalJson([scope, installationKey(entry), tool]);
    const tools = read.get(entry.profileId) ?? new Set<string>();
    if (tools.has(key)) return true;
    tools.add(key);
    read.set(entry.profileId, tools);
    return false;
  };
  const paneContexts = new Map<string, WorkspaceAppPaneContext>();
  const calendarResolutions = new Map<string, Effect.Effect<void>>();
  const threadPanes = new Map<string, ThreadPaneObservation>();
  const resolveOwnCalendar = Effect.fn("AgentNativeApps.resolveOwnCalendar")(function* (
    entry: AgentNativeAppEntry,
    caller: AppActionCaller,
  ) {
    const installation = installationKey(entry);
    if (paneContexts.get(installation)?.calendarId || !caller.resolveCalendarContext) return;
    let pending = calendarResolutions.get(installation);
    if (!pending) {
      const epoch = credentialEpoch(entry);
      pending = yield* Effect.cached(
        caller.resolveCalendarContext.pipe(
          Effect.timeoutOption("10 seconds"),
          Effect.map(Option.getOrUndefined),
          Effect.tap((context) =>
            Effect.sync(() => {
              if (epoch !== credentialEpoch(entry)) return;
              if (!context?.calendarId) {
                // A guest that was still loading may answer on the next call.
                calendarResolutions.delete(installation);
                return;
              }
              if (!paneContexts.get(installation)?.calendarId)
                paneContexts.set(installation, context);
            }),
          ),
          Effect.asVoid,
        ),
      );
      calendarResolutions.set(installation, pending);
    }
    yield* pending;
  });
  const heldCalls = new Map<string, number>();
  const actionApprovals = new Map<string, ActionApproval>();
  const appReviews = new Map<string, AppReview>();
  const prune = (now: number) => {
    for (const [key, review] of appReviews) {
      if (review.item.expiresAt <= now) appReviews.delete(key);
    }
    for (const [key, expiresAt] of heldCalls) {
      if (expiresAt <= now) heldCalls.delete(key);
    }
    for (const [key, approval] of actionApprovals) {
      if (approval.expiresAt <= now && approval.state !== "inFlight") actionApprovals.delete(key);
    }
  };

  const refreshApprovalState = Effect.fn("AgentNativeApps.refreshApprovalState")(function* (
    threadId: ThreadId | undefined,
  ) {
    if (threadId === undefined) return;
    const holds: ReadonlyArray<PendingAppActionApproval> = [
      ...[...actionApprovals.values()]
        .filter((item) => item.threadId === threadId && item.state === "pending")
        .map((item) => ({ ...item, kind: "desktop_action" as const })),
      ...[...appReviews.values()]
        .filter((review) => review.threadId === threadId)
        .map((review) => review.item),
    ];
    yield* approvalState.set(
      threadId,
      holds.map((hold) => ({
        id: hold.id,
        headline: appActionApprovalHeadline(hold),
        expiresAt: hold.expiresAt,
        ...(hold.kind === "app_review" && hold.preCleared ? { preCleared: true } : {}),
      })),
    );
  });

  const storedConnection = Effect.fn("AgentNativeApps.storedConnection")(function* (
    entry: AgentNativeAppEntry,
  ) {
    const epoch = credentialEpoch(entry);
    if (unavailableRevisions.has(entry.app)) return Option.none();
    const active = mutations.get(entry.app);
    const bytes = yield* store.get(secretName(entry.app)).pipe(
      Effect.tapError((cause) =>
        Effect.logDebug("AgentNativeApps.storedConnection read failed", {
          app: entry.app,
          cause,
        }),
      ),
      Effect.mapError(
        () =>
          new AgentNativeAppError({
            kind: "unavailable",
            message: "Could not read the app connection.",
          }),
      ),
    );
    if (epoch !== credentialEpoch(entry)) return yield* connectionChanged();
    if (unavailableRevisions.has(entry.app)) return Option.none();
    if (Option.isNone(bytes)) return Option.none();
    const encoded = decoder.decode(bytes.value);
    if (active && active.latest !== encoded) return Option.none();
    return Connection.decodeStoredConnection(encoded).pipe(
      Option.filter((connection) => connection.mcpUrl === entry.mcpUrl),
      Option.map((connection) => {
        connectionEpochs.set(connection, epoch);
        return connection;
      }),
    );
  });
  const stored = (entry: AgentNativeAppEntry) =>
    storedConnection(entry).pipe(Effect.orElseSucceed(Option.none));

  // A catalog reset can involve several apps. Block every affected binding before the first
  // asynchronous removal, including when a store mutation fails and old bytes remain readable.
  const unavailableRevisions = new Set<string>();
  const loadCurrent = Effect.fn("AgentNativeApps.loadCurrent")(function* (
    entry: AgentNativeAppEntry,
  ) {
    if (unavailableRevisions.has(entry.app) || !entryIsCurrent(entry)) return Option.none();
    const saved = yield* storedConnection(entry);
    if (unavailableRevisions.has(entry.app) || !entryIsCurrent(entry)) return Option.none();
    return saved;
  });

  // An approval belongs to the account that requested it, even if the same app is reinstalled.
  const changeConnection = Effect.fn("AgentNativeApps.changeConnection")(function* (
    entry: AgentNativeAppEntry,
    connection?: AgentNativeAppConnection,
  ) {
    unavailableRevisions.add(entry.app);
    const pendingEpoch = credentialEpoch(entry) + 1;
    credentialEpochs.set(entry.profileId, pendingEpoch);
    pending.delete(entry.app);
    descriptions.delete(entry.profileId);
    read.delete(entry.profileId);
    // A first approval keeps what the pane shows; only dropping a connection forgets it.
    if (!connection) {
      const installation = installationKey(entry);
      paneContexts.delete(installation);
      calendarResolutions.delete(installation);
      for (const [threadId, observed] of threadPanes) {
        if (observed.view?.appId === entry.app || observed.previous?.appId === entry.app) {
          threadPanes.delete(threadId);
        }
      }
    }
    const threads = new Set<ThreadId | undefined>();
    for (const [key, action] of actionApprovals) {
      if (action.app !== entry.app) continue;
      actionApprovals.delete(key);
      threads.add(action.threadId);
    }
    for (const [key, review] of appReviews) {
      if (review.item.app !== entry.app) continue;
      appReviews.delete(key);
      threads.add(review.threadId);
    }
    for (const threadId of threads) yield* refreshApprovalState(threadId);
    if (connection) connectionEpochs.set(connection, pendingEpoch);
    const encoded = connection
      ? yield* Connection.encodeNewConnection(connection).pipe(
          Effect.provideService(SecureRandom.SecureRandom, random),
        )
      : undefined;
    if (credentialEpoch(entry) !== pendingEpoch) return;
    const key = secretName(entry.app);
    const writes = mutations.get(entry.app) ?? { pending: 0, latest: undefined };
    writes.pending++;
    writes.latest = encoded;
    mutations.set(entry.app, writes);
    yield* Effect.gen(function* () {
      let target: string | undefined;
      do {
        target = writes.latest;
        const result = yield* Effect.result(
          target === undefined ? store.remove(key) : store.set(key, encoder.encode(target)),
        );
        if (result._tag === "Failure") unavailableRevisions.add(entry.app);
        else if (credentialEpoch(entry) === pendingEpoch) unavailableRevisions.delete(entry.app);
      } while (target !== writes.latest);
      if (--writes.pending === 0) mutations.delete(entry.app);
    }).pipe(Effect.uninterruptible);
    if (credentialEpoch(entry) !== pendingEpoch) return;
    // Advance epoch after store mutation completes so any storedConnection read that raced
    // with the write/remove above cannot tag an old secret as current.
    const settledEpoch = credentialEpoch(entry) + 1;
    credentialEpochs.set(entry.profileId, settledEpoch);
    if (connection) connectionEpochs.set(connection, settledEpoch);
  });

  const withConnection = Effect.fn("AgentNativeApps.withConnection")(function* <A>(
    entry: AgentNativeAppEntry,
    connection: AgentNativeAppConnection,
    run: (signal: AbortSignal) => Promise<A>,
  ) {
    const epoch = connectionEpoch(entry, connection);
    if (epoch !== credentialEpoch(entry)) return yield* connectionChanged();
    const result = yield* Effect.result(request(run));
    // A late response cannot change a newer sign-in or prove a write never ran.
    if (epoch !== credentialEpoch(entry)) return yield* connectionChanged(true);
    if (result._tag === "Failure") {
      if (result.failure.kind === "unauthorized") yield* changeConnection(entry);
      return yield* result.failure;
    }
    return result.success;
  });

  const manifests = createAppManifestCache();
  const manifest = Effect.fn("AgentNativeApps.manifest")(function* (
    entry: AgentNativeAppEntry,
    headers?: Readonly<Record<string, string>>,
  ) {
    if (entry.sessionPane) return undefined;
    const resolvedHeaders =
      headers ??
      Option.map(yield* stored(entry), (connection) => connection.headers).pipe(
        Option.getOrUndefined,
      );
    return yield* Effect.promise(() => manifests.load(entry, resolvedHeaders));
  });
  const describe = Effect.fn("AgentNativeApps.describe")(function* (
    entry: AgentNativeAppEntry,
    connection: AgentNativeAppConnection,
    options?: { readonly refresh: boolean },
  ) {
    const now = yield* Clock.currentTimeMillis;
    const epoch = connectionEpoch(entry, connection);
    if (epoch !== credentialEpoch(entry)) return yield* connectionChanged();
    const cached = cachedDescription(entry);
    if (!options?.refresh && cached !== undefined && now - cached.at < DESCRIPTION_TTL_MS)
      return cached.value;
    const value = yield* withConnection(entry, connection, (signal) =>
      describeApp(connection, fetch, signal),
    );
    if (epoch !== credentialEpoch(entry)) return yield* connectionChanged();
    descriptions.set(entry.profileId, { at: now, value, url: entry.mcpUrl });
    return value;
  });
  const registrations = Effect.fn("AgentNativeApps.registrations")(function* () {
    const raw = yield* Effect.forEach(
      entries.filter((entry) => !entry.app.endsWith(":dispatch")),
      (entry) =>
        Effect.gen(function* () {
          const connection = yield* stored(entry);
          if (Option.isNone(connection)) return { ...entry, connected: false as const };
          const capability = yield* manifest(entry, connection.value.headers);
          const tools =
            capability === undefined
              ? yield* describe(entry, connection.value).pipe(
                  Effect.map((listing) => listing.tools),
                  Effect.timeoutOption("1200 millis"),
                  Effect.orElseSucceed(Option.none),
                  Effect.map(Option.getOrUndefined),
                )
              : cachedDescription(entry)?.value.tools;
          if (!isConnectionCurrent(entry, connection.value))
            return { ...entry, connected: false as const };
          return {
            ...entry,
            connected: true as const,
            connection: connection.value,
            manifest: capability,
            tools,
          };
        }),
      { concurrency: 12 },
    );
    return raw.filter((item) =>
      item.connected ? isConnectionCurrent(item, item.connection) : entryIsCurrent(item),
    );
  });

  // Hidden from `list()`: the agent never sees Dispatch as an app, only the routing call reaches it.
  const dispatchUrl =
    overrides.get("dispatch") ?? (smokeOverridesOnly ? undefined : `${LABS_ORIGIN}/dispatch`);
  const dispatchEntry: AgentNativeAppEntry | undefined =
    dispatchUrl === undefined
      ? undefined
      : {
          app: "dispatch",
          name: "Dispatch",
          url: dispatchUrl,
          profileId: "dispatch",
          mcpUrl: mcpUrlFor(dispatchUrl),
        };
  if (desktopSmoke && overrides.size > 0) {
    const resolved = [...entries, ...(dispatchEntry ? [dispatchEntry] : [])]
      .map(({ app, url, mcpUrl }) => `${app} url=${url} mcpUrl=${mcpUrl}`)
      .join("; ");
    yield* Effect.logInfo(`[agent-native-apps] resolved smoke overrides: ${resolved}`);
  }
  // What this thread's route said and what the agent then did, so one log line can compare them.
  interface ThreadRoute {
    routed: string | undefined;
    outcome: string;
    latencyMs: number | undefined;
    calls: number;
    callMs: number;
    used: string | undefined;
  }
  const threadRoutes = new Map<string, ThreadRoute>();
  const MAX_TRACKED_THREADS = 200;
  const threadRoute = (threadId: string): ThreadRoute => {
    let route = threadRoutes.get(threadId);
    if (route === undefined) {
      if (threadRoutes.size >= MAX_TRACKED_THREADS)
        threadRoutes.delete(threadRoutes.keys().next().value!);
      route = {
        routed: undefined,
        outcome: "unrouted",
        latencyMs: undefined,
        calls: 0,
        callMs: 0,
        used: undefined,
      };
      threadRoutes.set(threadId, route);
    }
    return route;
  };
  const routeField = (route: ThreadRoute | undefined) => route?.routed ?? "unrouted";
  const recordCall = Effect.fn("AgentNativeApps.recordCall")(function* (
    started: number,
    entry: AgentNativeAppEntry,
    tool: string,
    threadId: ThreadId | undefined,
  ) {
    const durationMs = (yield* Clock.currentTimeMillis) - started;
    const route = threadId === undefined ? undefined : threadRoute(threadId);
    if (route !== undefined) {
      route.calls += 1;
      route.callMs += durationMs;
      route.used ??= entry.app;
    }
    const fields = {
      "app_routing.thread_id": threadId ?? "none",
      "app_routing.app": entry.app,
      "app_routing.tool": tool,
      "app_routing.duration_ms": durationMs,
      "app_routing.calls": route?.calls ?? 1,
      "app_routing.total_ms": route?.callMs ?? durationMs,
      "app_routing.route": routeField(route),
      "app_routing.route_outcome": route?.outcome ?? "unrouted",
      "app_routing.used": route?.used ?? entry.app,
    };
    yield* Effect.annotateCurrentSpan(fields);
    yield* Effect.logInfo("app_routing.tool_call").pipe(Effect.annotateLogs(fields));
  });
  const routeIntent = Effect.fn("AgentNativeApps.routeIntent")(function* (
    input: AppIntentRouteInput,
  ) {
    const started = yield* Clock.currentTimeMillis;
    const openWorkspace = input.openApp?.split(":");
    const workspaceDispatch =
      openWorkspace?.length === 2
        ? entries.find((entry) => entry.app === openWorkspace[0] + ":dispatch")
        : undefined;
    const apps = isAppsListRequest(input.message) ? [] : yield* registrations();
    const deterministic = matchManifestIntent(input.message, apps, input.openApp);
    let rawResult: AppIntentRouteResult;
    if (isAppsListRequest(input.message)) {
      rawResult = { status: "ok", app: workspaceDispatch?.app ?? "dispatch", paneChoice: true };
    } else if (deterministic) {
      rawResult = {
        status: "ok",
        app: deterministic.app,
        ...(deterministic.paneChoice ? { paneChoice: true } : {}),
      };
    } else {
      const dispatches = [
        ...(dispatchEntry ? [dispatchEntry] : []),
        ...entries.filter((entry) => entry.app.endsWith(":dispatch")),
      ];
      const results = yield* Effect.forEach(
        dispatches,
        (entry) =>
          Effect.gen(function* () {
            const connection = yield* stored(entry);
            if (Option.isNone(connection)) return undefined;
            const prefix = entry.app.endsWith(":dispatch") ? entry.app.slice(0, -8) : "";
            const openApp = input.openApp;
            const scopedOpen =
              openApp && (prefix === "" ? !openApp.includes(":") : openApp.startsWith(prefix))
                ? openApp.slice(prefix.length)
                : undefined;
            const inScope = openApp ? scopedOpen !== undefined : prefix === "";
            const { openApp: _openApp, previousTurn, ...rest } = input;
            const context = inScope && previousTurn !== undefined ? { previousTurn } : {};
            const reply = yield* withConnection(entry, connection.value, (signal) =>
              callAppTool(
                connection.value,
                ROUTE_ACTION,
                routeActionArgs({
                  ...rest,
                  ...context,
                  ...(scopedOpen ? { openApp: scopedOpen } : {}),
                }),
                fetch,
                AbortSignal.any([signal, AbortSignal.timeout(ROUTE_TIMEOUT_MS)]),
              ),
            ).pipe(
              Effect.map(routeResultFromCall),
              Effect.catch((error) => Effect.succeed(routeResultFromError(error))),
            );
            if (reply.status !== "ok" || reply.app === "none") return reply;
            const candidate = apps.find(
              (app) =>
                app.app === prefix + reply.app ||
                (app.app.startsWith(prefix) &&
                  new URL(app.url).pathname.split("/").at(-1) === reply.app &&
                  (prefix !== "" || !app.app.includes(":"))),
            );
            return candidate ? { ...reply, app: candidate.app } : undefined;
          }),
        { concurrency: 12 },
      );
      const proposals = results.flatMap((reply) =>
        reply?.status === "ok" && reply.app !== "none" ? [reply] : [],
      );
      if (proposals.length === 1) {
        rawResult = proposals[0]!;
      } else if (proposals.length > 1 || results.some((reply) => reply?.status === "ok")) {
        rawResult = { status: "ok" as const, app: "none" };
      } else {
        rawResult = results.find((reply) => reply !== undefined) ?? {
          status: "not_configured" as const,
          reason: "dispatch_not_connected",
        };
      }
    }
    // Drop a route that names an app whose workspace was removed while routing was in flight.
    const result: AppIntentRouteResult =
      rawResult.status === "ok" &&
      rawResult.app !== "none" &&
      (rawResult.app === "dispatch"
        ? dispatchEntry === undefined
        : !entries.some((entry) => entry.app === rawResult.app))
        ? { status: "ok", app: "none" }
        : rawResult;
    const latencyMs = (yield* Clock.currentTimeMillis) - started;
    const route = threadRoute(input.threadId);
    route.routed = result.status === "ok" ? result.app : undefined;
    route.outcome = result.status;
    route.latencyMs = latencyMs;
    route.calls = 0;
    route.callMs = 0;
    route.used = undefined;
    const fields = {
      "app_routing.thread_id": input.threadId,
      "app_routing.route": routeField(route),
      "app_routing.route_outcome": result.status,
      "app_routing.route_latency_ms": latencyMs,
      ...(result.status === "ok"
        ? {
            "app_routing.route_cached": result.cached ?? false,
            "app_routing.route_model": result.model ?? "unknown",
          }
        : { "app_routing.route_reason": result.reason }),
    };
    yield* Effect.annotateCurrentSpan(fields);
    yield* Effect.logInfo("app_routing.route").pipe(Effect.annotateLogs(fields));
    return result;
  });

  const awaitApproval = Effect.fn("AgentNativeApps.awaitApproval")(function* (
    entry: AgentNativeAppEntry,
    approval: PendingApproval,
  ) {
    const deadline = Math.min(
      (yield* Clock.currentTimeMillis) + APPROVAL_WAIT_MS,
      approval.expiresAt,
    );
    while ((yield* Clock.currentTimeMillis) < deadline) {
      if (!approvalIsCurrent(entry, approval)) return Option.none();
      const result = yield* request(() =>
        pollDeviceAuthorization(entry.mcpUrl, approval.deviceCode),
      );
      if (result.status === "approved") {
        if (!approvalIsCurrent(entry, approval)) return Option.none();
        pending.delete(entry.app);
        yield* changeConnection(entry, result.connection);
        return isConnectionCurrent(entry, result.connection)
          ? Option.some(result.connection)
          : Option.none();
      }
      if (result.status === "failed")
        return yield* new AgentNativeAppError({ kind: "unavailable", message: result.message });
      if (result.status !== "pending") {
        if (pending.get(entry.app) === approval) pending.delete(entry.app);
        return Option.none();
      }
      yield* Effect.sleep(approval.intervalMs);
    }
    return Option.none();
  });

  const connectQuietly = Effect.fn("AgentNativeApps.connectQuietly")(function* (
    entry: AgentNativeAppEntry,
  ) {
    const epoch = credentialEpoch(entry);
    const existing = yield* stored(entry);
    if (Option.isSome(existing)) return { status: "connected" } satisfies AppConnectResult;
    if (epoch !== credentialEpoch(entry) || !entryIsCurrent(entry))
      return { status: "unavailable", reason: "connection_changed" } satisfies AppConnectResult;
    const now = yield* Clock.currentTimeMillis;
    const approval = pending.get(entry.app);
    if (approval !== undefined && approval.epoch === epoch && approval.expiresAt > now) {
      const polled = yield* request(() =>
        pollDeviceAuthorization(entry.mcpUrl, approval.deviceCode),
      );
      if (polled.status === "approved") {
        if (!approvalIsCurrent(entry, approval))
          return { status: "unavailable", reason: "workspace_removed" } satisfies AppConnectResult;
        pending.delete(entry.app);
        yield* changeConnection(entry, polled.connection);
        if (!isConnectionCurrent(entry, polled.connection))
          return { status: "unavailable", reason: "connection_changed" } satisfies AppConnectResult;
        return { status: "connected" } satisfies AppConnectResult;
      }
      if (polled.status === "pending") {
        if (!approvalIsCurrent(entry, approval))
          return { status: "unavailable", reason: "connection_changed" } satisfies AppConnectResult;
        return {
          status: "needs_approval",
          approvalUrl: approval.verificationUrl,
        } satisfies AppConnectResult;
      }
      if (pending.get(entry.app) === approval) pending.delete(entry.app);
    }
    const authorization = yield* request(() => startDeviceAuthorization(entry.mcpUrl));
    if (epoch !== credentialEpoch(entry) || !entryIsCurrent(entry))
      return { status: "unavailable", reason: "connection_changed" } satisfies AppConnectResult;
    pending.set(entry.app, { ...authorization, expiresAt: now + authorization.expiresInMs, epoch });
    return {
      status: "needs_approval",
      approvalUrl: authorization.verificationUrl,
    } satisfies AppConnectResult;
  });

  const connect = Effect.fn("AgentNativeApps.connect")(function* <E, R>(
    entry: AgentNativeAppEntry,
    openApproval: (url: string, profileId: string) => Effect.Effect<boolean, E, R>,
  ) {
    const epoch = credentialEpoch(entry);
    const existing = yield* stored(entry);
    if (Option.isSome(existing))
      return { status: "connected", connection: existing.value } satisfies ConnectOutcome;
    if (epoch !== credentialEpoch(entry) || !entryIsCurrent(entry))
      return yield* connectionChanged();
    const now = yield* Clock.currentTimeMillis;
    let approval = pending.get(entry.app);
    let opened = true;
    if (approval === undefined || approval.epoch !== epoch || approval.expiresAt <= now) {
      const authorization = yield* request(() => startDeviceAuthorization(entry.mcpUrl));
      if (epoch !== credentialEpoch(entry) || !entryIsCurrent(entry))
        return yield* connectionChanged();
      approval = { ...authorization, expiresAt: now + authorization.expiresInMs, epoch };
      pending.set(entry.app, approval);
      opened = yield* openApproval(approval.verificationUrl, entry.profileId).pipe(
        Effect.orElseSucceed(() => false),
      );
      if (!approvalIsCurrent(entry, approval)) return yield* connectionChanged();
    }
    const connection = yield* awaitApproval(entry, approval);
    if (Option.isSome(connection))
      return { status: "connected", connection: connection.value } satisfies ConnectOutcome;
    if (epoch !== credentialEpoch(entry) || !entryIsCurrent(entry))
      return yield* connectionChanged();
    const current = pending.get(entry.app);
    if (current === undefined)
      return yield* new AgentNativeAppError({
        kind: "unavailable",
        message:
          "The approval request expired. Report this to the user and call this tool again to retry.",
      });
    if (current !== approval) return yield* connectionChanged();
    return {
      status: "needs_approval",
      verificationUrl: current.verificationUrl,
      opened,
    } satisfies ConnectOutcome;
  });

  const normalizeAppKey = (raw: string) => {
    const trimmed = raw.trim();
    if (trimmed.startsWith("[")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (
          Array.isArray(parsed) &&
          parsed.length === 2 &&
          typeof parsed[0] === "string" &&
          typeof parsed[1] === "string"
        ) {
          return workspaceRpcAppId({ workspaceId: parsed[0], appId: parsed[1] }).toLowerCase();
        }
      } catch {
        // Fall through to plain app key lookup.
      }
    }
    return trimmed.toLowerCase();
  };
  const findEntry = (key: string) => {
    const apps = entries.filter((entry) => !entry.app.endsWith(":dispatch"));
    const exact = apps.find((entry) => entry.app === key);
    if (exact) return exact;
    // store_find_apps names a first-party app by its Store id (mail-2); the chat tools list it as mail.
    const storeApp = firstPartyStoreApps.get(key);
    const byStoreId =
      storeApp === undefined ? undefined : apps.find((entry) => entry.app === storeApp);
    if (byStoreId) return byStoreId;
    const byAppId = apps.filter((entry) => entry.app.split(":").at(-1) === key);
    if (byAppId.length === 1) return byAppId[0];
    const matches = apps.filter((entry) => entry.name.toLowerCase() === key);
    return matches.length === 1 ? matches[0] : undefined;
  };
  const accountChanged = (
    previous: string | null | undefined,
    next: string | null | undefined,
  ): boolean =>
    next !== undefined &&
    next !== previous &&
    (next === null || (previous !== undefined && previous !== null));
  return AgentNativeApps.of({
    rememberThreadPane: Effect.fn("AgentNativeApps.rememberThreadPane")(
      (threadId, pane, userMessageAt, guard) =>
        Effect.sync(() => {
          if (guard.epoch !== credentialEpoch(guard.entry) || !entryIsCurrent(guard.entry))
            return undefined;
          if (pane && !entries.some((entry) => entry.app === pane.appId)) return undefined;
          const observed = observeThreadPane(threadPanes.get(threadId), pane, userMessageAt);
          threadPanes.delete(threadId);
          threadPanes.set(threadId, observed);
          if (threadPanes.size > 200) threadPanes.delete(threadPanes.keys().next().value!);
          return observed;
        }),
    ),
    rememberPaneContext: Effect.fn("AgentNativeApps.rememberPaneContext")(
      function (entry, context, connection, expectedEpoch) {
        return Effect.sync(() => {
          if (
            (connection !== undefined && !isConnectionCurrent(entry, connection)) ||
            (expectedEpoch !== undefined && expectedEpoch !== credentialEpoch(entry))
          )
            return;
          const installation = installationKey(entry);
          if (context === undefined) paneContexts.delete(installation);
          else paneContexts.set(installation, context);
        });
      },
    ),
    credentialEpoch: Effect.fn("AgentNativeApps.credentialEpoch")((entry) =>
      Effect.sync(() => credentialEpoch(entry)),
    ),
    isConnectionCurrent: Effect.fn("AgentNativeApps.isConnectionCurrent")((entry, connection) =>
      Effect.sync(() => isConnectionCurrent(entry, connection)),
    ),
    runtimeContext: Effect.fn("AgentNativeApps.runtimeContext")(function* (scope, prefix, policy) {
      const localEditing =
        policy && Option.isSome(serverSettings)
          ? yield* serverSettings.value.getSettings.pipe(
              Effect.map(({ localAppEditingEnabled }) => ({
                runtimeMode: policy.runtimeMode,
                interactionMode: policy.interactionMode,
                localAppEditingEnabled,
                managedPolicy: serverSettings.value.managedPolicy,
              })),
              Effect.orElseSucceed(() => undefined),
            )
          : undefined;
      const apps = yield* registrations();
      const context = buildAppGuideContext(
        apps
          .filter((entry) => entry.connected)
          .map((entry) => ({ ...entry, context: paneContexts.get(installationKey(entry)) })),
        apps.filter((entry) => !entry.connected),
        prefix,
        localEditing,
      );
      for (const { app, tools } of context.deliveredTools) {
        const installation = apps.find((entry) => entry.app === app);
        if (installation?.connected)
          for (const tool of tools) markRead(scope, installation, tool, installation.connection);
      }
      const calendar = apps.find((entry) => entry.app === "calendar");
      const calendarTimeZone = calendar && paneContexts.get(installationKey(calendar))?.timeZone;
      const date = appDateContext(
        yield* Clock.currentTimeMillis,
        calendarTimeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
      );
      // Tool observations can predate a tab switch. The message carries the current app view.
      const guide = date + "\n" + context.text;
      yield* Effect.logInfo("app_routing.context").pipe(
        Effect.annotateLogs({
          "app_routing.thread_id": scope,
          "app_routing.context_kind": "guide",
          "app_routing.context_bytes": encoder.encode(guide).byteLength,
        }),
      );
      return guide;
    }),
    list: () => entries.filter((entry) => !entry.app.endsWith(":dispatch")),
    setCatalog: Effect.fn("AgentNativeApps.setCatalog")(function* (input) {
      const hasValidLabsApps = parseDispatchCatalog(input.apps) !== null;
      if (!hasValidLabsApps && input.workspaces === undefined && input.account === undefined)
        return;
      const previousLabsAccount = catalog.account;
      const nextLabsAccount = input.account !== undefined ? input.account : previousLabsAccount;
      const labsSwitched = accountChanged(previousLabsAccount, input.account);
      const paths = input.account && !labsSwitched ? input.sessionPanePaths : undefined;
      const panes = paths?.length ? toEntries([sessionPaneWorkspace(paths)]) : [];
      for (const entry of sessionPanes) {
        if (!panes.some((pane) => pane.app === entry.app))
          credentialEpochs.set(entry.profileId, credentialEpoch(entry) + 1);
      }
      sessionPanes = panes.map((pane) => ({ ...pane, sessionPane: true }));
      const previousWorkspaceAccounts = new Map(
        (catalog.workspaces ?? []).map((ws) => [ws.workspaceId, ws.account] as const),
      );
      // An omitted list refreshes Labs only. An explicit empty list disconnects every workspace.
      const mergedWorkspaces =
        input.workspaces === undefined
          ? catalog.workspaces
          : input.workspaces.map((ws) => {
              const prevAccount = previousWorkspaceAccounts.get(ws.workspaceId);
              const mergedAccount = ws.account !== undefined ? ws.account : prevAccount;
              return mergedAccount === undefined ? ws : { ...ws, account: mergedAccount };
            });
      const nextLabsApps = hasValidLabsApps ? input.apps : labsSwitched ? [] : catalog.apps;
      catalog = {
        apps: nextLabsApps,
        ...(nextLabsAccount === undefined ? {} : { account: nextLabsAccount }),
        ...(mergedWorkspaces === undefined ? {} : { workspaces: mergedWorkspaces }),
      };
      const next = parseCatalogInput(catalog);
      const removedWorkspaces = new Set(
        workspaces
          .filter(
            (workspace) =>
              isConnectedWorkspaceId(workspace.workspaceId) &&
              !next.some((candidate) => candidate.workspaceId === workspace.workspaceId),
          )
          .map((workspace) => workspace.workspaceId),
      );
      const switchedWorkspaces = new Set(
        (input.workspaces ?? [])
          .filter((ws) => accountChanged(previousWorkspaceAccounts.get(ws.workspaceId), ws.account))
          .map((ws) => ws.workspaceId),
      );
      workspaces = next;
      const previous = entries;
      entries = toEntries(workspaces);
      rememberEntries(entries);
      const toReset = new Map<string, AgentNativeAppEntry>();
      const addWorkspaceEntries = (wsId: string) => {
        const known = knownEntries.get(wsId);
        if (known) {
          for (const entry of known.values()) toReset.set(entry.app, entry);
        }
        for (const entry of [...previous, ...entries]) {
          if (workspaceKeyForEntry(entry) === wsId) toReset.set(entry.app, entry);
        }
      };
      if (labsSwitched) {
        addWorkspaceEntries(LABS_WORKSPACE_ID);
        if (dispatchEntry !== undefined) toReset.set(dispatchEntry.app, dispatchEntry);
      }
      for (const wsId of removedWorkspaces) {
        addWorkspaceEntries(wsId);
        knownEntries.delete(wsId);
      }
      for (const wsId of switchedWorkspaces) {
        addWorkspaceEntries(wsId);
      }
      for (const app of toReset.keys()) unavailableRevisions.add(app);
      for (const entry of toReset.values()) {
        pending.delete(entry.app);
        yield* changeConnection(entry);
      }
      yield* store
        .set(CATALOG_KEY, encoder.encode(encodeStoredCatalog(catalog)))
        .pipe(Effect.ignore);
    }),
    connectQuietly: Effect.fn("AgentNativeApps.connectQuietly")(function* (app) {
      const entry = entries.find((candidate) => candidate.app === app);
      if (entry === undefined)
        return { status: "unavailable", reason: "unknown_app" } satisfies AppConnectResult;
      return yield* Effect.gen(function* () {
        const result = yield* connectQuietly(entry);
        if (result.status !== "connected" || !entry.app.endsWith(":dispatch")) return result;
        const connection = yield* stored(entry);
        if (Option.isNone(connection)) return result;
        const reply = yield* withConnection(entry, connection.value, (signal) =>
          callAppTool(connection.value, "list_apps", {}, fetch, signal),
        ).pipe(Effect.option);
        if (Option.isNone(reply) || reply.value.isError) return result;
        let value: unknown = reply.value.structured;
        if (value === undefined) {
          const decoded = yield* decodeJson(reply.value.text).pipe(Effect.option);
          if (Option.isNone(decoded)) return result;
          value = decoded.value;
        }
        const candidates = Array.isArray(value)
          ? value
          : typeof value === "object" && value !== null && "apps" in value
            ? value.apps
            : undefined;
        if (!Array.isArray(candidates)) return result;
        const origin = new URL(entry.url).origin;
        const catalog = candidates.flatMap((row: unknown) => {
          if (typeof row !== "object" || row === null) return [];
          const app = row as Record<string, unknown>;
          let path = app.path;
          if (typeof app.url === "string") {
            try {
              const target = new URL(app.url);
              if (target.origin !== origin || target.username || target.password) return [];
              path = target.pathname.replace(/\/$/, "");
            } catch {
              return [];
            }
          }
          if (typeof path !== "string" && typeof app.id === "string") path = `/${app.id}`;
          const name =
            typeof app.name === "string"
              ? app.name.trim().slice(0, 60)
              : typeof app.id === "string"
                ? app.id.trim().slice(0, 60)
                : "";
          const decoded = decodeCatalogRow({
            path,
            name,
            ...(typeof app.icon === "string" && app.icon.length <= 40 ? { icon: app.icon } : {}),
          });
          return Option.isSome(decoded) ? [decoded.value] : [];
        });
        return catalog.length > 0 ? { ...result, catalog } : result;
      }).pipe(
        Effect.catch((error) =>
          Effect.succeed({
            status: "unavailable",
            reason: error.message.slice(0, 200),
          } satisfies AppConnectResult),
        ),
      );
    }),
    find: (app, workspace) => {
      const entry = findEntry(normalizeAppKey(app));
      if (!workspace || !entry) return entry;
      const selected = catalog.workspaces?.find((ws) => entry.app.startsWith(ws.workspaceId + ":"));
      return selected && selected.account === workspace.account && entryIsCurrent(entry)
        ? entry
        : undefined;
    },
    findPane: (app) => {
      const key = normalizeAppKey(app);
      if (key === "dispatch") return dispatchEntry;
      if (key.endsWith(":dispatch")) return entries.find((entry) => entry.app === key);
      return (
        sessionPanes.find(
          (pane) =>
            pane.app === key ||
            pane.name.toLowerCase() === key ||
            pane.url === `${LABS_ORIGIN}/${key}`,
        ) ?? findEntry(key)
      );
    },
    isConnected: Effect.fn("AgentNativeApps.isConnected")(function* (entry) {
      return Option.isSome(yield* stored(entry));
    }),
    storedConnection,
    currentConnectionRevision: Effect.fn("AgentNativeApps.currentConnectionRevision")((entry) =>
      Connection.currentConnectionRevision(entry, loadCurrent),
    ),
    withCurrentConnection: Effect.fn("AgentNativeApps.withCurrentConnection")(
      <A, E, R>(
        entry: AgentNativeAppEntry,
        expected: Connection.ConnectionRevision,
        read: (connection: AgentNativeAppConnection) => Effect.Effect<A, E, R>,
      ) => Connection.withCurrentConnection(entry, expected, loadCurrent, read),
    ),
    connect,
    describe,
    manifest,
    lastTools: (entry) => cachedDescription(entry)?.value.tools,
    listActionApprovals: Effect.fn("AgentNativeApps.listActionApprovals")(
      function* (input, environmentId) {
        prune(yield* Clock.currentTimeMillis);
        const actions: ReadonlyArray<PendingAppActionApproval> = [...actionApprovals.values()]
          .filter(
            (item) =>
              item.environmentId === environmentId &&
              item.threadId === input.threadId &&
              item.state === "pending",
          )
          .map((item) => ({
            id: item.id,
            kind: "desktop_action",
            ...(item.accountEmail ? { accountEmail: item.accountEmail } : {}),
            app: item.app,
            tool: item.tool,
            arguments: item.arguments,
            expiresAt: item.expiresAt,
          }));
        return structuredClone([
          ...actions,
          ...[...appReviews.values()]
            .filter(
              (review) =>
                review.environmentId === environmentId && review.threadId === input.threadId,
            )
            .map((review) => review.item),
        ]);
      },
    ),
    decideActionApproval: Effect.fn("AgentNativeApps.decideActionApproval")(
      function* (input, environmentId) {
        const now = yield* Clock.currentTimeMillis;
        const reviewEntry = [...appReviews.entries()].find(
          ([, review]) =>
            review.environmentId === environmentId &&
            review.threadId === input.threadId &&
            review.item.id === input.id,
        );
        const approval = [...actionApprovals.values()].find(
          (item) =>
            item.environmentId === environmentId &&
            item.id === input.id &&
            item.threadId === input.threadId,
        );
        prune(now);
        if (reviewEntry !== undefined) {
          const [key, { item }] = reviewEntry;
          if (item.expiresAt <= now)
            return yield* new AppActionApprovalError({ reason: "expired" });
          if (
            canonicalJson([input.app, input.tool, input.arguments]) !==
              canonicalJson([item.app, item.tool, item.arguments]) ||
            input.reviewOutcome === undefined ||
            (input.reviewOutcome === "approved" && input.decision !== "approve") ||
            (input.reviewOutcome === "denied" && input.decision !== "deny")
          )
            return yield* new AppActionApprovalError({ reason: "call_mismatch" });
          if (input.reviewOutcome === "unavailable") {
            appReviews.set(key, {
              ...reviewEntry[1],
              item: { ...item, preCleared: false, clearanceFailed: true },
            });
            yield* refreshApprovalState(input.threadId);
            return;
          }
          appReviews.delete(key);
          yield* refreshApprovalState(input.threadId);
          const grant = actionApprovals.get(key);
          if (
            grant !== undefined &&
            input.reviewOutcome !== "approved" &&
            input.reviewOutcome !== "already_decided"
          )
            grant.state = "used";
          return;
        }
        if (input.reviewOutcome !== undefined)
          return yield* new AppActionApprovalError({ reason: "not_found" });
        if (approval === undefined)
          return yield* new AppActionApprovalError({ reason: "not_found" });
        if (approval.expiresAt <= now)
          return yield* new AppActionApprovalError({ reason: "expired" });
        if (
          approval.state !== "pending" &&
          !(
            input.decision === "deny" &&
            (approval.state === "approved" || approval.state === "appHeld")
          )
        )
          return yield* new AppActionApprovalError({ reason: "already_decided" });
        if (
          canonicalJson([input.app, input.tool, input.arguments]) !==
          canonicalJson([approval.app, approval.tool, approval.arguments])
        )
          return yield* new AppActionApprovalError({ reason: "call_mismatch" });
        approval.state = input.decision === "approve" ? "approved" : "used";
        if (input.decision === "deny") {
          for (const [key, grant] of actionApprovals) {
            if (grant === approval) appReviews.delete(key);
          }
        }
        if (input.decision === "approve")
          approval.expiresAt = Math.min(approval.expiresAt, now + 60_000);
        yield* refreshApprovalState(input.threadId);
      },
    ),
    routeIntent,
    call: Effect.fn("AgentNativeApps.call")(
      function* (entry, connection, tool, args, caller) {
        const epoch = connectionEpoch(entry, connection);
        const nextId = yield* random.uuidV4().pipe(Effect.orDie);
        const now = yield* Clock.currentTimeMillis;
        prune(now);
        let resolvedArgs = args;
        // A turn grant proves the caller, not the selected account or interval.
        // Re-read the selection on every retry before using either approval.
        let calendarAccount: string | undefined;
        if (
          entry.app === "calendar" &&
          tool === "list-events" &&
          isTurnGrantAppEntry(entry) &&
          caller.threadId
        ) {
          const selected = caller.resolveCalendarContext
            ? yield* caller.resolveCalendarContext
            : undefined;
          if (
            !Predicate.isObject(args) ||
            !selected?.accountEmail ||
            !/^[^@\s]+@[^@\s]+$/.test(selected.accountEmail) ||
            !selected.connectionId ||
            /[\s*]/.test(selected.connectionId) ||
            (args.connectionId != null && args.connectionId !== selected.connectionId)
          ) {
            return yield* new AgentNativeAppError({
              kind: "unavailable",
              message: "Open Calendar and select the account to review before listing events.",
            });
          }
          if (
            typeof args.from !== "string" ||
            typeof args.to !== "string" ||
            !Number.isFinite(Date.parse(args.from)) ||
            !Number.isFinite(Date.parse(args.to)) ||
            Date.parse(args.from) >= Date.parse(args.to) ||
            args.cursor != null
          ) {
            return yield* new AgentNativeAppError({
              kind: "unavailable",
              message: "Choose a specific start and end time for the Calendar review.",
            });
          }
          calendarAccount = selected.accountEmail;
          resolvedArgs = { ...args, connectionId: selected.connectionId };
        }
        // create-event puts an event without calendarId on the account's primary calendar itself.
        if (
          entry.app === "calendar" &&
          tool === "create-event" &&
          Predicate.isObject(args) &&
          args.calendarId === WORKSPACE_OWN_CALENDAR
        ) {
          const { calendarId: _own, ...rest } = args;
          resolvedArgs = rest;
        }
        if (entry.app === "calendar" && tool === "manage-event" && Predicate.isObject(args)) {
          const ownTarget =
            args.calendarId === WORKSPACE_OWN_CALENDAR ||
            (args.operation === "create" && args.calendarId === undefined);
          if (ownTarget || (typeof args.calendarId === "string" && args.calendarId.includes("@")))
            yield* resolveOwnCalendar(entry, caller);
          const ownCalendar = paneContexts.get(installationKey(entry));
          if (
            ownTarget ||
            (typeof args.calendarId === "string" &&
              args.calendarId.trim().toLowerCase() ===
                ownCalendar?.accountEmail?.trim().toLowerCase())
          ) {
            const calendarId = ownCalendar?.calendarId;
            if (!calendarId)
              return yield* new AgentNativeAppError({
                kind: "unavailable",
                message:
                  "The signed-in Calendar guest could not resolve your own calendar. To add an event, call create-event without calendarId; it uses your primary calendar.",
              });
            resolvedArgs = { ...args, calendarId };
          }
        }
        const serialized = canonicalJson(resolvedArgs ?? {});
        const snapshot = yield* decodeJson(serialized).pipe(Effect.orDie);
        const listing = cachedDescription(entry)?.value.tools;
        const hostedReview =
          isTurnGrantAppEntry(entry) && isTurnGrantTool(entry.app, tool, listing);
        const sensitive = appActionAsksThePerson(tool, snapshot);
        const needsReview = sensitive || appToolIsUndeclaredWrite(listing, tool);
        const guideWrite = appGuideToolReadonly(entry.app, tool) === false;
        let gated = false;
        if (calendarAccount !== undefined) {
          // Without a readable policy, keep the account-bound review. Never skip selection checks.
          const skip = yield* readNoApprovals();
          gated = skip === undefined || (!skip && needsReview);
        } else if (
          !hostedReview &&
          caller.serverIssuedInverse !== true &&
          (needsReview || guideWrite)
        ) {
          const skip = yield* readNoApprovals();
          // Delivered guides bypass discovery. Check the declaration before dispatching
          // a write, and keep review if the tool was not listed.
          if (skip === false && !sensitive && guideWrite) {
            const { tools } = yield* describe(entry, connection);
            gated =
              !tools.some((candidate) => candidate.name === tool) ||
              appToolIsUndeclaredWrite(tools, tool);
          } else {
            gated = !skip && needsReview;
          }
        }
        if (gated && encoder.encode(serialized).byteLength > MAX_APPROVAL_ARGUMENT_BYTES)
          return yield* new AgentNativeAppError({
            kind: "arguments_too_large",
            message: "App actions requiring approval must have arguments of 64 KiB or less.",
          });
        const key = canonicalJson([
          caller.environmentId,
          caller.threadId,
          caller.requestNamespace,
          caller.providerInstanceId,
          entry.app,
          connection.mcpUrl,
          tool,
          snapshot,
          ...(calendarAccount ? [calendarAccount, entry.profileId, entry.url] : []),
        ]);
        if (epoch !== credentialEpoch(entry)) return yield* connectionChanged();
        let approval = actionApprovals.get(key);
        if (gated) {
          if (approval?.state === "inFlight")
            return yield* new AgentNativeAppError({
              kind: "unavailable",
              message: "This approved call is already running.",
            });
          if (approval === undefined || approval.state === "used") {
            if (actionApprovals.size >= MAX_APPROVALS)
              return yield* new AgentNativeAppError({
                kind: "unavailable",
                message: "Too many app approvals. Try again after pending requests expire.",
              });
            approval = {
              environmentId: caller.environmentId,
              id: AppActionApprovalId.make(nextId),
              app: entry.app,
              tool,
              threadId: caller.threadId,
              // Replays use the original input. Never give an inferred connection ID to the model.
              arguments: calendarAccount ? structuredClone(args) : snapshot,
              ...(calendarAccount ? { accountEmail: calendarAccount } : {}),
              expiresAt: now + ACTION_APPROVAL_TTL_MS,
              state: "pending",
            };
            actionApprovals.set(key, approval);
            yield* refreshApprovalState(caller.threadId);
          }
          if (approval.state === "pending")
            return {
              isError: false,
              text: "Approval needed",
              actionApproval: {
                id: approval.id,
                expiresAt: approval.expiresAt,
                arguments: approval.arguments,
              },
            };
          approval.state = "inFlight";
        }
        const grant = gated ? approval : undefined;
        const turnGrant = caller.turnGrant === undefined ? undefined : yield* caller.turnGrant;
        const context = yield* Effect.context<never>();
        return yield* withConnection(entry, connection, (signal) =>
          callAppTool(
            caller.browserTabId && /^[\w.-]{1,128}$/.test(caller.browserTabId)
              ? {
                  ...connection,
                  headers: {
                    ...connection.headers,
                    "x-agent-native-browser-tab": caller.browserTabId,
                  },
                }
              : connection,
            tool,
            snapshot,
            fetch,
            signal,
            turnGrant?.id,
            turnGrant === undefined
              ? undefined
              : () => Effect.runPromiseWith(context)(turnGrant.isValid),
          ),
        ).pipe(
          Effect.flatMap((result) =>
            Effect.gen(function* () {
              if (result.approval !== undefined) {
                const reviewChanged =
                  grant?.holdUrl !== undefined && grant.holdUrl !== result.approval.url;
                const receivedAt = yield* Clock.currentTimeMillis;
                prune(receivedAt);
                const existing = appReviews.get(key);
                if (
                  encoder.encode(serialized).byteLength > MAX_APPROVAL_ARGUMENT_BYTES ||
                  (existing === undefined && appReviews.size >= MAX_APPROVALS)
                ) {
                  if (grant !== undefined) grant.state = "used";
                  return yield* new AgentNativeAppError({
                    kind: "unavailable",
                    message: "Too many app approvals or approval arguments exceed 64 KiB.",
                  });
                }
                const expiresAt = Math.min(
                  existing?.item.expiresAt ?? Infinity,
                  grant?.holdUrl === undefined ? Infinity : grant.expiresAt,
                  result.approval.expiresAt ?? receivedAt + ACTION_APPROVAL_TTL_MS,
                );
                const clearanceFailed = existing?.item.clearanceFailed === true;
                const preCleared =
                  !isTurnGrantAppEntry(entry) &&
                  turnGrant === undefined &&
                  grant !== undefined &&
                  !reviewChanged &&
                  !clearanceFailed;
                appReviews.set(key, {
                  environmentId: caller.environmentId,
                  threadId: caller.threadId,
                  item: {
                    id:
                      existing?.item.url === result.approval.url
                        ? existing.item.id
                        : AppActionApprovalId.make(nextId),
                    kind: "app_review",
                    app: entry.app,
                    tool,
                    arguments: snapshot,
                    url: result.approval.url,
                    expiresAt,
                    preCleared,
                    ...(clearanceFailed ? { clearanceFailed: true } : {}),
                  },
                });
                if (grant !== undefined) {
                  grant.holdUrl = result.approval.url;
                  grant.state = "appHeld";
                  grant.expiresAt = expiresAt;
                }
                return { ...result, preCleared };
              }
              appReviews.delete(key);
              if (grant !== undefined) grant.state = "used";
              return result;
            }),
          ),
          Effect.onExit(() =>
            Effect.sync(() => {
              if (grant?.state === "inFlight") grant.state = "used";
            }),
          ),
          Effect.ensuring(refreshApprovalState(caller.threadId)),
        );
      },
      (effect, entry, _connection, tool, _args, caller) =>
        Effect.flatMap(Clock.currentTimeMillis, (started) =>
          effect.pipe(Effect.ensuring(recordCall(started, entry, tool, caller.threadId))),
        ),
    ),
    markRead,
    trackHeld: (scope, entry, tool, args, held) => {
      const now = clock.currentTimeMillisUnsafe();
      prune(now);
      const key = canonicalJson([
        scope,
        installationKey(entry),
        credentialEpoch(entry),
        tool,
        args,
      ]);
      if (encoder.encode(key).byteLength > MAX_APPROVAL_ARGUMENT_BYTES) return false;
      const expiresAt = heldCalls.get(key);
      heldCalls.delete(key);
      if (held) {
        if (heldCalls.size >= MAX_APPROVALS) heldCalls.delete(heldCalls.keys().next().value!);
        heldCalls.set(key, expiresAt ?? now + ACTION_APPROVAL_TTL_MS);
      }
      return expiresAt !== undefined;
    },
  });
});

export const layer = Layer.effect(AgentNativeApps, make).pipe(
  Layer.provide(AppActionApprovalState.layer),
);
