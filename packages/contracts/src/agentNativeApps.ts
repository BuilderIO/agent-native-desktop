import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SchemaIssue from "effect/SchemaIssue";
import {
  MessageId,
  ProjectId,
  RunId,
  ThreadId,
  TrimmedNonEmptyString,
  TurnItemId,
} from "./baseSchemas.ts";

const TURN_GRANT_APPS = [
  { app: "calendar", basePath: "/calendar-2" },
  { app: "mail", basePath: "/mail-2" },
  { app: "team-chat", basePath: "/slack-2" },
  { app: "content", basePath: "/content-2" },
] as const;

/** Tool-listing key an app sets on a tool that may use the foreground user-turn grant. */
const USER_TURN_TOOL_META_KEY = "agent-native/userTurn";

// Only for apps whose tool listing carries no userTurn metadata; remove one release after every app ships it.
const LEGACY_TURN_GRANT_TOOLS: Record<string, ReadonlyArray<string>> = {
  calendar: ["list-events", "manage-event", "create-event"],
  mail: [
    "manage-gmail-draft",
    "manage-gmail-thread",
    "send-gmail-message",
    "get-mail-split-config",
    "read-mail-thread",
    "list-mail-for-chat",
    "update-mail-split-config",
  ],
};

export function isTurnGrantApp(app: string, baseUrl?: string): boolean {
  const policy = TURN_GRANT_APPS.find((entry) => entry.app === app);
  if (!policy) return false;
  // Review records lack a configured base URL, so clients require a click for every deployment.
  if (baseUrl === undefined) return true;
  return URL.canParse(baseUrl) && new URL(baseUrl).pathname.endsWith(policy.basePath);
}

const userTurnKind = (tool: {
  readonly _meta?: unknown;
}): "read" | "approval" | "direct" | undefined => {
  const meta = tool._meta;
  const kind =
    typeof meta === "object" && meta !== null
      ? (meta as Record<string, unknown>)[USER_TURN_TOOL_META_KEY]
      : undefined;
  return kind === "read" || kind === "approval" || kind === "direct" ? kind : undefined;
};

/**
 * Whether `tool` may use the foreground user-turn grant, decided by the app's own tool metadata.
 * A listing that marks any tool decides for all of them, so an unmarked tool gets no grant; only
 * a missing listing or one with no marks at all falls back to the legacy name list.
 */
export function isTurnGrantTool(
  app: string,
  tool: string | undefined,
  listing: ReadonlyArray<{ readonly name: string; readonly _meta?: unknown }> | undefined,
): boolean {
  if (tool === undefined || !TURN_GRANT_APPS.some((entry) => entry.app === app)) return false;
  if (listing?.some((entry) => userTurnKind(entry) !== undefined))
    return listing.some((entry) => entry.name === tool && userTurnKind(entry) !== undefined);
  return LEGACY_TURN_GRANT_TOOLS[app]?.includes(tool) ?? false;
}

