import { describe, expect, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  EnvironmentId,
  PreviewTabId,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  ProviderInstanceId,
  ThreadId,
  type BrowserApprovalDecision,
  type BrowserPendingApproval,
  type PreviewAutomationRequest,
} from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { flow } from "effect/Function";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import {
  createPendingAttachmentId,
  parseThreadSegmentFromAttachmentId,
} from "../../../attachmentStore.ts";
import * as ServerConfig from "../../../config.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { liveThreadsLayer } from "../../McpToolAccess.testkit.ts";
import * as PreviewAutomationBroker from "../../PreviewAutomationBroker.ts";
import * as BrowserApprovals from "../../../preview/BrowserApprovals.ts";
import * as BrowserCredentials from "../../../preview/BrowserCredentials.ts";
import * as BrowserMemory from "../../../preview/BrowserMemory.ts";
import { claimPreviewRecording, layerStandard } from "./handlers.ts";
import { PreviewStandardToolkit } from "./tools.ts";

const withPreviewScope = flow(
  Effect.provideService(McpInvocationContext.McpInvocationContext, {
    environmentId: EnvironmentId.make("environment-1"),
    requestNamespace: "provider-session-1",
    thread: {
      threadId: ThreadId.make("thread-1"),
      providerSessionId: "provider-session-1",
      providerInstanceId: ProviderInstanceId.make("codex"),
    },
    client: undefined,
    capabilities: new Set(["preview"] as const),
    issuedAt: 1,
  }),
  Effect.provide(
    BrowserApprovals.layer.pipe(
      Layer.provideMerge(
        Layer.mergeAll(PreviewAutomationBroker.layer, liveThreadsLayer, ServerSettings.layerTest()),
      ),
      Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    ),
  ),
);

it.effect("preview_open navigates the opened tab to a dev server in one tool call", () =>
  Effect.gen(function* () {
    const scope = yield* McpInvocationContext.McpInvocationContext;
    const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
    const connected = yield* Deferred.make<void>();
    const tabId = PreviewTabId.make("opened-tab");
    const target = {
      kind: "environment-port" as const,
      port: 3000,
      path: "/settings?tab=account",
    };
    const requests: PreviewAutomationRequest[] = [];
    const status = {
      available: true,
      visible: false,
      tabId,
      url: "http://localhost:3000/settings?tab=account",
      title: "Settings",
      loading: false,
    };
    const events = yield* broker.connect({
      clientId: "client-1",
      environmentId: scope.environmentId,
    });
    yield* Stream.runForEach(events, (event) => {
      if (event.type === "connected") return Deferred.succeed(connected, undefined);
      requests.push(event.request);
      return broker.respond({
        clientId: "client-1",
        connectionId: event.connectionId,
        requestId: event.request.requestId,
        ok: true,
        result: event.request.operation === "open" ? { ...status, url: "about:blank" } : status,
      });
    }).pipe(Effect.forkScoped);
    yield* Deferred.await(connected);
    const toolkit = yield* PreviewStandardToolkit.pipe(
      Effect.provide(McpToolAccess.HandlersLayer.layer(layerStandard)),
    );
    const results = yield* toolkit
      .handle("preview_open", {
        url: "http://localhost:3000",
        target,
        open: false,
        reuseExistingTab: false,
      })
      .pipe(Stream.unwrap, Stream.runCollect);
    expect(results.at(-1)?.result).toEqual(status);
    expect(requests.map(({ operation, input }) => ({ operation, input }))).toEqual([
      { operation: "open", input: { open: false, show: false, reuseExistingTab: false } },
      { operation: "navigate", input: { target } },
    ]);
    expect(requests[1]?.tabId).toBe(tabId);
    expect(requests[1]?.tabIdExplicit).toBe(true);
  }).pipe(withPreviewScope),
);

