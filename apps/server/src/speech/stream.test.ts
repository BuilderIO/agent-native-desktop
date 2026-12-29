import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { it } from "@effect/vitest";
import { expect } from "vite-plus/test";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Socket from "effect/socket/Socket";
import * as TestClock from "effect/testing/TestClock";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import {
  SpeechMeetingStreamEvent,
  SpeechStreamEvent,
  DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
} from "@t3tools/contracts/speech";
import type { MeetingSpeechStream, SpeechService, SpeechStream } from "./SpeechService.ts";
import { MeetingAudioBacklog, runMeetingSpeechSocket, runSpeechSocket } from "./stream.ts";
import type * as NetAddress from "effect/net/NetAddress";

const decodeEvent = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Union([SpeechStreamEvent, SpeechMeetingStreamEvent])),
);

function client(url: string, wire: { audioEncoding?: "pcm16"; partialText?: boolean } = {}) {
  const socket = new WebSocket(url);
  socket.addEventListener("open", () =>
    socket.send(
      JSON.stringify({ type: "start", options: DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS, ...wire }),
    ),
  );
  type Event = ReturnType<typeof decodeEvent>;
  const events: Event[] = [];
  let waiter: ReturnType<typeof Promise.withResolvers<Event>> | undefined;
  socket.addEventListener("message", ({ data }) => {
    const event = decodeEvent(data);
    if (waiter) {
      waiter.resolve(event);
      waiter = undefined;
    } else events.push(event);
  });
  socket.addEventListener("error", () => waiter?.reject(new Error("Speech socket failed.")));
  socket.addEventListener("close", () => waiter?.reject(new Error("Speech socket closed.")));
  return {
    socket,
    next: () => {
      const event = events.shift();
      if (event) return Promise.resolve(event);
      waiter = Promise.withResolvers<Event>();
      return waiter.promise;
    },
  };
}

const withServer = Effect.fn("test.speech.withServer")(function* (
  startStream: SpeechService["Service"]["startStream"],
  run: (url: string) => Promise<void>,
  startMeetingStream: SpeechService["Service"]["startMeetingStream"] = () => Effect.die("not used"),
) {
  const routes = HttpRouter.add(
    "GET",
    "/ws/voice",
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const socket = yield* request.upgrade;
      const meeting = new URL(request.url, "http://localhost").searchParams.has("meeting");
      yield* (
        meeting
          ? runMeetingSpeechSocket(socket, { startMeetingStream })
          : runSpeechSocket(socket, { startStream })
      ).pipe(Effect.scoped);
      return HttpServerResponse.empty();
    }),
  );
  yield* Layer.build(HttpRouter.serve(routes, { disableLogger: true, disableListenLog: true }));
  const server = yield* HttpServer.HttpServer;
  const address = server.address as NetAddress.InetAddress;
  const host = address._tag === "InetAddressV6" ? "[::1]" : "127.0.0.1";
  const url = `ws://${host}:${address.port}/ws/voice`;
  yield* Effect.promise(() => run(url));
});

it.live.each([
  { client: "older", sent: {}, expected: { audioEncoding: "float32", partialText: true } },
  {
    client: "PCM16",
    sent: { audioEncoding: "pcm16", partialText: false },
    expected: { audioEncoding: "pcm16", partialText: false },
  },
] as const)("passes an $client client's audio choices to the stream", ({ sent, expected }) => {
  const stream: SpeechStream = { feed: () => Effect.never, finish: Effect.never };
  let wire: unknown;
  return withServer(
    (_options, choices) =>
      Effect.sync(() => {
        wire = choices;
        return stream;
      }),
    async (url) => {
      const connection = client(url, sent);
      try {
        expect(await connection.next()).toEqual({ type: "ready" });
        expect(wire).toEqual(expected);
      } finally {
        connection.socket.close();
      }
    },
  ).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest));
});