export function isWorkspaceAppApprovalUrl(baseUrl: string, reviewUrl: string): boolean {
  try {
    const base = new URL(baseUrl);
    const review = new URL(reviewUrl);
    // Compare the raw path too: URL parsing removes dot segments and converts backslashes.
    const rawPath = /^https?:\/\/[^/?#\\@]+(\/[^?#\\]*)$/.exec(reviewUrl)?.[1];
    const root = base.pathname.replace(/\/$/, "");
    // Turn-grant reviews open on the app's page route; every other hold uses the framework route.
    const prefix = [`${root}/mcp/approvals/`, `${root}/_agent-native/mcp/approvals/`].find((path) =>
      review.pathname.startsWith(path),
    );
    return (
      (base.protocol === "https:" || base.protocol === "http:") &&
      review.origin === base.origin &&
      !review.username &&
      !review.password &&
      !base.username &&
      !base.password &&
      !/[\x00-\x20\x7f%?#]/.test(reviewUrl) &&
      rawPath === review.pathname &&
      prefix !== undefined &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        review.pathname.slice(prefix.length),
      )
    );
  } catch {
    return false;
  }
}

export const AppUpdateSuggestion = Schema.Struct({
  label: Schema.String.check(Schema.isMaxLength(60), Schema.isPattern(/^Add [^\r\n]+\?$/)),
  prompt: Schema.String.check(Schema.isMaxLength(300), Schema.isPattern(/\S/)),
});
export type AppUpdateSuggestion = typeof AppUpdateSuggestion.Type;

const receiptText = (max: number) => TrimmedNonEmptyString.check(Schema.isMaxLength(max));

const undoLabel = { label: Schema.optionalKey(receiptText(24)) };
/** For an app with no inverse action: a tap sends this request to the agent. */
const UndoPrompt = Schema.Struct({ prompt: receiptText(400), ...undoLabel });

/** What an app action changed, returned by the app as `receipt` in its result. */
export const AppActionReceipt = Schema.Struct({
  label: receiptText(60),
  undo: Schema.optionalKey(
    Schema.Union([
      /** The app's own inverse action. A tap runs it directly, with no agent turn. */
      Schema.Struct({
        action: receiptText(200),
        args: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
        ...undoLabel,
      }),
      UndoPrompt,
    ]),
  ),
});
export type AppActionReceipt = typeof AppActionReceipt.Type;

/**
 * The receipt as chats carry it. The server sets `appId` and keeps the inverse call under `undo.id`,
 * so neither a transcript nor a client can choose which app action an Undo runs.
 */
export const ActionReceipt = Schema.Struct({
  appId: receiptText(80),
  label: AppActionReceipt.fields.label,
  undo: Schema.optionalKey(
    Schema.Union([Schema.Struct({ id: receiptText(80), ...undoLabel }), UndoPrompt]),
  ),
});
export type ActionReceipt = typeof ActionReceipt.Type;

/** The tool call that left the receipt, in the thread that stores it. */
export const ActionReceiptUndoInput = Schema.Struct({ threadId: ThreadId, itemId: TurnItemId });
export type ActionReceiptUndoInput = typeof ActionReceiptUndoInput.Type;

/** What ran, so a client showing the app can refresh it. */
export const ActionReceiptUndoResult = Schema.Struct({
  app: Schema.String,
  appUrl: Schema.String,
  action: Schema.String,
});
export type ActionReceiptUndoResult = typeof ActionReceiptUndoResult.Type;

export class ActionReceiptUndoError extends Schema.TaggedError<ActionReceiptUndoError>()(
  "ActionReceiptUndoError",
  { message: Schema.String },
) {}

export const AppActionApprovalId = TrimmedNonEmptyString.pipe(Schema.brand("AppActionApprovalId"));
export type AppActionApprovalId = typeof AppActionApprovalId.Type;

export const AppActionApprovalListInput = Schema.Struct({ threadId: ThreadId });
export type AppActionApprovalListInput = typeof AppActionApprovalListInput.Type;

const approvalFields = {
  /** Display only. The server retains the resolved connection in its one-use approval key. */
  accountEmail: Schema.optionalKey(Schema.String),
  id: AppActionApprovalId,
  app: TrimmedNonEmptyString,
  tool: TrimmedNonEmptyString,
  arguments: Schema.Unknown,
  expiresAt: Schema.Number,
};
export const PendingAppActionApproval = Schema.Union([
  Schema.Struct({ ...approvalFields, kind: Schema.Literal("desktop_action") }),
  Schema.Struct({
    ...approvalFields,
    kind: Schema.Literal("app_review"),
    url: Schema.String,
    preCleared: Schema.optional(Schema.Boolean),
    clearanceFailed: Schema.optional(Schema.Boolean),
  }),
]);
export type PendingAppActionApproval = typeof PendingAppActionApproval.Type;

export function isPreClearedAppReview(request: PendingAppActionApproval): boolean {
  return (
    request.kind === "app_review" && request.preCleared === true && !isTurnGrantApp(request.app)
  );
}

export const AppActionApprovalDecisionInput = Schema.Struct({
  threadId: ThreadId,
  id: AppActionApprovalId,
  app: TrimmedNonEmptyString,
  tool: TrimmedNonEmptyString,
  arguments: Schema.Unknown,
  decision: Schema.Literals(["approve", "deny"]),
  reviewOutcome: Schema.optional(
    Schema.Literals(["approved", "denied", "expired", "already_decided", "unavailable"]),
  ),
});
export type AppActionApprovalDecisionInput = typeof AppActionApprovalDecisionInput.Type;

export class AppActionApprovalError extends Schema.TaggedError<AppActionApprovalError>()(
  "AppActionApprovalError",
  { reason: Schema.Literals(["expired", "already_decided", "not_found", "call_mismatch"]) },
) {
  override get message(): string {
    switch (this.reason) {
      case "call_mismatch":
        return "This approval does not match the displayed app call. Nothing was approved.";
      case "expired":
        return "This approval expired. Ask the agent to try again.";
      case "already_decided":
        return "This approval was already decided or used.";
      case "not_found":
        return "This approval no longer exists.";
    }
  }
}

export const AppActionApprovalSummary = Schema.Struct({
  id: Schema.String,
  headline: Schema.String,
  preCleared: Schema.optionalKey(Schema.Boolean),
});
export type AppActionApprovalSummary = typeof AppActionApprovalSummary.Type;

export const WorkspaceAppPaneInput = Schema.Struct({
  selectedCalendarOnly: Schema.optionalKey(Schema.Boolean),
  operation: Schema.optional(
    Schema.Literals(["mintTurnGrant", "readContext", "claimTab", "approveDevice"]),
  ),
  /** For `approveDevice`: the app's device page for an access request this desktop's server made. */
  approvalUrl: Schema.optional(Schema.String),
  toolDone: Schema.optional(Schema.String),
  expectedFields: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  refreshPath: Schema.optional(Schema.String),
  removedId: Schema.optional(Schema.String),
  revealId: Schema.optional(Schema.String),
  search: Schema.optional(Schema.String),
  app: Schema.String,
  baseUrl: Schema.String,
  path: Schema.optional(Schema.String),
  click: Schema.optional(Schema.String),
  type: Schema.optional(Schema.String),
  /** The pane is only being shown: return once the route is confirmed, after a short settle. */
  show: Schema.optional(Schema.Boolean),
  /** After a read elsewhere: bring this app forward, or answer `unchanged` without reading when it already shows the route. */
  follow: Schema.optional(Schema.Boolean),
});
export type WorkspaceAppPaneInput = typeof WorkspaceAppPaneInput.Type;

export const WorkspaceAppTurnGrantResult = Schema.Union([
  Schema.Struct({
    grantId: Schema.String.check(Schema.isTrimmed(), Schema.isPattern(/^[\x21-\x7E]{1,512}$/)),
  }),
  Schema.Struct({ code: Schema.Literals(["pane_not_available", "sign_in_required"]) }),
  Schema.Struct({
    code: Schema.Literal("mint_refused"),
    httpStatus: Schema.optionalKey(Schema.Number),
  }),
]);
export type WorkspaceAppTurnGrantResult = typeof WorkspaceAppTurnGrantResult.Type;

/** The pane's own browser tab, made the app's most recently used one so tab-scoped actions reach it. */
export const WorkspaceAppTabClaimResult = Schema.Union([
  Schema.Struct({ tabId: Schema.String }),
  Schema.Struct({
    code: Schema.Literals(["pane_not_available", "sign_in_required", "claim_refused"]),
  }),
]);
export type WorkspaceAppTabClaimResult = typeof WorkspaceAppTabClaimResult.Type;

export const WorkspaceAppPaneContext = Schema.Struct({
  connectionId: Schema.optionalKey(Schema.String),
  calendarId: Schema.optionalKey(Schema.String),
  accountEmail: Schema.optionalKey(Schema.String),
  timeZone: Schema.optionalKey(Schema.String),
  teamId: Schema.optionalKey(Schema.String),
});
export type WorkspaceAppPaneContext = typeof WorkspaceAppPaneContext.Type;

export const WorkspaceAppPaneResult = Schema.Union([
  Schema.Struct({
    app: Schema.String,
    url: Schema.String,
    title: Schema.String,
    screen: Schema.String,
    note: Schema.optionalKey(Schema.String),
    context: Schema.optionalKey(WorkspaceAppPaneContext),
    /** A follow found this app already on screen at that route, so nothing was read or moved. */
    unchanged: Schema.optionalKey(Schema.Literal(true)),
  }),
  Schema.Struct({
    app: Schema.String,
    status: Schema.Literal("error"),
    code: Schema.Literals([
      "pane_not_available",
      "navigation_failed",
      "sign_in_required",
      "invalid_request",
    ]),
    message: Schema.String,
  }),
]);
export type WorkspaceAppPaneResult = typeof WorkspaceAppPaneResult.Type;

/** Sent while the agent turn starts; the hosted route action reads only these three fields. */
export const AppIntentRouteInput = Schema.Struct({
  threadId: ThreadId,
  message: Schema.String.check(Schema.isMaxLength(4000)),
  openApp: Schema.optional(Schema.String.check(Schema.isMaxLength(64))),
  previousTurn: Schema.optional(Schema.String.check(Schema.isMaxLength(2000))),
});
export type AppIntentRouteInput = typeof AppIntentRouteInput.Type;

/** One app of Dispatch's installed list, reduced to what the desktop catalog reads. */
export const AppCatalogRow = Schema.Struct({
  path: Schema.String.check(Schema.isMaxLength(32)),
  name: Schema.String.check(Schema.isMaxLength(60)),
  icon: Schema.optional(Schema.String.check(Schema.isMaxLength(40))),
});
/** Opaque non-PII account fingerprint for a workspace session, or null when explicitly signed out. */
export const AppCatalogAccount = Schema.NullOr(Schema.String.check(Schema.isMaxLength(64)));
export const AppCatalogSetInput = Schema.Struct({
  apps: Schema.Array(AppCatalogRow).check(Schema.isMaxLength(200)),
  /** Pane routes confirmed by the live Labs session. Never persist these as installed apps. */
  sessionPanePaths: Schema.optional(
    Schema.Array(Schema.String.check(Schema.isMaxLength(32))).check(Schema.isMaxLength(200)),
  ),
  account: Schema.optional(AppCatalogAccount),
  workspaces: Schema.optional(
    Schema.Array(
      Schema.Struct({
        origin: Schema.String.check(Schema.isMaxLength(2048)),
        workspaceId: Schema.String.check(Schema.isMaxLength(20)),
        displayName: Schema.String.check(Schema.isMaxLength(60)),
        account: Schema.optional(AppCatalogAccount),
        apps: Schema.Array(AppCatalogRow).check(Schema.isMaxLength(200)),
      }),
    ).check(Schema.isMaxLength(50)),
  ),
});
export type AppCatalogSetInput = typeof AppCatalogSetInput.Type;

export const AppConnectInput = Schema.Struct({
  app: Schema.String.check(Schema.isMaxLength(64)),
});
export type AppConnectInput = typeof AppConnectInput.Type;

/** `needs_approval` carries the app's own device page, for the desktop to approve with the person's session. */
export const AppConnectResult = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("connected"),
    catalog: Schema.optional(Schema.Array(AppCatalogRow).check(Schema.isMaxLength(200))),
  }),
  Schema.Struct({ status: Schema.Literal("needs_approval"), approvalUrl: Schema.String }),
  Schema.Struct({ status: Schema.Literal("unavailable"), reason: Schema.String }),
]);
export type AppConnectResult = typeof AppConnectResult.Type;