it.effect("preview_recording_start reports the recording size limit", () =>
  Effect.gen(function* () {
    const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
    const scope = yield* McpInvocationContext.McpInvocationContext;
    const connected = yield* Deferred.make<void>();
    const status = {
      tabId: PreviewTabId.make("recorded-tab"),
      recording: true,
      startedAt: "2026-11-30T08:17:34.422Z",
    };
    const events = yield* broker.connect({
      clientId: "client-1",
      environmentId: scope.environmentId,
    });
    yield* Stream.runForEach(events, (event) =>
      event.type === "connected"
        ? Deferred.succeed(connected, undefined)
        : broker.respond({
            clientId: "client-1",
            connectionId: event.connectionId,
            requestId: event.request.requestId,
            ok: true,
            result: status,
          }),
    ).pipe(Effect.forkScoped);
    yield* Deferred.await(connected);
    const toolkit = yield* PreviewStandardToolkit.pipe(
      Effect.provide(McpToolAccess.HandlersLayer.layer(layerStandard)),
    );
    const results = yield* toolkit
      .handle("preview_recording_start", {})
      .pipe(Stream.unwrap, Stream.runCollect);
    expect(results.at(-1)?.result).toEqual({
      ...status,
      maxSizeBytes: PROVIDER_SEND_TURN_MAX_FILE_BYTES,
    });
  }).pipe(withPreviewScope),
);

const stashed: string[] = [];
const credentialsLayer = Layer.succeed(BrowserCredentials.BrowserCredentials, {
  find: () =>
    Effect.succeed({
      candidates: [{ provider: "1password", ref: "item-1", label: "Work account" }],
      problems: [],
    }),
  stash: (site) => Effect.sync(() => (stashed.push(site), "handle-1")),
  take: () => Effect.die("a login is only taken by the browser after a stash"),
} as const);

const browserScope = (originApp: string | undefined): McpInvocationContext.McpInvocationScope => ({
  environmentId: EnvironmentId.make("environment-1"),
  requestNamespace: "provider-session-1",
  thread: {
    threadId: ThreadId.make("thread-1"),
    providerSessionId: "provider-session-1",
    providerInstanceId: ProviderInstanceId.make("codex"),
    ...(originApp === undefined ? {} : { originApp }),
  },
  client: undefined,
  capabilities: new Set(["preview"] as const),
  issuedAt: 1,
});

/** Calls one preview tool as a thread, answering every request the host receives. */
const callAs = (
  originApp: string | undefined,
  agentControl: boolean,
  tool: "preview_status" | "preview_navigate",
  browserSitePolicies: Readonly<Record<string, "allow" | "ask" | "block">> = {
    "example.com": "allow",
  },
) =>
  Effect.gen(function* () {
    const scope = yield* McpInvocationContext.McpInvocationContext;
    const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
    const connected = yield* Deferred.make<void>();
    const requests: PreviewAutomationRequest[] = [];
    const status = {
      available: true,
      visible: false,
      tabId: PreviewTabId.make("tab-1"),
      url: "https://example.com/",
      title: "Example",
      loading: false,
    };
    const events = yield* broker.connect({
      clientId: "client-1",
      environmentId: scope.environmentId,
    });
    yield* Stream.runForEach(events, (event) => {
      if (event.type === "connected") return Deferred.succeed(connected, undefined);
      requests.push(event.request);
      return broker.respond({
        clientId: "client-1",
        connectionId: event.connectionId,
        requestId: event.request.requestId,
        ok: true,
        result: status,
      });
    }).pipe(Effect.forkScoped);
    yield* Deferred.await(connected);
    const toolkit = yield* PreviewStandardToolkit.pipe(
      Effect.provide(McpToolAccess.HandlersLayer.layer(layerStandard)),
    );
    const outcome =
      tool === "preview_status"
        ? yield* toolkit
            .handle("preview_status", {})
            .pipe(Stream.unwrap, Stream.runCollect, Effect.result)
        : yield* toolkit
            .handle("preview_navigate", { url: "https://example.com" })
            .pipe(Stream.unwrap, Stream.runCollect, Effect.result);
    return { outcome, requests };
  }).pipe(
    Effect.provideService(McpInvocationContext.McpInvocationContext, browserScope(originApp)),
    Effect.provide(
      BrowserApprovals.layer.pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            PreviewAutomationBroker.layer,
            liveThreadsLayer,
            ServerSettings.layerTest({ aiBrowserAgentControl: agentControl, browserSitePolicies }),
          ),
        ),
        Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
  );