it.live("acknowledges binary audio and returns the finalized transcript over a real socket", () => {
  const closed = Promise.withResolvers<void>();
  const received: number[] = [];
  const stream: SpeechStream = {
    feed: (bytes) =>
      Effect.sync(() => {
        received.push(
          new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getFloat32(0, true),
        );
        return { revision: received.length, text: { committed: "hello ", tentative: "world" } };
      }),
    finish: Effect.sync(() => {
      expect(received).toEqual([0.25, 0.5]);
      return "hello world";
    }),
  };
  return withServer(
    () => Effect.acquireRelease(Effect.succeed(stream), () => Effect.sync(() => closed.resolve())),
    async (url) => {
      const connection = client(url);
      try {
        expect(await connection.next()).toEqual({ type: "ready" });
        for (const value of [0.25, 0.5]) {
          connection.socket.send(new Float32Array([value]));
          expect(await connection.next()).toMatchObject({
            type: "update",
            text: { tentative: "world" },
          });
        }
        connection.socket.send(JSON.stringify({ type: "finish" }));
        expect(await connection.next()).toEqual({ type: "finished", text: "hello world" });
        await closed.promise;
      } finally {
        connection.socket.close();
      }
    },
  ).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest));
});

it.live("releases in-flight inference after disconnect", () => {
  const feeding = Promise.withResolvers<void>();
  const closed = Promise.withResolvers<void>();
  const stream: SpeechStream = {
    feed: () => Effect.sync(() => feeding.resolve()).pipe(Effect.andThen(Effect.never)),
    finish: Effect.succeed("unexpected"),
  };
  return withServer(
    () => Effect.acquireRelease(Effect.succeed(stream), () => Effect.sync(() => closed.resolve())),
    async (url) => {
      const connection = client(url);
      try {
        await connection.next();
        connection.socket.send(new Float32Array([0.25]));
        await feeding.promise;
        connection.socket.close();
        await closed.promise;
      } finally {
        connection.socket.close();
      }
    },
  ).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest));
});

it.live("processes pipelined audio before the finish command", () => {
  const firstFeed = Promise.withResolvers<void>();
  const releaseFirst = Promise.withResolvers<void>();
  const received: number[] = [];
  const stream: SpeechStream = {
    feed: (bytes) =>
      Effect.promise(async () => {
        const value = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getFloat32(
          0,
          true,
        );
        received.push(value);
        if (received.length === 1) {
          firstFeed.resolve();
          await releaseFirst.promise;
        }
        return { revision: received.length, text: null };
      }),
    finish: Effect.sync(() => {
      expect(received).toEqual([0.25, 0.5]);
      return "done";
    }),
  };
  return withServer(
    () => Effect.succeed(stream),
    async (url) => {
      const connection = client(url);
      try {
        expect(await connection.next()).toEqual({ type: "ready" });
        connection.socket.send(new Float32Array([0.25]));
        await firstFeed.promise;
        connection.socket.send(new Float32Array([0.5]));
        connection.socket.send(JSON.stringify({ type: "finish" }));
        releaseFirst.resolve();
        expect(await connection.next()).toMatchObject({ type: "update", revision: 1 });
        expect(await connection.next()).toMatchObject({ type: "update", revision: 2 });
        expect(await connection.next()).toEqual({ type: "finished", text: "done" });
      } finally {
        connection.socket.close();
      }
    },
  ).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest));
});

const halfSecond = (value: number) => new Uint8Array(new Float32Array(8_000).fill(value).buffer);
const firstSamples = (bytes: Uint8Array) =>
  Array.from({ length: bytes.byteLength / 32_000 }, (_, index) =>
    new DataView(bytes.buffer, bytes.byteOffset + index * 32_000, 4).getFloat32(0, true),
  );

it("keeps only the newest two seconds of meeting audio and joins it between segments", () => {
  const backlog = new MeetingAudioBacklog();
  backlog.push(halfSecond(0.1));
  backlog.push(halfSecond(0.2));
  backlog.push("segment");
  for (const value of [0.3, 0.4, 0.5, 0.6]) backlog.push(halfSecond(value));
  const work = backlog.take();
  expect(work.map((item) => (item === "segment" ? item : firstSamples(item)))).toEqual([
    "segment",
    [0.30000001192092896, 0.4000000059604645],
    [0.5, 0.6000000238418579],
  ]);
  expect(backlog.take()).toEqual([]);
});

