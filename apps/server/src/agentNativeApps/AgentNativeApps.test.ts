import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import { vi } from "vite-plus/test";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as AgentNativeApps from "./AgentNativeApps.ts";

const entry = {
  app: "calendar",
  name: "Calendar",
  url: "https://calendar.example.invalid",
  mcpUrl: "https://calendar.example.invalid/mcp",
  profileId: "calendar",
};
const connection = { mcpUrl: entry.mcpUrl, headers: {} };
const caller = {
  environmentId: "environment",
  threadId: ThreadId.make("thread"),
  requestNamespace: "credential",
  providerInstanceId: "provider",
};
const args = { operation: { type: "invite", attendees: ["a@example.com"], eventId: "event" } };
const testLayer = AgentNativeApps.layer.pipe(
  Layer.provide(Layer.mock(ServerSecretStore.ServerSecretStore)({ get: () => Effect.succeedNone })),
  Layer.provide(NodeServices.layer),
);
const response = (result: unknown) =>
  new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }), {
    headers: { "content-type": "application/json" },
  });
const success = { content: [{ type: "text", text: "done" }] };

describe("exact app action approvals", () => {
  it.effect("rejects misleading displayed calls without approving or dispatching", () =>
    Effect.gen(function* () {
      using outbound = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(async () => response(success));
      const apps = yield* AgentNativeApps.AgentNativeApps;
      const approval = (yield* apps.call(entry, connection, "manage-event", args, caller))
        .actionApproval!;
      for (const displayed of [
        { app: "mail", tool: "manage-event", arguments: args },
        { app: entry.app, tool: "create-draft", arguments: args },
        { app: entry.app, tool: "manage-event", arguments: { operation: { type: "create" } } },
      ]) {
        expect(
          (yield* apps
            .decideActionApproval({
              threadId: caller.threadId,
              id: approval.id,
              decision: "approve",
              ...displayed,
            })
            .pipe(Effect.flip)).reason,
        ).toBe("call_mismatch");
        expect(
          (yield* apps.call(entry, connection, "manage-event", args, caller)).actionApproval,
        ).toEqual(approval);
      }
      yield* apps.decideActionApproval({
        threadId: caller.threadId,
        id: approval.id,
        decision: "approve",
        app: entry.app,
        tool: "manage-event",
        arguments: {
          operation: { eventId: "event", attendees: ["a@example.com"], type: "invite" },
        },
      });
      yield* apps.call(entry, connection, "manage-event", args, caller);
      expect(outbound).toHaveBeenCalledTimes(1);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect(
    "rejects gated arguments over 64 KiB before dispatch and retains the approval cap",
    () =>
      Effect.gen(function* () {
        using outbound = vi
          .spyOn(globalThis, "fetch")
          .mockImplementation(async () => response(success));
        const apps = yield* AgentNativeApps.AgentNativeApps;
        const boundary = { text: "x".repeat(65536 - 11) };
        expect(
          (yield* apps.call(entry, connection, "send-email", boundary, caller)).actionApproval,
        ).toBeDefined();
        for (const text of [boundary.text + "x", "é".repeat(32763)]) {
          expect(
            (yield* apps.call(entry, connection, "send-email", { text }, caller).pipe(Effect.flip))
              .kind,
          ).toBe("arguments_too_large");
        }
        for (let index = 1; index < 1000; index++)
          yield* apps.call(entry, connection, "send-email", { index }, caller);
        expect(
          (yield* apps
            .call(entry, connection, "send-email", { index: 1000 }, caller)
            .pipe(Effect.flip)).message,
        ).toContain("Too many app approvals");
        expect(outbound).not.toHaveBeenCalled();
        yield* TestClock.adjust("5 minutes");
        expect(
          (yield* apps.call(entry, connection, "send-email", boundary, caller)).actionApproval,
        ).toBeDefined();
      }).pipe(Effect.provide(testLayer)),
  );

  it.effect("caps held calls and expires them on access with the approval lifetime", () =>
    Effect.gen(function* () {
      const apps = yield* AgentNativeApps.AgentNativeApps;
      const oversized = { text: "x".repeat(65536) };
      expect(apps.trackHeld("scope", entry, "create-draft", oversized, true)).toBe(false);
      expect(apps.trackHeld("scope", entry, "create-draft", oversized, true)).toBe(false);
      expect(apps.trackHeld("scope", entry, "create-draft", { b: 2, a: 1 }, true)).toBe(false);
      expect(apps.trackHeld("scope", entry, "create-draft", { a: 1, b: 2 }, true)).toBe(true);
      yield* TestClock.adjust("5 minutes");
      expect(apps.trackHeld("scope", entry, "create-draft", { a: 1, b: 2 }, false)).toBe(false);
      for (let index = 0; index < 1001; index++)
        expect(apps.trackHeld("scope", entry, "create-draft", { index }, true)).toBe(false);
      expect(apps.trackHeld("scope", entry, "create-draft", { index: 0 }, false)).toBe(false);
      expect(apps.trackHeld("scope", entry, "create-draft", { index: 1 }, false)).toBe(true);
      yield* TestClock.adjust("5 minutes");
      expect(apps.trackHeld("scope", entry, "create-draft", { index: 1000 }, false)).toBe(false);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect(
    "blocks before dispatch, deduplicates, snapshots and canonicalizes arguments, and consumes once",
    () =>
      Effect.gen(function* () {
        using outbound = vi
          .spyOn(globalThis, "fetch")
          .mockImplementation(async () => response(success));
        const apps = yield* AgentNativeApps.AgentNativeApps;
        const mutable = structuredClone(args);
        const first = yield* apps.call(entry, connection, "manage-event", mutable, caller);
        const approval = first.actionApproval!;
        mutable.operation.eventId = "changed";
        const second = yield* apps.call(entry, connection, "manage-event", args, caller);
        expect(second.actionApproval).toEqual(approval);
        expect(approval.arguments).toEqual(args);
        expect(outbound).not.toHaveBeenCalled();
        yield* apps.decideActionApproval({
          threadId: caller.threadId,
          id: approval.id,
          app: entry.app,
          tool: "manage-event",
          arguments: args,
          decision: "approve",
        });
        expect(
          (yield* apps
            .decideActionApproval({
              threadId: caller.threadId,
              id: approval.id,
              app: entry.app,
              tool: "manage-event",
              arguments: args,
              decision: "approve",
            })
            .pipe(Effect.flip)).reason,
        ).toBe("already_decided");
        const reordered = {
          operation: { eventId: "event", attendees: ["a@example.com"], type: "invite" },
        };
        const started = Promise.withResolvers<void>();
        const answer = Promise.withResolvers<Response>();
        outbound.mockImplementationOnce(() => {
          started.resolve();
          return answer.promise;
        });
        const running = yield* Effect.forkChild(
          apps.call(entry, connection, "manage-event", reordered, caller),
        );
        yield* Effect.promise(() => started.promise);
        expect(
          (yield* apps.call(entry, connection, "manage-event", args, caller).pipe(Effect.flip))
            .message,
        ).toContain("already running");
        expect(
          (yield* apps
            .decideActionApproval({
              threadId: caller.threadId,
              id: approval.id,
              app: entry.app,
              tool: "manage-event",
              arguments: args,
              decision: "deny",
            })
            .pipe(Effect.flip)).reason,
        ).toBe("already_decided");
        answer.resolve(response(success));
        expect((yield* Fiber.join(running)).text).toBe("done");
        expect(outbound).toHaveBeenCalledTimes(1);
        const next = yield* apps.call(entry, connection, "manage-event", args, caller);
        expect(next.actionApproval?.id).not.toBe(approval.id);
        expect(next.actionApproval).toBeDefined();
        expect(
          (yield* apps
            .decideActionApproval({
              threadId: caller.threadId,
              id: approval.id,
              app: entry.app,
              tool: "manage-event",
              arguments: args,
              decision: "deny",
            })
            .pipe(Effect.flip)).reason,
        ).toBe("not_found");
        expect(outbound).toHaveBeenCalledTimes(1);
      }).pipe(Effect.provide(testLayer)),
  );

  it.effect("isolates every trusted caller field, app, endpoint, tool and argument", () =>
    Effect.gen(function* () {
      using outbound = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(async () => response(success));
      const apps = yield* AgentNativeApps.AgentNativeApps;
      const first = (yield* apps.call(entry, connection, "manage-event", args, caller))
        .actionApproval!;
      expect(
        (yield* apps
          .decideActionApproval({
            threadId: ThreadId.make("other"),
            id: first.id,
            app: entry.app,
            tool: "manage-event",
            arguments: args,
            decision: "approve",
          })
          .pipe(Effect.flip)).reason,
      ).toBe("not_found");
      yield* apps.decideActionApproval({
        threadId: caller.threadId,
        id: first.id,
        app: entry.app,
        tool: "manage-event",
        arguments: args,
        decision: "approve",
      });
      for (const other of [
        { ...caller, environmentId: "other" },
        { ...caller, threadId: ThreadId.make("other") },
        { ...caller, requestNamespace: "other" },
        { ...caller, providerInstanceId: "other" },
      ]) {
        expect(
          (yield* apps.call(entry, connection, "manage-event", args, other)).actionApproval?.id,
        ).not.toBe(first.id);
      }
      for (const [app, conn, tool, input] of [
        [{ ...entry, app: "mail" }, connection, "manage-event", args],
        [
          entry,
          { ...connection, mcpUrl: "https://other.example.invalid/mcp" },
          "manage-event",
          args,
        ],
        [entry, connection, "invite-event-participants", args],
        [entry, connection, "manage-event", { ...args, extra: true }],
      ] as const)
        expect((yield* apps.call(app, conn, tool, input, caller)).actionApproval?.id).not.toBe(
          first.id,
        );
      expect(outbound).not.toHaveBeenCalled();
      yield* apps.call(entry, connection, "manage-event", args, caller);
      expect(outbound).toHaveBeenCalledTimes(1);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect.each(["pending", "approved", "capped"] as const)(
    "expires %s grants without extending their original deadline",
    (state) =>
      Effect.gen(function* () {
        using outbound = vi
          .spyOn(globalThis, "fetch")
          .mockImplementation(async () => response(success));
        const apps = yield* AgentNativeApps.AgentNativeApps;
        const first = (yield* apps.call(entry, connection, "manage-event", args, caller))
          .actionApproval!;
        if (state === "capped") yield* TestClock.adjust("290 seconds");
        if (state !== "pending")
          yield* apps.decideActionApproval({
            threadId: caller.threadId,
            id: first.id,
            app: entry.app,
            tool: "manage-event",
            arguments: args,
            decision: "approve",
          });
        yield* TestClock.adjust(
          state === "pending" ? "5 minutes" : state === "approved" ? "1 minute" : "10 seconds",
        );
        expect(
          (yield* apps
            .decideActionApproval({
              threadId: caller.threadId,
              id: first.id,
              app: entry.app,
              tool: "manage-event",
              arguments: args,
              decision: "approve",
            })
            .pipe(Effect.flip)).reason,
        ).toBe("expired");
        expect(
          (yield* apps.call(entry, connection, "manage-event", args, caller)).actionApproval?.id,
        ).not.toBe(first.id);
        expect(outbound).not.toHaveBeenCalled();
      }).pipe(Effect.provide(testLayer)),
  );

  it.effect.each([false, true])("denial revokes unconsumed authority (approved: %s)", (approved) =>
    Effect.gen(function* () {
      using outbound = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(async () => response(success));
      const apps = yield* AgentNativeApps.AgentNativeApps;
      const first = (yield* apps.call(entry, connection, "manage-event", args, caller))
        .actionApproval!;
      if (approved)
        yield* apps.decideActionApproval({
          threadId: caller.threadId,
          id: first.id,
          app: entry.app,
          tool: "manage-event",
          arguments: args,
          decision: "approve",
        });
      yield* apps.decideActionApproval({
        threadId: caller.threadId,
        id: first.id,
        app: entry.app,
        tool: "manage-event",
        arguments: args,
        decision: "deny",
      });
      expect(
        (yield* apps
          .decideActionApproval({
            threadId: caller.threadId,
            id: first.id,
            app: entry.app,
            tool: "manage-event",
            arguments: args,
            decision: "approve",
          })
          .pipe(Effect.flip)).reason,
      ).toBe("already_decided");
      expect(
        (yield* apps.call(entry, connection, "manage-event", args, caller)).actionApproval?.id,
      ).not.toBe(first.id);
      expect(outbound).not.toHaveBeenCalled();
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect(
    "lets reversible writes and reads dispatch, and burns grants after network failure",
    () =>
      Effect.gen(function* () {
        using outbound = vi
          .spyOn(globalThis, "fetch")
          .mockImplementation(async () => response(success));
        const apps = yield* AgentNativeApps.AgentNativeApps;
        for (const [tool, input] of [
          ["manage-gmail-thread", { type: "archive" }],
          ["manage-gmail-thread", { type: "set-label" }],
          ["list-resource-shares", args],
        ] as const) {
          expect((yield* apps.call(entry, connection, tool, input, caller)).text).toBe("done");
        }
        expect(outbound).toHaveBeenCalledTimes(3);
        const first = (yield* apps.call(entry, connection, "manage-event", args, caller))
          .actionApproval!;
        yield* apps.decideActionApproval({
          threadId: caller.threadId,
          id: first.id,
          app: entry.app,
          tool: "manage-event",
          arguments: args,
          decision: "approve",
        });
        outbound.mockRejectedValueOnce(new Error("network"));
        yield* apps.call(entry, connection, "manage-event", args, caller).pipe(Effect.flip);
        expect(
          (yield* apps.call(entry, connection, "manage-event", args, caller)).actionApproval,
        ).toBeDefined();
        expect(outbound).toHaveBeenCalledTimes(4);
      }).pipe(Effect.provide(testLayer)),
  );

  it.effect("keeps an approved app hold pre-cleared until the exact continuation completes", () =>
    Effect.gen(function* () {
      const approval = {
        url: `${entry.url}/mcp/approvals/hold`,
        actionName: "manage-event",
        expiresAt: 50000,
      };
      using outbound = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(async () =>
          response({ ...success, _meta: { "agent-native/approvalReview": approval } }),
        );
      const apps = yield* AgentNativeApps.AgentNativeApps;
      const first = (yield* apps.call(entry, connection, "manage-event", args, caller))
        .actionApproval!;
      yield* apps.decideActionApproval({
        threadId: caller.threadId,
        id: first.id,
        app: entry.app,
        tool: "manage-event",
        arguments: args,
        decision: "approve",
      });
      expect(yield* apps.call(entry, connection, "manage-event", args, caller)).toMatchObject({
        approval,
        preCleared: true,
      });
      expect(yield* apps.call(entry, connection, "manage-event", args, caller)).toMatchObject({
        approval,
        preCleared: true,
      });
      outbound.mockImplementation(async () => response(success));
      expect((yield* apps.call(entry, connection, "manage-event", args, caller)).text).toBe("done");
      expect(
        (yield* apps.call(entry, connection, "manage-event", args, caller)).actionApproval,
      ).toBeDefined();
      expect(outbound).toHaveBeenCalledTimes(3);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("burns a continuation if the app changes its hold identity", () =>
    Effect.gen(function* () {
      let hold = "first";
      using outbound = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
        response({
          ...success,
          _meta: {
            "agent-native/approvalReview": {
              url: `${entry.url}/mcp/approvals/${hold}`,
              actionName: "manage-event",
            },
          },
        }),
      );
      const apps = yield* AgentNativeApps.AgentNativeApps;
      const first = (yield* apps.call(entry, connection, "manage-event", args, caller))
        .actionApproval!;
      yield* apps.decideActionApproval({
        threadId: caller.threadId,
        id: first.id,
        app: entry.app,
        tool: "manage-event",
        arguments: args,
        decision: "approve",
      });
      expect((yield* apps.call(entry, connection, "manage-event", args, caller)).preCleared).toBe(
        true,
      );
      hold = "different";
      expect(
        (yield* apps.call(entry, connection, "manage-event", args, caller).pipe(Effect.flip))
          .message,
      ).toContain("review changed");
      expect(
        (yield* apps.call(entry, connection, "manage-event", args, caller)).actionApproval,
      ).toBeDefined();
      expect(outbound).toHaveBeenCalledTimes(2);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("invalidates approvals when the service restarts", () =>
    Effect.gen(function* () {
      using outbound = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(async () => response(success));
      const first = yield* Effect.gen(function* () {
        const apps = yield* AgentNativeApps.AgentNativeApps;
        const approval = (yield* apps.call(entry, connection, "manage-event", args, caller))
          .actionApproval!;
        yield* apps.decideActionApproval({
          threadId: caller.threadId,
          id: approval.id,
          app: entry.app,
          tool: "manage-event",
          arguments: args,
          decision: "approve",
        });
        return approval;
      }).pipe(Effect.provide(testLayer));
      yield* Effect.gen(function* () {
        const apps = yield* AgentNativeApps.AgentNativeApps;
        expect(
          (yield* apps
            .decideActionApproval({
              threadId: caller.threadId,
              id: first.id,
              app: entry.app,
              tool: "manage-event",
              arguments: args,
              decision: "approve",
            })
            .pipe(Effect.flip)).reason,
        ).toBe("not_found");
        expect(
          (yield* apps.call(entry, connection, "manage-event", args, caller)).actionApproval?.id,
        ).not.toBe(first.id);
      }).pipe(Effect.provide(testLayer));
      expect(outbound).not.toHaveBeenCalled();
    }),
  );
});