describe("browser chat agent control", () => {
  it.effect("refuses to drive the browser when agent control is off, before any host sees it", () =>
    Effect.gen(function* () {
      const { outcome, requests } = yield* callAs("browser", false, "preview_navigate");
      expect(outcome._tag).toBe("Failure");
      if (outcome._tag !== "Failure") return;
      expect(outcome.failure).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "capability_denied",
      });
      expect(requests).toEqual([]);
    }),
  );

  it.effect("still lets the agent look when agent control is off", () =>
    Effect.gen(function* () {
      const { outcome, requests } = yield* callAs("browser", false, "preview_status");
      expect(outcome._tag).toBe("Success");
      expect(requests.map(({ operation }) => operation)).toEqual(["status"]);
    }),
  );

  it.effect("marks the browser chat's requests restricted when agent control is on", () =>
    Effect.gen(function* () {
      const { outcome, requests } = yield* callAs("browser", true, "preview_navigate");
      expect(outcome._tag).toBe("Success");
      expect(requests.map(({ operation, restricted }) => ({ operation, restricted }))).toEqual([
        { operation: "navigate", restricted: true },
      ]);
    }),
  );

  it.effect("leaves every other chat's previews alone, whatever the setting says", () =>
    Effect.gen(function* () {
      for (const originApp of [undefined, "mail"]) {
        const { outcome, requests } = yield* callAs(originApp, false, "preview_navigate");
        expect(outcome._tag).toBe("Success");
        expect(requests.map((request) => request.restricted)).toEqual([undefined]);
      }
    }),
  );
});

/**
 * Drives one browser-chat tool call against a host that answers every request, while `answer` plays
 * the user at the approval card. `host` may turn a request into a remote error.
 */
const callWithCard = (input: {
  readonly tool: "preview_navigate" | "preview_click";
  readonly policies: Readonly<Record<string, "allow" | "ask" | "block">>;
  readonly host?: (
    request: PreviewAutomationRequest,
  ) => { readonly error: PreviewHostError } | null;
  readonly answer: (card: BrowserPendingApproval) => BrowserApprovalDecision;
}) =>
  Effect.gen(function* () {
    const scope = yield* McpInvocationContext.McpInvocationContext;
    const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
    const approvals = yield* BrowserApprovals.BrowserApprovals;
    const connected = yield* Deferred.make<void>();
    const requests: PreviewAutomationRequest[] = [];
    const status = {
      available: true,
      visible: false,
      tabId: PreviewTabId.make("tab-1"),
      url: "https://example.com/checkout",
      title: "Checkout",
      loading: false,
    };
    const events = yield* broker.connect({
      clientId: "client-1",
      environmentId: scope.environmentId,
    });
    yield* Stream.runForEach(events, (event) => {
      if (event.type === "connected") return Deferred.succeed(connected, undefined);
      requests.push(event.request);
      const refused = input.host?.(event.request) ?? null;
      return broker.respond({
        clientId: "client-1",
        connectionId: event.connectionId,
        requestId: event.request.requestId,
        ...(refused === null ? { ok: true, result: status } : { ok: false, error: refused.error }),
      });
    }).pipe(Effect.forkScoped);
    yield* Deferred.await(connected);
    const cards: BrowserPendingApproval[] = [];
    // The user: answers every card as it appears.
    yield* Effect.gen(function* () {
      const seen = new Set<string>();
      for (;;) {
        yield* Effect.yieldNow;
        const { pending } = yield* approvals.state;
        for (const card of pending) {
          if (seen.has(card.approvalId)) continue;
          seen.add(card.approvalId);
          cards.push(card);
          yield* approvals.respond({
            threadId: card.threadId,
            approvalId: card.approvalId,
            decision: input.answer(card),
          });
        }
      }
    }).pipe(Effect.forkScoped);
    const toolkit = yield* PreviewStandardToolkit.pipe(
      Effect.provide(McpToolAccess.HandlersLayer.layer(layerStandard)),
    );
    const outcome =
      input.tool === "preview_navigate"
        ? yield* toolkit
            .handle("preview_navigate", { url: "https://example.com/checkout" })
            .pipe(Stream.unwrap, Stream.runCollect, Effect.result)
        : yield* toolkit
            .handle("preview_act", { action: "click", locator: "aria-ref=e7" })
            .pipe(Stream.unwrap, Stream.runCollect, Effect.result);
    return { outcome, requests, cards };
  }).pipe(
    Effect.provideService(McpInvocationContext.McpInvocationContext, browserScope("browser")),
    Effect.provide(
      BrowserApprovals.layer.pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            PreviewAutomationBroker.layer,
            liveThreadsLayer,
            ServerSettings.layerTest({
              aiBrowserAgentControl: true,
              browserSitePolicies: input.policies,
            }),
          ),
        ),
        Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
  );

interface PreviewHostError {
  readonly _tag: string;
  readonly message: string;
  readonly detail?: unknown;
}

