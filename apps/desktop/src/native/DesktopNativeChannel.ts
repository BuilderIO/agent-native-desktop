// @effect-diagnostics nodeBuiltinImport:off - Host-owned local process and packaging boundaries use Node primitives.
import { createRpcEndpoint } from "@agent-native/runtime/duplex";
import * as NodeCrypto from "node:crypto";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

type Handler = (
  connection: string,
  method: string,
  args: unknown,
  signal: AbortSignal,
) => Promise<unknown>;
export class DesktopNativeChannel extends Context.Service<
  DesktopNativeChannel,
  {
    readonly install: (handler: Handler) => () => void;
    readonly openConnection: Effect.Effect<
      {
        readonly events: Stream.Stream<Uint8Array>;
        readonly handleCommandLine: (line: string) => Effect.Effect<void>;
        readonly close: Effect.Effect<void>;
      },
      never,
      Scope.Scope
    >;
  }
>()("@t3tools/desktop/native/DesktopNativeChannel") {}

const make = Effect.gen(function* () {
  let handler: Handler = async () => ({ status: "unavailable" });
  const runFork = Effect.runForkWith(yield* Effect.context<never>());
  const openConnection = Effect.gen(function* () {
    const id = NodeCrypto.randomUUID();
    const outbox = yield* PubSub.unbounded<Uint8Array>();
    const endpoint = createRpcEndpoint({
      write: (line) => {
        runFork(PubSub.publish(outbox, new TextEncoder().encode(line)));
      },
      handle: (method, args, signal) => handler(id, method, args, signal),
    });
    const close = Effect.sync(() => {
      endpoint.close();
      void handler(id, "disconnect", null, new AbortController().signal);
    });
    yield* Effect.addFinalizer(() => close);
    return {
      close,
      events: Stream.fromPubSub(outbox),
      handleCommandLine: (line: string) => Effect.sync(() => endpoint.receive(line + "\n")),
    };
  });
  return DesktopNativeChannel.of({
    openConnection,
    install(next) {
      handler = next;
      return () => {
        if (handler === next) handler = async () => ({ status: "unavailable" });
      };
    },
  });
});
export const layer = Layer.effect(DesktopNativeChannel, make);