/** `app` is an installed app id, or "none" when the message needs no app. */
export const AppIntentRouteResult = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("ok"),
    app: Schema.String,
    /** The request explicitly identifies the pane target. */
    paneChoice: Schema.optional(Schema.Literal(true)),
    provider: Schema.optional(Schema.String),
    model: Schema.optional(Schema.String),
    cached: Schema.optional(Schema.Boolean),
    latencyMs: Schema.optional(Schema.Number),
  }),
  Schema.Struct({
    status: Schema.Literals(["not_configured", "failed"]),
    reason: Schema.String,
    /** Dispatch's sign-in page, when the desktop can approve it with the person's own session. */
    approvalUrl: Schema.optional(Schema.String),
  }),
]);
export type AppIntentRouteResult = typeof AppIntentRouteResult.Type;

/**
 * Reads back the PostHog chart that is selected right now. The desktop answers only for a
 * discussion it delivered a mention for, and only while that same chart is still selected.
 */
export const EditorChartReadRequest = Schema.Struct({
  operation: Schema.Literal("readSelection"),
  app: Schema.Literal("posthog"),
});
export const EditorChartReadResult = Schema.Union([
  Schema.Struct({ selected: Schema.Literal(false) }),
  Schema.Struct({
    selected: Schema.Literal(true),
    title: Schema.String.check(Schema.isMaxLength(200)),
    kind: Schema.Literal("insight"),
    metadata: Schema.Record(
      Schema.String.check(Schema.isMaxLength(64)),
      Schema.Union([Schema.String.check(Schema.isMaxLength(512)), Schema.Number, Schema.Boolean]),
    ).check(Schema.isMaxProperties(24)),
  }),
]);
export type EditorChartReadResult = typeof EditorChartReadResult.Type;