const placeOrderRefusal = (request: PreviewAutomationRequest) =>
  request.operation === "click" && request.approvedStep === undefined
    ? {
        error: {
          _tag: "PreviewAutomationApprovalRequiredError",
          message: 'Click "Place order"',
          detail: { summary: 'Click "Place order"' },
        },
      }
    : null;

describe("browser chat site access and approvals", () => {
  it.effect("asks before using a site with no rule, and goes on once the user allows it", () =>
    Effect.gen(function* () {
      const { outcome, requests, cards } = yield* callWithCard({
        tool: "preview_navigate",
        policies: {},
        answer: () => "allow",
      });
      expect(outcome._tag).toBe("Success");
      expect(cards.map(({ kind, site }) => ({ kind, site }))).toEqual([
        { kind: "site", site: "example.com" },
      ]);
      expect(requests.map(({ operation }) => operation)).toContain("navigate");
    }),
  );

  it.effect("tells the agent to stop when the user denies a site, and never reaches the host", () =>
    Effect.gen(function* () {
      const { outcome, requests } = yield* callWithCard({
        tool: "preview_navigate",
        policies: {},
        answer: () => "deny",
      });
      expect(outcome._tag).toBe("Failure");
      if (outcome._tag !== "Failure") return;
      expect(outcome.failure).toMatchObject({
        _tag: "OrchestratorMcpFailure",
        code: "capability_denied",
      });
      expect(requests).toEqual([]);
    }),
  );

  it.effect("refuses a blocked site without putting a card in front of the user", () =>
    Effect.gen(function* () {
      const { outcome, requests, cards } = yield* callWithCard({
        tool: "preview_navigate",
        policies: { "example.com": "block" },
        answer: () => "allow",
      });
      expect(outcome._tag).toBe("Failure");
      expect(cards).toEqual([]);
      expect(requests).toEqual([]);
    }),
  );

  it.effect(
    "puts a step that submits to the user and runs it, as approved, once they allow it",
    () =>
      Effect.gen(function* () {
        const { outcome, requests, cards } = yield* callWithCard({
          tool: "preview_click",
          policies: { "example.com": "allow" },
          host: placeOrderRefusal,
          answer: () => "allow",
        });
        expect(outcome._tag).toBe("Success");
        expect(cards.map(({ kind, site, summary }) => ({ kind, site, summary }))).toEqual([
          { kind: "action", site: "example.com", summary: 'Click "Place order"' },
        ]);
        expect(
          requests
            .filter(({ operation }) => operation === "click")
            .map(({ approvedStep }) => approvedStep),
        ).toEqual([undefined, 'Click "Place order"']);
      }),
  );

  it.effect("does not run a step that submits when the user denies it", () =>
    Effect.gen(function* () {
      const { outcome, requests } = yield* callWithCard({
        tool: "preview_click",
        policies: { "example.com": "allow" },
        host: placeOrderRefusal,
        answer: () => "deny",
      });
      expect(outcome._tag).toBe("Failure");
      expect(requests.filter(({ operation }) => operation === "click")).toHaveLength(1);
    }),
  );
});