it.live("segments meeting audio in arrival order over a real socket", () => {
  const firstFeed = Promise.withResolvers<void>();
  const releaseFirst = Promise.withResolvers<void>();
  const fed: (number | "segment")[] = [];
  let revision = 0;
  const stream: MeetingSpeechStream = {
    feed: (bytes) =>
      Effect.promise(async () => {
        fed.push(...firstSamples(bytes));
        if (fed.length === 1) {
          firstFeed.resolve();
          await releaseFirst.promise;
        }
        return { revision: ++revision, text: { committed: "hi", tentative: "" } };
      }),
    segment: Effect.sync(() => {
      fed.push("segment");
      return "hi.";
    }),
  };
  return withServer(
    () => Effect.die("not used"),
    async (url) => {
      const connection = client(`${url}?meeting`);
      try {
        expect(await connection.next()).toEqual({ type: "ready" });
        connection.socket.send(halfSecond(0.25));
        await firstFeed.promise;
        connection.socket.send(halfSecond(0.5));
        connection.socket.send(halfSecond(0.75));
        connection.socket.send(JSON.stringify({ type: "segment" }));
        connection.socket.send(halfSecond(1));
        releaseFirst.resolve();
        const events: Awaited<ReturnType<typeof connection.next>>[] = [];
        while (
          !events.some((event) => event.type === "segment") ||
          events.at(-1)?.type !== "update"
        )
          events.push(await connection.next());
        expect(events.map((event) => event.type).join(" ")).toMatch(
          /^(update )+segment( update)+$/,
        );
        expect(events.find((event) => event.type === "segment")).toEqual({
          type: "segment",
          text: "hi.",
        });
        expect(fed).toEqual([0.25, 0.5, 0.75, "segment", 1]);
      } finally {
        connection.socket.close();
      }
    },
    () => Effect.succeed(stream),
  ).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest));
});
it.effect("releases the stream when a started client goes silent", () =>
  Effect.gen(function* () {
    const released = yield* Deferred.make<void>();
    let pulls = 0;
    const socket = Socket.make({
      reader: Effect.succeed({
        pull: Effect.suspend(() =>
          pulls++ === 0
            ? Effect.succeed([
                JSON.stringify({ type: "start", options: DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS }),
              ] as const)
            : Effect.never,
        ),
        upgrade: () => Effect.void,
      }),
      writer: Effect.succeed({ write: () => Effect.void, writeAll: () => Effect.void }),
    });
    const stream: SpeechStream = { feed: () => Effect.never, finish: Effect.never };
    yield* runSpeechSocket(socket, {
      startStream: () =>
        Effect.acquireRelease(Effect.succeed(stream), () => Deferred.succeed(released, undefined)),
    }).pipe(Effect.scoped, Effect.forkChild);

    yield* TestClock.adjust("1 minute");
    expect(yield* Deferred.isDone(released)).toBe(true);
  }),
);

it.effect("releases the stream when the engine never answers a frame", () =>
  Effect.gen(function* () {
    const released = yield* Deferred.make<void>();
    let pulls = 0;
    const socket = Socket.make({
      reader: Effect.succeed({
        pull: Effect.suspend((): Effect.Effect<readonly [string | Uint8Array]> => {
          const pull = pulls++;
          if (pull === 0)
            return Effect.succeed([
              JSON.stringify({ type: "start", options: DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS }),
            ]);
          if (pull === 1) return Effect.succeed([new Uint8Array(new Float32Array([0.25]).buffer)]);
          return Effect.never;
        }),
        upgrade: () => Effect.void,
      }),
      writer: Effect.succeed({ write: () => Effect.void, writeAll: () => Effect.void }),
    });
    const stream: SpeechStream = { feed: () => Effect.never, finish: Effect.never };
    yield* runSpeechSocket(socket, {
      startStream: () =>
        Effect.acquireRelease(Effect.succeed(stream), () => Deferred.succeed(released, undefined)),
    }).pipe(Effect.scoped, Effect.forkChild);

    yield* TestClock.adjust("1 minute");
    expect(yield* Deferred.isDone(released)).toBe(false);
    yield* TestClock.adjust("2 minutes");
    expect(yield* Deferred.isDone(released)).toBe(true);
  }),
);