// Only bounded properties on the selection attached to the message. No command or file access.
export const EditorSelectionEdit = Schema.Struct({
  target: Schema.String.check(Schema.isPattern(/^[0-9a-f-]{36}$/)),
  name: Schema.optionalKey(
    Schema.String.check(
      Schema.isMinLength(1),
      Schema.isMaxLength(96),
      Schema.isPattern(/^[^\p{Cc}\p{Cf}]+$/u),
    ),
  ),
  fill: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^#[0-9a-fA-F]{6}$/))),
  opacity: Schema.optionalKey(Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1 }))),
});
export const EditorSelectionRequest = Schema.Struct({
  ...EditorSelectionEdit.fields,
  operation: Schema.Literal("editSelection"),
  confirm: Schema.Boolean,
});

const CanvasPosition = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4095 }));
const CanvasSpan = Schema.Int.check(Schema.isBetween({ minimum: -4095, maximum: 4096 }));
// Rejections quote these so a model can copy a shape that passes. The tests decode them.
const ink = "#1e1e1e";
const DRAWING_EXAMPLE = JSON.stringify([
  { type: "rectangle", x: 0, y: 0, width: 200, height: 70, color: "#a5d8ff" },
  { type: "text", x: 60, y: 23, width: 80, height: 24, color: ink, text: "Start" },
  { type: "arrow", x: 100, y: 70, width: 0, height: 60, color: ink },
  { type: "rectangle", x: 0, y: 130, width: 200, height: 70, color: "#a5d8ff" },
  { type: "text", x: 60, y: 153, width: 80, height: 24, color: ink, text: "Next" },
]);
const SCREEN_EXAMPLE = JSON.stringify([
  { type: "frame", name: "Home", x: 0, y: 0, width: 390, height: 844, color: "#ffffff" },
  { type: "text", x: 24, y: 24, width: 200, height: 32, color: ink, text: "Welcome" },
]);
const DRAWING_HINT = `For an Excalidraw drawing, remove every frame and use your own labels and steps, for example: ${DRAWING_EXAMPLE}`;
const SCREEN_HINT = `For a FigCraft screen, put a named frame first and its layers after it, for example: ${SCREEN_EXAMPLE}`;
const LABEL_EXAMPLE = JSON.stringify({
  type: "text",
  x: 112,
  y: 88,
  width: 40,
  height: 24,
  color: ink,
  text: "yes",
});

const CODE_WINDOW_LANGUAGES = [
  "typescript",
  "javascript",
  "python",
  "rust",
  "json",
  "bash",
  "css",
] as const;

// The tool schema spans all editors. Only the host knows which guest owns a live target.
const layers = ["rectangle", "ellipse", "text"] as const;
const drawingTypes = [...layers, "diamond", "triangle", "arrow"] as const;
const drawingWithCode = [...drawingTypes, "codeWindow"] as const;
const frameTypes = [...layers, "frame"] as const;
const canvasTypes = [...drawingWithCode, "frame"] as const;
export function canvasCreationTypes(
  editor: string,
  codeWindow = false,
): readonly (typeof canvasTypes)[number][] {
  if (editor === "excalidraw") return codeWindow ? drawingWithCode : drawingTypes;
  if (editor === "figcraft") return frameTypes;
  if (editor === "photocraft" || editor.startsWith("photo-copy-")) return layers;
  return [];
}

