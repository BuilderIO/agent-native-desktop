import {
  BrowserApprovalError,
  BrowserApprovalId,
  type BrowserApprovalKind,
  type BrowserApprovalRespondInput,
  type BrowserApprovalState,
  type BrowserPendingApproval,
  type BrowserSitePolicy,
} from "@t3tools/contracts/browserApproval";
import { type ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import { withSitePolicy } from "@t3tools/shared/browserSitePolicy";

import * as ServerSettings from "../serverSettings.ts";

/** Under typical MCP client timeouts, so a blocked call returns and can be repeated. */
const APPROVAL_WAIT = "40 seconds";
const PENDING_EXPIRY = "10 minutes";
const UNCLAIMED_TTL_MS = 2 * 60 * 1_000;

export interface BrowserApprovalQuestion {
  readonly threadId: ThreadId;
  readonly kind: BrowserApprovalKind;
  readonly site: string;
  readonly summary: string;
  readonly detail?: string | undefined;
}

/** `waiting`: the user has not answered yet, so the agent repeats the call to keep waiting. */
export type BrowserApprovalAnswer = "allowed" | "denied" | "waiting";

interface PendingInternal {
  readonly approval: BrowserPendingApproval;
  readonly key: string;
  readonly deferred: Deferred.Deferred<boolean>;
  /** Calls holding for the answer right now. */
  waiters: number;
}

export class BrowserApprovals extends Context.Service<
  BrowserApprovals,
  {
    readonly state: Effect.Effect<BrowserApprovalState>;
    readonly subscribe: Effect.Effect<
      PubSub.Subscription<BrowserApprovalState>,
      never,
      Scope.Scope
    >;
    /** Puts the question to the user and holds the call until they answer or it should be repeated. */
    readonly ask: (question: BrowserApprovalQuestion) => Effect.Effect<BrowserApprovalAnswer>;
    readonly respond: (
      input: BrowserApprovalRespondInput,
    ) => Effect.Effect<BrowserApprovalState, BrowserApprovalError>;
    /** Whether the user let the agent use this site in this chat. */
    readonly siteGranted: (threadId: ThreadId, site: string) => Effect.Effect<boolean>;
  }
>()("t3/preview/BrowserApprovals") {}

const fail = (reason: string) => new BrowserApprovalError({ reason });

const questionKey = (question: BrowserApprovalQuestion) =>
  JSON.stringify([question.threadId, question.kind, question.site, question.summary]);

const make = Effect.gen(function* () {
  const settings = yield* ServerSettings.ServerSettingsService;
  const scope = yield* Effect.scope;
  const statePubSub = yield* PubSub.unbounded<BrowserApprovalState>();
  const pending = new Map<string, PendingInternal>();
  const grants = new Map<ThreadId, Set<string>>();
  // An answer given while no call was holding: the agent's repeated call takes it instead of asking again.
  const unclaimed = new Map<string, { readonly allowed: boolean; readonly expiresAt: number }>();
  let counter = 0;

  const snapshot = Effect.sync((): BrowserApprovalState => ({
    pending: [...pending.values()].map((entry) => entry.approval),
  }));
  const publish = snapshot.pipe(Effect.flatMap((state) => PubSub.publish(statePubSub, state)));

  const remember = (site: string, policy: BrowserSitePolicy) =>
    settings.getSettings.pipe(
      Effect.flatMap((current) =>
        settings.updateSettings({
          browserSitePolicies: withSitePolicy(current.browserSitePolicies, site, policy),
        }),
      ),
      Effect.mapError((cause) => fail(`The site rule was not saved: ${cause.message}`)),
    );

  const ask: BrowserApprovals["Service"]["ask"] = Effect.fn("BrowserApprovals.ask")(
    function* (question) {
      const key = questionKey(question);
      const given = unclaimed.get(key);
      if (given !== undefined) {
        unclaimed.delete(key);
        if (given.expiresAt > (yield* Clock.currentTimeMillis)) {
          return given.allowed ? ("allowed" as const) : ("denied" as const);
        }
      }
      let entry = [...pending.values()].find((candidate) => candidate.key === key);
      if (entry === undefined) {
        counter += 1;
        const created: PendingInternal = {
          key,
          waiters: 0,
          deferred: yield* Deferred.make<boolean>(),
          approval: {
            approvalId: BrowserApprovalId.make(`browser-approval-${counter}`),
            threadId: question.threadId,
            kind: question.kind,
            site: question.site,
            summary: question.summary,
            ...(question.detail === undefined ? {} : { detail: question.detail }),
            requestedAt: DateTime.formatIso(yield* DateTime.now),
          },
        };
        entry = created;
        pending.set(created.approval.approvalId, created);
        yield* publish;
        yield* Effect.sleep(PENDING_EXPIRY).pipe(
          Effect.andThen(
            Effect.suspend(() => {
              if (pending.get(created.approval.approvalId) !== created) return Effect.void;
              pending.delete(created.approval.approvalId);
              Deferred.doneUnsafe(created.deferred, Effect.succeed(false));
              return publish;
            }),
          ),
          Effect.forkIn(scope),
        );
      }
      const holding = entry;
      holding.waiters += 1;
      const answer = yield* Deferred.await(holding.deferred).pipe(
        Effect.timeoutOption(APPROVAL_WAIT),
        Effect.ensuring(
          Effect.sync(() => {
            holding.waiters -= 1;
          }),
        ),
      );
      if (Option.isNone(answer)) return "waiting" as const;
      return answer.value ? ("allowed" as const) : ("denied" as const);
    },
  );

  const respond: BrowserApprovals["Service"]["respond"] = Effect.fn("BrowserApprovals.respond")(
    function* (input) {
      const entry = pending.get(input.approvalId);
      if (entry === undefined || entry.approval.threadId !== input.threadId) {
        return yield* fail("That request is no longer current.");
      }
      const { kind, site } = entry.approval;
      const remembersSite = input.decision === "allowSite" || input.decision === "blockSite";
      if (remembersSite && kind !== "site") {
        return yield* fail("Only a request to use a site can be remembered for the site.");
      }
      if (input.decision === "allowSite") yield* remember(site, "allow");
      if (input.decision === "blockSite") yield* remember(site, "block");
      pending.delete(entry.approval.approvalId);
      const allowed = input.decision === "allow" || input.decision === "allowSite";
      if (allowed && kind === "site") {
        const forThread = grants.get(input.threadId) ?? new Set<string>();
        forThread.add(site);
        grants.set(input.threadId, forThread);
      }
      if (entry.waiters === 0) {
        unclaimed.set(entry.key, {
          allowed,
          expiresAt: (yield* Clock.currentTimeMillis) + UNCLAIMED_TTL_MS,
        });
      }
      Deferred.doneUnsafe(entry.deferred, Effect.succeed(allowed));
      yield* publish;
      return yield* snapshot;
    },
  );

  return BrowserApprovals.of({
    state: snapshot,
    subscribe: PubSub.subscribe(statePubSub),
    ask,
    respond,
    siteGranted: Effect.fn("BrowserApprovals.siteGranted")((threadId: ThreadId, site: string) =>
      Effect.sync(() => grants.get(threadId)?.has(site) === true),
    ),
  });
});

export const layer = Layer.effect(BrowserApprovals, make);

export const stateStream = (
  service: BrowserApprovals["Service"],
): Stream.Stream<BrowserApprovalState> =>
  Stream.unwrap(
    Effect.gen(function* () {
      // Subscribe before reading so no change is lost.
      const subscription = yield* service.subscribe;
      const initial = yield* service.state;
      return Stream.concat(Stream.make(initial), Stream.fromSubscription(subscription));
    }),
  ).pipe(Stream.scoped);
