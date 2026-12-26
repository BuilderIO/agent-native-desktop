import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { type AuthSessionState } from "@t3tools/contracts/auth";
import { type ServerConfig } from "@t3tools/contracts/server";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type PreparedConnection,
} from "../connection/model.ts";
import { EnvironmentRegistry } from "../connection/registry.ts";
import { EnvironmentSupervisor } from "../connection/supervisor.ts";
import { EnvironmentCacheStore } from "../platform/persistence.ts";
import { layerRemoteHttpClient } from "../rpc/http.ts";
import type { RpcSession } from "../rpc/session.ts";
import { EnvironmentServers } from "./environmentServers.ts";
import { runAtomCommand } from "./runtime.ts";
import { createServerEnvironmentAtoms } from "./server.ts";

const environmentId = EnvironmentId.make("refresh-environment");
const TARGET = new PrimaryConnectionTarget({
  environmentId,
  label: "Refresh environment",
  httpBaseUrl: "https://environment.example.test",
  wsBaseUrl: "wss://environment.example.test",
});
const PREPARED: PreparedConnection = {
  environmentId,
  label: TARGET.label,
  httpBaseUrl: TARGET.httpBaseUrl,
  socketUrl: "wss://environment.example.test/ws",
  httpAuthorization: { _tag: "Bearer", token: "bearer-token" },
  target: TARGET,
};
const SIGNED_IN = {
  authenticated: true,
  auth: {
    policy: "remote-reachable",
    bootstrapMethods: [],
    sessionMethods: [],
    sessionCookieName: "t3_session",
  },
  scopes: ["orchestration:read"],
} satisfies AuthSessionState;

it.effect("omits refreshed providers unless the caller reads them, even at the same time", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const omitted: unknown[] = [];
      const client = {
        [WS_METHODS.serverRefreshProviders]: (input: { omitProviders?: boolean }) =>
          Effect.sync(() => {
            omitted.push(input.omitProviders);
            return { providers: [] };
          }).pipe(Effect.tap(() => Effect.yieldNow)),
      };
      const supervisor = EnvironmentSupervisor.of({
        target: TARGET,
        state: yield* SubscriptionRef.make(AVAILABLE_CONNECTION_STATE),
        session: yield* SubscriptionRef.make(
          Option.some({ client, closed: Effect.never } as unknown as RpcSession),
        ),
        prepared: yield* SubscriptionRef.make(Option.some(PREPARED)),
        connect: Effect.void,
        disconnect: Effect.void,
        retryNow: Effect.void,
      });
      const run: EnvironmentRegistry["Service"]["run"] = (_id, effect) =>
        Effect.provideService(effect, EnvironmentSupervisor, supervisor);
      const followStream: EnvironmentRegistry["Service"]["followStream"] = (_id, stream) =>
        Stream.provideService(stream, EnvironmentSupervisor, supervisor);
      const atoms = createServerEnvironmentAtoms(
        Atom.runtime(
          Layer.mergeAll(
            Layer.succeed(EnvironmentRegistry, {
              run,
              followStream,
            } as unknown as EnvironmentRegistry["Service"]),
            Layer.succeed(EnvironmentCacheStore, {} as unknown as EnvironmentCacheStore["Service"]),
            Layer.succeed(EnvironmentServers, {
              subscription: {},
              registrationToken: () => Effect.undefined,
              recordProviderRefresh: () => Effect.void,
            } as unknown as EnvironmentServers["Service"]),
            layerRemoteHttpClient(async () => Response.json(SIGNED_IN)),
          ),
        ),
        {
          initialConfigValueAtom: () => Atom.make({ providers: [] } as unknown as ServerConfig),
          omitRefreshedProviders: true,
        },
      );
      const registry = yield* Effect.acquireRelease(Effect.sync(AtomRegistry.make), (value) =>
        Effect.sync(() => value.dispose()),
      );
      const results = yield* Effect.forEach(
        [{ fresh: true }, { fresh: true, omitProviders: false }],
        (input) =>
          Effect.promise(() =>
            runAtomCommand(registry, atoms.refreshProviders, { environmentId, input }),
          ),
        { concurrency: 2 },
      );
      expect(results.map((result) => result._tag)).toEqual(["Success", "Success"]);
      expect(omitted).toEqual([true, false]);
    }),
  ),
);