const CanvasElement = Schema.Struct({
  type: Schema.Literals(canvasTypes),
  name: EditorSelectionEdit.fields.name,
  imageRef: Schema.optionalKey(Schema.String.check(Schema.isUUID(4))),
  x: CanvasPosition,
  y: CanvasPosition,
  width: CanvasSpan,
  height: CanvasSpan,
  color: Schema.String.check(Schema.isPattern(/^#[0-9a-fA-F]{6}$/)),
  text: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(512))),
  codeWindow: Schema.optionalKey(
    Schema.Struct({
      language: Schema.Literals(CODE_WINDOW_LANGUAGES),
      title: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64))),
      code: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(10000)),
    }),
  ),
}).check(
  Schema.makeFilter((item) => {
    if (item.type !== "codeWindow" && item.codeWindow !== undefined)
      return `Remove codeWindow from the ${item.type}.`;
    if (item.type === "codeWindow") {
      if (!item.codeWindow) return "A codeWindow needs language and code.";
      if (item.name !== undefined || item.imageRef !== undefined || item.text !== undefined)
        return "Remove name, imageRef and text from the codeWindow. Its title and code go in codeWindow.";
    }
    if (item.type === "arrow") {
      if (item.width === 0 && item.height === 0) return "An arrow needs a nonzero width or height.";
      if (item.x + item.width < 0 || item.y + item.height < 0)
        return "An arrow must end inside the 4096 × 4096 canvas.";
    } else if (item.width <= 0 || item.height <= 0)
      return "Only arrows may have a zero or negative width or height.";
    if (item.x + item.width > 4096 || item.y + item.height > 4096) return "Fit within 4096 × 4096.";
    if (item.type === "frame" && !item.name?.trim()) return "A frame needs a name.";
    if (item.name !== undefined && (!item.name.trim() || /\p{Cs}/u.test(item.name)))
      return "Use a nonblank layer name without control characters.";
    if (item.type === "codeWindow") return undefined;
    if (item.type !== "text")
      return item.text === undefined
        ? undefined
        : `Remove text from the ${item.type}. To label it, add a separate element, for example: ${LABEL_EXAMPLE}`;
    return !!item.text?.trim() && !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(item.text.replaceAll("\n", ""))
      ? undefined
      : "A text element needs nonblank text without control characters.";
  }),
);
const noCodeWindowPlacement = Schema.makeFilter(
  (content: { placement?: unknown; elements: ReadonlyArray<{ type: string }> }) =>
    content.placement !== undefined && content.elements.some((item) => item.type === "codeWindow")
      ? "Remove placement from the codeWindow. Code windows go at x and y."
      : undefined,
);
export const EditorContent = Schema.Struct({
  placement: Schema.optionalKey(
    Schema.Struct({
      anchor: Schema.Literals(["arrow", "rectangle", "ellipse", "diamond", "triangle"]),
      side: Schema.Literals(["above", "below", "left", "right"]),
    }),
  ),
  target: Schema.String.check(Schema.isUUID(4)),
  elements: Schema.Array(CanvasElement)
    .check(
      Schema.isMinLength(1),
      Schema.isMaxLength(192),
      Schema.makeFilter((items) => {
        // Name the way out: models repeat a rejected batch when the message does not.
        if (items[0]?.type === "frame") {
          const allowed = canvasCreationTypes("figcraft");
          const unsupported = items.find((item) => !allowed.includes(item.type));
          if (unsupported)
            return `FigCraft cannot create ${unsupported.type}. Keep the frame and use only ${allowed.join(", ")}. ${SCREEN_HINT}`;
        }
        if (items.some((item) => item.type === "codeWindow")) {
          if (items.some((item) => item.type !== "codeWindow"))
            return "Create code windows in their own batch, without other shapes or frames.";
          if (items.length > 1) return "Create one code window per call.";
        }
        let frame: typeof CanvasElement.Type | undefined;
        let groupSize = 0;
        for (const item of items) {
          groupSize = item.type === "frame" ? 1 : groupSize + 1;
          if (groupSize > 64)
            return frame
              ? "Use at most 63 layers per FigCraft frame."
              : "Use at most 64 objects for a drawing without frames.";
          if (
            item.imageRef !== undefined &&
            (!frame || (item.type !== "rectangle" && item.type !== "ellipse"))
          )
            return "An imageRef needs a rectangle or ellipse inside a FigCraft frame.";
          if (item.type === "frame") {
            if (!frame && item !== items[0])
              return `Move the frame to the start of the batch. ${SCREEN_HINT} ${DRAWING_HINT}`;
            frame = item;
          } else if (!frame && item.name !== undefined) {
            return "Remove name from layers outside a FigCraft frame.";
          } else if (
            frame &&
            (item.x + item.width > frame.width || item.y + item.height > frame.height)
          )
            return `Fit each layer inside its frame, using frame-local coordinates. ${SCREEN_HINT}`;
        }
        return undefined;
      }),
    )
    .pipe(
      Schema.catchDecoding((issue) => {
        // MCP collects all failures. Keep the first layer index for each distinct field and hint.
        if (issue._tag !== "Composite" || issue.issues.length < 2) return Effect.fail(issue);
        const format = SchemaIssue.makeFormatterDefault();
        const hint = (error: SchemaIssue.Issue) =>
          format(error._tag === "Pointer" ? error.issue : error);
        const [first, ...rest] = issue.issues;
        const seen = new Set([hint(first)]);
        const other = rest.filter((error) => {
          const key = hint(error);
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        });
        return Effect.fail(new SchemaIssue.Composite(issue.ast, [first, ...other]));
      }),
    ),
}).check(noCodeWindowPlacement);
export const EditorContentRequest = Schema.Struct({
  ...EditorContent.fields,
  operation: Schema.Literal("createContent"),
  confirm: Schema.Boolean,
}).check(noCodeWindowPlacement);

/**
 * Why a create, selection edit or element update was not applied: renderer or `guest-*` frame
 * reasons, `unknown` for anything unlisted, `legacy` for none. Every tool that applies an edit returns
 * the closed reason so the model can distinguish stale requests from temporary failures.
 * `NotAppliedOutcome` is what it counts as.
 */
export const CanvasCreateReason = Schema.Literals([
  "dialog-declined",
  "dialog-busy",
  "grant-revoked",
  "grant-expired",
  "capture-changed",
  "frame-hidden",
  "input-refused",
  "post-busy",
  "post-timeout",
  "guest-stale-target",
  "guest-unavailable",
  "guest-pending",
  "guest-label-editing",
  "guest-moving",
  "guest-no-anchor",
  "guest-no-aim-modal",
  "guest-no-aim-not-canvas",
  "guest-paste-unhandled",
  "unknown",
  "legacy",
]);
export type CanvasCreateReason = typeof CanvasCreateReason.Type;

/** Why building and saving app source did not apply. */
export const ApplySourceReason = Schema.Literals([
  "needs-approval",
  "no-editor",
  "stale",
  "baseline",
  "clean",
  "changed",
  "rejected",
  "build-failed",
]);
export type ApplySourceReason = typeof ApplySourceReason.Type;

export const NotAppliedReason = Schema.Union([CanvasCreateReason, ApplySourceReason]);
export type NotAppliedReason = typeof NotAppliedReason.Type;