describe("browser chat saved logins", () => {
  // A routine has nobody at the card, so this is the case that must stay closed.
  it.effect("fills no saved login while nobody has answered the card", () =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
      const approvals = yield* BrowserApprovals.BrowserApprovals;
      const connected = yield* Deferred.make<void>();
      const operations: string[] = [];
      const events = yield* broker.connect({
        clientId: "client-1",
        environmentId: scope.environmentId,
      });
      yield* Stream.runForEach(events, (event) => {
        if (event.type === "connected") return Deferred.succeed(connected, undefined);
        operations.push(event.request.operation);
        return broker.respond({
          clientId: "client-1",
          connectionId: event.connectionId,
          requestId: event.request.requestId,
          ok: true,
          result: {
            available: true,
            visible: false,
            tabId: PreviewTabId.make("tab-1"),
            url: "https://example.com/login",
            title: "Sign in",
            loading: false,
          },
        });
      }).pipe(Effect.forkScoped);
      yield* Deferred.await(connected);
      const toolkit = yield* PreviewStandardToolkit.pipe(
        Effect.provide(McpToolAccess.HandlersLayer.layer(layerStandard)),
      );
      const call = yield* toolkit
        .handle("preview_sign_in", {})
        .pipe(Stream.unwrap, Stream.runCollect, Effect.result, Effect.forkScoped);
      const asked = yield* BrowserApprovals.stateStream(approvals).pipe(
        Stream.filter((state) => state.pending.length > 0),
        Stream.runHead,
      );
      const [card] = Option.isSome(asked) ? asked.value.pending : [];
      expect(card).toMatchObject({ kind: "credential", site: "example.com" });
      yield* TestClock.adjust("41 seconds");
      const outcome = yield* Fiber.join(call);
      expect(outcome._tag).toBe("Failure");
      expect(operations).not.toContain("signIn");
      expect(stashed).toEqual([]);
    }).pipe(
      Effect.provideService(McpInvocationContext.McpInvocationContext, browserScope("browser")),
      Effect.provide(
        BrowserApprovals.layer.pipe(
          Layer.provideMerge(
            Layer.mergeAll(
              PreviewAutomationBroker.layer,
              liveThreadsLayer,
              credentialsLayer,
              ServerSettings.layerTest({
                aiBrowserAgentControl: true,
                browserSitePolicies: { "example.com": "allow" },
              }),
            ),
          ),
          Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
  );
});

describe("browser chat recall", () => {
  const recall = (originApp: string | undefined, enabled: boolean) =>
    Effect.gen(function* () {
      const toolkit = yield* PreviewStandardToolkit.pipe(
        Effect.provide(McpToolAccess.HandlersLayer.layer(layerStandard)),
      );
      return yield* toolkit
        .handle("browser_recall", { query: "pasta" })
        .pipe(Stream.unwrap, Stream.runCollect, Effect.result);
    }).pipe(
      Effect.provideService(McpInvocationContext.McpInvocationContext, browserScope(originApp)),
      Effect.provide(
        BrowserApprovals.layer.pipe(
          Layer.provideMerge(
            Layer.mergeAll(
              PreviewAutomationBroker.layer,
              liveThreadsLayer,
              ServerSettings.layerTest(),
              Layer.succeed(BrowserMemory.BrowserMemory, {
                record: () => Effect.die("the agent never records a visit"),
                remove: () => Effect.die("the agent never forgets a visit"),
                clear: Effect.die("the agent never clears memory"),
                list: () =>
                  Effect.succeed({
                    enabled,
                    total: 1,
                    entries: [
                      {
                        id: "bm_1",
                        url: "https://example.com/pasta",
                        site: "example.com",
                        title: "Best pasta",
                        firstVisitedAt: "2026-11-01T00:00:00.000Z",
                        lastVisitedAt: "2026-11-02T00:00:00.000Z",
                        visitCount: 3,
                      },
                    ] as never,
                  }),
              }),
            ),
          ),
          Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    );

  it.effect("tells the agent what the user kept when memory is on", () =>
    Effect.gen(function* () {
      const outcome = yield* recall("browser", true);
      expect(outcome._tag).toBe("Success");
      if (outcome._tag !== "Success") return;
      expect(JSON.stringify(outcome.success)).toContain("https://example.com/pasta");
    }),
  );

  it.effect("says memory is off rather than that nothing was found", () =>
    Effect.gen(function* () {
      const outcome = yield* recall("browser", false);
      expect(outcome._tag).toBe("Failure");
      if (outcome._tag !== "Failure") return;
      expect(outcome.failure).toMatchObject({ code: "capability_denied" });
    }),
  );

  it.effect("is the browser chat's alone", () =>
    Effect.gen(function* () {
      for (const originApp of [undefined, "mail"]) {
        const outcome = yield* recall(originApp, true);
        expect(outcome._tag).toBe("Failure");
      }
    }),
  );
});

describe("claimPreviewRecording", () => {
  it.effect("overlapping and repeated claims return the same retained recording", () =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const uploadedAttachmentId = createPendingAttachmentId(".webm");
      const pendingPath = path.join(config.attachmentsDir, `${uploadedAttachmentId}.webm`);
      yield* fileSystem.makeDirectory(config.attachmentsDir, { recursive: true });
      yield* fileSystem.writeFileString(pendingPath, "video!");
      const response = {
        id: "desktop-recording",
        tabId: "tab-1",
        path: "/desktop/recording.webm",
        mimeType: "video/webm",
        sizeBytes: 6,
        createdAt: "2026-09-07T00:00:00.000Z",
        uploadedAttachmentId,
      };
      const claim = claimPreviewRecording(ThreadId.make("thread-1"), response);
      const [first, second] = yield* Effect.all([claim, claim], { concurrency: "unbounded" });
      expect(first).toEqual(second);
      expect(yield* claim).toEqual(first);
      expect(yield* fileSystem.readFileString(first.path)).toBe("video!");
      expect(yield* fileSystem.exists(pendingPath)).toBe(false);
      const wrongThread = yield* claimPreviewRecording(ThreadId.make("thread-2"), response).pipe(
        Effect.result,
      );
      expect(wrongThread._tag).toBe("Failure");
      const wrongPath = yield* claimPreviewRecording(ThreadId.make("thread-1"), {
        ...response,
        uploadedAttachmentId: `../${uploadedAttachmentId}`,
      }).pipe(Effect.result);
      expect(wrongPath._tag).toBe("Failure");
    }).pipe(
      Effect.provide(
        ServerConfig.layerTest(process.cwd(), { prefix: "t3-preview-recording-" }).pipe(
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
  );

  it.effect.each([6, 5])(
    "claims only a complete uploaded recording (reported bytes: %s)",
    (sizeBytes) =>
      Effect.gen(function* () {
        const config = yield* ServerConfig.ServerConfig;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const uploadedAttachmentId = createPendingAttachmentId(".webm");
        const pendingPath = path.join(config.attachmentsDir, `${uploadedAttachmentId}.webm`);
        yield* fileSystem.makeDirectory(config.attachmentsDir, { recursive: true });
        yield* fileSystem.writeFileString(pendingPath, "video!");
        const response = {
          id: "desktop-recording",
          tabId: "tab-1",
          path: "/desktop/recording.webm",
          mimeType: "video/webm",
          sizeBytes,
          createdAt: "2026-09-07T00:00:00.000Z",
          uploadedAttachmentId,
        };
        const result = yield* claimPreviewRecording(ThreadId.make("thread-1"), response).pipe(
          Effect.result,
        );
        if (sizeBytes === 6) {
          expect(result._tag).toBe("Success");
          if (result._tag !== "Success") return;
          expect(result.success.path).not.toBe(response.path);
          expect(parseThreadSegmentFromAttachmentId(result.success.id)).toBe("thread-1");
          expect(yield* fileSystem.readFileString(result.success.path)).toBe("video!");
          expect(yield* fileSystem.exists(pendingPath)).toBe(false);
        } else {
          expect(result._tag).toBe("Failure");
          if (result._tag !== "Failure") return;
          expect(result.failure._tag).toBe("PreviewAutomationRecordingTransferError");
          expect(yield* fileSystem.exists(pendingPath)).toBe(true);
        }
      }).pipe(
        Effect.provide(
          ServerConfig.layerTest(process.cwd(), { prefix: "t3-preview-recording-" }).pipe(
            Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
          ),
        ),
      ),
  );
});

it.effect("preview_act click does not succeed after dropping its modifiers", () =>
  Effect.gen(function* () {
    const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
    const scope = yield* McpInvocationContext.McpInvocationContext;
    const connected = yield* Deferred.make<void>();
    const requests: PreviewAutomationRequest[] = [];
    const events = yield* broker.connect({
      clientId: "client-1",
      environmentId: scope.environmentId,
    });
    yield* Stream.runForEach(events, (event) => {
      if (event.type === "connected") return Deferred.succeed(connected, undefined);
      requests.push(event.request);
      return broker.respond({
        clientId: "client-1",
        connectionId: event.connectionId,
        requestId: event.request.requestId,
        ok: true,
        result: {},
      });
    }).pipe(Effect.forkScoped);
    yield* Deferred.await(connected);
    const toolkit = yield* PreviewStandardToolkit.pipe(
      Effect.provide(McpToolAccess.HandlersLayer.layer(layerStandard)),
    );
    const outcome = yield* toolkit
      .handle("preview_act", { action: "click", selector: "#b", modifiers: ["Meta"] })
      .pipe(Stream.unwrap, Stream.runCollect, Effect.exit);
    const clicks = requests.filter(({ operation }) => operation === "click");
    // Either the click carries Meta to the page, or the call is refused; never a silent plain click.
    if (outcome._tag === "Success" && !outcome.value.at(-1)?.isFailure) {
      expect(clicks.map(({ input }) => input)).toEqual([
        expect.objectContaining({ modifiers: ["Meta"] }),
      ]);
    } else {
      expect(clicks).toEqual([]);
    }
  }).pipe(withPreviewScope),
);