/** What a change that was not applied counts as, by its closed reason. */
export type NotAppliedOutcome = "cancelled" | "blocked" | "failed" | "unknown";

export const NOT_APPLIED_OUTCOME: Readonly<Record<NotAppliedReason, NotAppliedOutcome>> = {
  // The person said no.
  "dialog-declined": "cancelled",
  // The target, frame, grant or editor was unavailable, busy, changed or refused the input.
  "dialog-busy": "blocked",
  "grant-revoked": "blocked",
  "grant-expired": "blocked",
  "capture-changed": "blocked",
  "frame-hidden": "blocked",
  "input-refused": "blocked",
  "post-busy": "blocked",
  "guest-stale-target": "blocked",
  "guest-unavailable": "blocked",
  "guest-pending": "blocked",
  "guest-label-editing": "blocked",
  "guest-moving": "blocked",
  "guest-no-anchor": "blocked",
  "guest-no-aim-modal": "blocked",
  "guest-no-aim-not-canvas": "blocked",
  "needs-approval": "blocked",
  "no-editor": "blocked",
  stale: "blocked",
  baseline: "blocked",
  changed: "blocked",
  rejected: "blocked",
  // The app tried and could not.
  "guest-paste-unhandled": "failed",
  "build-failed": "failed",
  // No edit to attribute, or the result could not be confirmed.
  clean: "unknown",
  "post-timeout": "unknown",
  unknown: "unknown",
  legacy: "unknown",
};

// Only the server selects the originating user turn and editor.
const editorTurn = {
  appId: TrimmedNonEmptyString,
  projectId: ProjectId,
  runId: RunId,
  messageId: MessageId,
};
export const EditorApplySourceRequest = Schema.Struct({
  operation: Schema.Literal("applySource"),
  ...editorTurn,
});
export type EditorApplySourceRequest = typeof EditorApplySourceRequest.Type;
export const EditorPrepareSourceRequest = Schema.Struct({
  operation: Schema.Literal("prepareSource"),
  ...editorTurn,
});
export type EditorPrepareSourceRequest = typeof EditorPrepareSourceRequest.Type;
const SceneColor = Schema.String.check(Schema.isPattern(/^(#[0-9a-fA-F]{6}|transparent)$/));
const SceneElementId = Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9._:-]{1,100}$/));

/** One existing drawing element to change; omitted fields stay as they are. */
export const EditorSceneUpdate = Schema.Struct({
  id: SceneElementId,
  /** Documents: the exact passage inside the block to replace with text. */
  find: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(1_000))),
  text: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(10_000))),
  /** Excalidraw text only. Font size is in scene pixels. */
  fontSize: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 512 }))),
  textAlign: Schema.optionalKey(Schema.Literals(["left", "center", "right"])),
  verticalAlign: Schema.optionalKey(Schema.Literals(["top", "middle", "bottom"])),
  strokeColor: Schema.optionalKey(SceneColor),
  backgroundColor: Schema.optionalKey(SceneColor),
  /** Merged into the element's customData, e.g. a Code window's snippet. */
  customData: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.Unknown).check(
      Schema.makeFilter((data) =>
        JSON.stringify(data).length <= 20_000 ? undefined : "customData is too large.",
      ),
    ),
  ),
});
export type EditorSceneUpdate = typeof EditorSceneUpdate.Type;

export const EditorSceneUpdateRequest = Schema.Struct({
  operation: Schema.Literal("updateElements"),
  elements: Schema.Array(EditorSceneUpdate).check(Schema.isMinLength(1), Schema.isMaxLength(50)),
  confirm: Schema.Boolean,
});
const CadLength = Schema.Finite.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(100_000));
const CadCoordinate = Schema.Finite.check(
  Schema.isBetween({ minimum: -100_000, maximum: 100_000 }),
);
const CadPoint = Schema.Tuple([CadCoordinate, CadCoordinate, CadCoordinate]);
/** One solid-modeling step in the visible SolidCraft design. Lengths are millimetres. */
export const EditorCadRequest = Schema.Struct({
  operation: Schema.Literal("cadEdit"),
  action: Schema.Literals(["box", "cylinder", "cut", "exportStep"]),
  body: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64))),
  size: Schema.optionalKey(Schema.Tuple([CadLength, CadLength, CadLength])),
  diameter: Schema.optionalKey(CadLength),
  height: Schema.optionalKey(CadLength),
  position: Schema.optionalKey(CadPoint),
  axis: Schema.optionalKey(Schema.Literals(["X", "Y", "Z"])),
  fileName: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64))),
  confirm: Schema.Boolean,
});
export const EditorBackgroundRequest = Schema.Struct({
  operation: Schema.Literal("setBackground"),
  color: SceneColor,
  confirm: Schema.Boolean,
});
/** Gets or opens a catalog app through the launcher's own acquire path. */
export const AppAcquireRequest = Schema.Struct({
  operation: Schema.Literal("acquireApp"),
  /** Supplied by the server from the caller, never a model argument. */
  installRunId: Schema.optionalKey(RunId),
  app: Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9._-]{1,80}$/)),
  action: Schema.Literals(["get", "open", "pin_to_dock"]),
});
/** Imports a GitHub repository through the launcher's own import dialog. */
export const AppImportRequest = Schema.Struct({
  operation: Schema.Literal("importGithubApp"),
  /** Supplied by the server from the caller, never a model argument. */
  installRunId: Schema.optionalKey(RunId),
  repo: Schema.String.check(Schema.isPattern(/^[a-z\d][a-z\d-]{0,38}\/[\w.-]{1,100}$/i)),
});
/** Opens the launcher's own mod import review for a GitHub link. The person confirms there. */
export const AppImportModRequest = Schema.Struct({
  operation: Schema.Literal("importModLink"),
  link: Schema.String.check(
    Schema.isMaxLength(400),
    Schema.isPattern(/^(?:https:\/\/(?:www\.)?github\.com\/|github:)\S+$/i),
  ),
});
/** Longest search the person can approve to send to GitHub. */
export const GITHUB_SEARCH_TERMS_MAX = 120;
/**
 * Asks the person, in the visible chat, whether to search GitHub for open-source apps. `terms` is
 * only the suggestion shown in an editable field; what may be sent is the `terms` in the answer.
 */
export const AppGithubSearchRequest = Schema.Struct({
  operation: Schema.Literal("searchGithubApps"),
  terms: Schema.String.check(Schema.isMaxLength(GITHUB_SEARCH_TERMS_MAX)),
});
export const AppGithubSearchAnswer = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("approved"),
    terms: Schema.String.check(Schema.isMaxLength(GITHUB_SEARCH_TERMS_MAX)),
  }),
  Schema.Struct({ status: Schema.Literals(["declined", "unavailable"]) }),
]);
/** Snapshots and verifies the thread's imported local app workspace in a disposable Electron view. */
export const AppVerifyImportRequest = Schema.Struct({
  operation: Schema.Literal("verifyImport"),
  projectId: ProjectId,
  waitMs: Schema.optionalKey(
    Schema.Number.check(
      Schema.isInt(),
      Schema.isGreaterThanOrEqualTo(500),
      Schema.isLessThanOrEqualTo(15_000),
    ),
  ),
});
export type AppVerifyImportRequest = typeof AppVerifyImportRequest.Type;
export const AppVerifyImportResult = Schema.Struct({
  status: Schema.Literals(["ready", "repairable", "blocked", "unavailable"]),
  message: Schema.String,
  appId: Schema.optionalKey(Schema.String),
  previewUrl: Schema.optionalKey(Schema.String),
  snapshotError: Schema.optionalKey(Schema.String),
  crossOriginIsolated: Schema.optionalKey(Schema.Boolean),
  hasSharedArrayBuffer: Schema.optionalKey(Schema.Boolean),
  blank: Schema.optionalKey(Schema.Boolean),
  consoleErrors: Schema.optionalKey(Schema.Array(Schema.String)),
  pageErrors: Schema.optionalKey(Schema.Array(Schema.String)),
  failedRequests: Schema.optionalKey(Schema.Array(Schema.String)),
  cspViolations: Schema.optionalKey(Schema.Array(Schema.String)),
  screenshotPath: Schema.optionalKey(Schema.String),
});
export type AppVerifyImportResult = typeof AppVerifyImportResult.Type;
export const AppRecentRequest = Schema.Struct({
  operation: Schema.Literal("openRecentApp"),
  query: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(120))),
  id: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(300))),
});
/** Runs the launcher's own Mac app, T3 edition and Desktop update actions. */
export const AppManageRequest = Schema.Struct({
  operation: Schema.Literal("manageApp"),
  target: Schema.Literals([
    "mac_app",
    "t3",
    "t3_build",
    "t3_mods",
    "t3_upstream",
    "desktop",
    "installed",
    "personal",
  ]),
  action: Schema.Literals(["status", "check", "install", "update", "open", "uninstall", "restore"]),
  app: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^[\w.:-]{1,120}$/))),
  modId: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^[\w.:@/-]{1,200}$/))),
});
type ManageInput = Omit<typeof AppManageRequest.Type, "operation">;
export function isPersonalAppRequest(input: ManageInput): input is ManageInput & {
  target: "personal";
  app: string;
  action: "status" | "install" | "restore" | "uninstall";
} {
  return (
    input.target === "personal" &&
    !!input.app &&
    input.modId === undefined &&
    ["status", "install", "restore", "uninstall"].includes(input.action)
  );
}
export const AppManageResult = Schema.Struct({
  status: Schema.Literals(["ok", "declined", "busy", "unavailable", "failed"]),
  message: Schema.String,
  installed: Schema.optionalKey(Schema.Boolean),
  updateAvailable: Schema.optionalKey(Schema.Boolean),
  version: Schema.optionalKey(Schema.String),
  reopenBlocked: Schema.optionalKey(Schema.Boolean),
  updateReady: Schema.optionalKey(Schema.Boolean),
});
/** One in-flight install, update, build, restart, setup or conflict resolution for an app. */
export const LiveAppJob = Schema.Struct({
  kind: Schema.Literals(["install", "update", "remove", "build", "restart", "setup", "conflict"]),
  title: Schema.String,
  stage: Schema.String,
  elapsedSeconds: Schema.Number,
});
export type LiveAppJob = typeof LiveAppJob.Type;
export const LiveAppMod = Schema.Struct({
  updateAvailable: Schema.optionalKey(Schema.Boolean),
  id: Schema.String,
  title: Schema.String,
  description: Schema.optionalKey(Schema.String),
  installed: Schema.Boolean,
  configured: Schema.optionalKey(Schema.Boolean),
  enabled: Schema.NullOr(Schema.Boolean),
});
export type LiveAppMod = typeof LiveAppMod.Type;
/** The desktop's live view of one Store or launcher app, read fresh for each turn and tool call. */
export const LiveAppState = Schema.Struct({
  appId: Schema.String,
  displayName: Schema.String,
  kind: Schema.Literals(["stock-prebuilt", "local-source-dev", "native-external"]),
  /** Catalog support only. A turn still needs the attached editor and permission to use it. */
  supportsSourceEditing: Schema.optionalKey(Schema.Boolean),
  running: Schema.NullOr(Schema.Boolean),
  native: Schema.optionalKey(
    Schema.Struct({
      changesPending: Schema.NullOr(Schema.Boolean),
      applyMode: Schema.NullOr(Schema.Literals(["restart", "in-place", "manual"])),
      autoReload: Schema.NullOr(Schema.Boolean),
      canRollbackEdit: Schema.NullOr(Schema.Boolean),
      nextStep: Schema.String,
    }),
  ),
  mode: Schema.Literals(["stock", "dev"]),
  devServer: Schema.NullOr(
    Schema.Struct({
      url: Schema.String,
      port: Schema.NullOr(Schema.Number),
      healthy: Schema.NullOr(Schema.Boolean),
      lastBuild: Schema.optionalKey(Schema.Literals(["succeeded", "failed", "cancelled"])),
    }),
  ),
  /** The desktop's answer from the server it launched for this app, when it could be asked. No address. */
  health: Schema.optionalKey(Schema.Literals(["up", "down"])),
  workspace: Schema.NullOr(Schema.String),
  activeJobs: Schema.Array(LiveAppJob),
  installedMods: Schema.Array(LiveAppMod),
  availableModsCount: Schema.Number,
  lastError: Schema.NullOr(Schema.String),
});
export type LiveAppState = typeof LiveAppState.Type;
export const LiveAppModIds = Schema.Array(
  Schema.String.check(Schema.isPattern(/^[\w.:@/-]{1,200}$/)),
).check(Schema.isMinLength(1), Schema.isMaxLength(10));
/** Reads or changes one app through the launcher's own mod, build, edition and listing actions. */
export const AppControlRequest = Schema.Struct({
  operation: Schema.Literal("appControl"),
  /** Supplied by the server from the caller, never a model argument. */
  installRunId: Schema.optionalKey(RunId),
  /** Removal and reload require a resolved app and the server's current user turn. */
  runId: Schema.optionalKey(RunId),
  messageId: Schema.optionalKey(MessageId),
  app: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9._-]{1,80}$/))),
  action: Schema.Literals([
    "state",
    "listMods",
    "installMod",
    "removeMod",
    "rebuild",
    "dev",
    "publish",
    "publishApp",
  ]),
  mods: Schema.optionalKey(LiveAppModIds),
  confirmation: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(128))),
});
export type AppControlRequest = typeof AppControlRequest.Type;
export const ModPublishBlockReason = Schema.Literals([
  "desktop_required",
  "desktop_update",
  "restricted_chat",
  "find_mods",
  "cli_missing",
  "cli_only",
  "app_missing",
  "profile_only",
  "unsupported_app",
  "workspace_cancelled",
  "workspace_unavailable",
  "no_change",
  "unsaved_edits",
  "listing_missing",
  "listing_invalid",
  "screenshots_missing",
  "app_update",
  "preview_missing",
  "confirmation_inactive",
]);
export type ModPublishBlockReason = typeof ModPublishBlockReason.Type;

export const AppControlResult = Schema.Struct({
  publishBlockReason: Schema.optionalKey(ModPublishBlockReason),
  status: Schema.Literals(["ok", "busy", "unavailable", "failed", "needs_listing"]),
  message: Schema.String,
  state: Schema.optionalKey(LiveAppState),
  mods: Schema.optionalKey(Schema.Array(LiveAppMod)),
  workspace: Schema.optionalKey(Schema.String),
});
export type AppControlResult = typeof AppControlResult.Type;

/** Only app-owned controls with a readback. No arbitrary preference paths or values. */
export const AppSetting = Schema.Struct({
  app: Schema.Literals(["plannotator", "hex"]),
  setting: Schema.Literals(["textSize", "soundEffects"]),
  value: Schema.Union([Schema.Literals([13, 15, 17, 19, 21]), Schema.Boolean]),
}).check(
  Schema.makeFilter(({ app, setting, value }) =>
    app === "hex"
      ? setting === "soundEffects" && typeof value === "boolean"
      : setting === "textSize" && typeof value === "number",
  ),
);
export type AppSetting = typeof AppSetting.Type;
export const AppSettingRequest = Schema.Struct({
  operation: Schema.Literal("setAppSetting"),
  runId: RunId,
  change: AppSetting,
});
export type AppSettingRequest = typeof AppSettingRequest.Type;
/** Writes a SQL script into the managed DBeaver workspace and opens it there. Never runs SQL. */
export const DBeaverScriptRequest = Schema.Struct({
  operation: Schema.Literal("dbeaverScript"),
  name: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(80))),
  sql: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200_000)),
});
export const AppAcquireResult = Schema.Struct({
  status: Schema.Literals([
    "pinned",
    "installed",
    "opened",
    "busy",
    "unavailable",
    "declined",
    "superseded",
    "failed",
    "choose",
    "none",
  ]),
  message: Schema.String,
  choices: Schema.optionalKey(
    Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
  ),
});

/** Lists or changes this chat's own tabs (apps, browsers, side chats) through the tab strip's own actions. */
export const ChatTabsRequest = Schema.Struct({
  operation: Schema.Literal("tabs"),
  action: Schema.Literals(["list", "activate", "close", "openBrowser", "openSideChat"]),
  surfaceId: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(300))),
});
export const ChatTabsResult = Schema.Struct({
  status: Schema.Literals(["ok", "not_found", "unavailable"]),
  message: Schema.optionalKey(Schema.String),
  activeId: Schema.NullOr(Schema.String),
  tabs: Schema.Array(Schema.Struct({ id: Schema.String, kind: Schema.String })),
});

export const EditorSceneReadRequest = Schema.Struct({
  operation: Schema.Literal("readElements"),
});
