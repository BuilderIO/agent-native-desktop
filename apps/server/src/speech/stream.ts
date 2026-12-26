import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import {
  SPEECH_MEETING_STREAM_PATH,
  SPEECH_STREAM_PATH,
  SPEECH_STREAM_MAX_CHUNK_BYTES,
  SpeechMeetingStreamCommand,
  SpeechStreamCommand,
  SPEECH_MAX_OPTIONS_BYTES,
  type SpeechMeetingStreamEvent,
  type SpeechStreamEvent,
} from "@t3tools/contracts/speech";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Socket from "effect/socket/Socket";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as SpeechService from "./SpeechService.ts";

// A recording client streams audio continuously; behind a proxy a vanished
// client never closes the server side, so silence is the only sign it is gone.
const SPEECH_SOCKET_IDLE_TIMEOUT = "15 seconds";
// A frame left unanswered this many idle periods (two minutes) means the engine is stuck;
// the client gives up after the same time.
const SPEECH_SOCKET_STALLED_PERIODS = 8;

const decodeCommand = Schema.decodeUnknownEffect(Schema.fromJsonString(SpeechStreamCommand));
const decodeMeetingCommand = Schema.decodeUnknownEffect(
  Schema.fromJsonString(SpeechMeetingStreamCommand),
);
const MEETING_BACKLOG_BYTES = SPEECH_STREAM_MAX_CHUNK_BYTES * 2;

/** One socket owns one stream. Audio is processed and acknowledged in arrival order. */
export const runSpeechSocket = Effect.fn("speech.runSocket")(function* (
  socket: Socket.Socket,
  speech: Pick<SpeechService.SpeechService["Service"], "startStream">,
) {
  const scope = yield* Scope.Scope;
  const writer = yield* socket.writer;
  const send = (event: SpeechStreamEvent) => writer.write(JSON.stringify(event));
  let stream: SpeechService.SpeechStream | undefined;
  let ended = false;
  const fail = Effect.fn("speech.failSocket")(function* (message: string) {
    if (ended) return;
    ended = true;
    yield* send({ type: "error", message });
    yield* writer.write(new Socket.CloseEvent(1008, "Speech stream ended"));
  });
  const receive = (data: string | Uint8Array) => {
    if (ended) return Effect.void;
    return Effect.gen(function* () {
      if (typeof data === "string") {
        if (Buffer.byteLength(data, "utf8") > SPEECH_MAX_OPTIONS_BYTES)
          return yield* fail("Invalid speech stream command.");
        const command = yield* decodeCommand(data);
        if (command.type === "start") {
          if (stream) return yield* fail("Speech stream already started.");
          stream = yield* speech
            .startStream(command.options, {
              audioEncoding: command.audioEncoding,
              partialText: command.partialText,
            })
            .pipe(Scope.provide(scope));
          yield* send({ type: "ready" });
          return;
        }
        if (!stream) return yield* fail("Start speech transcription before finishing.");
        const text = yield* stream.finish;
        ended = true;
        yield* send({ type: "finished", text });
        yield* writer.write(new Socket.CloseEvent(1000));
      } else {
        if (data.byteLength > SPEECH_STREAM_MAX_CHUNK_BYTES)
          return yield* fail("Speech audio chunk is too large.");
        if (!stream) return yield* fail("Start speech transcription before sending audio.");
        const update = yield* stream.feed(data);
        yield* send({ type: "update", ...update });
      }
    }).pipe(
      Effect.catch((cause) =>
        Effect.logError("live transcription operation failed", { cause }).pipe(
          Effect.andThen(fail("Live transcription failed. Please try recording again.")),
        ),
      ),
    );
  };
  const reader = yield* socket.reader;
  // Silence only counts while every received frame has been answered.
  let unanswered = 0;
  const activity = yield* Queue.sliding<void>(1);
  const idle = Effect.gen(function* () {
    let silentPeriods = 0;
    while (true) {
      const heard = yield* Queue.take(activity).pipe(
        Effect.timeoutOption(SPEECH_SOCKET_IDLE_TIMEOUT),
      );
      if (Option.isSome(heard)) silentPeriods = 0;
      else if (unanswered === 0 || ++silentPeriods >= SPEECH_SOCKET_STALLED_PERIODS) return;
    }
  });
  const read = Effect.gen(function* () {
    const pending = yield* Queue.bounded<string | Uint8Array>(2);
    yield* Effect.forever(
      Queue.take(pending).pipe(
        Effect.flatMap(receive),
        Effect.andThen(() => {
          unanswered--;
          return Queue.offer(activity, undefined);
        }),
      ),
    ).pipe(Effect.forkScoped);
    while (true) {
      const frames = yield* reader.pull;
      unanswered += frames.length;
      yield* Queue.offer(activity, undefined);
      yield* Effect.forEach(frames, (frame) => Queue.offer(pending, frame), {
        discard: true,
      });
    }
  });
  yield* Effect.raceFirst(read, idle).pipe(Effect.ignore);
});

type MeetingWork = Uint8Array | "segment";

/** Meeting audio waiting for inference. Past two seconds the oldest audio is dropped so preview stays live. */
export class MeetingAudioBacklog {
  private items: MeetingWork[] = [];
  private bytes = 0;

  push(item: MeetingWork): void {
    this.items.push(item);
    if (item === "segment") return;
    this.bytes += item.byteLength;
    while (this.bytes > MEETING_BACKLOG_BYTES) {
      const oldest = this.items.findIndex((entry) => entry !== "segment");
      const [dropped] = this.items.splice(oldest, 1);
      if (dropped instanceof Uint8Array) this.bytes -= dropped.byteLength;
    }
  }

  /** Drains everything pending, joining adjacent audio into feeds no larger than one socket frame. */
  take(): MeetingWork[] {
    const work: MeetingWork[] = [];
    let audio: Uint8Array[] = [];
    let size = 0;
    const flush = () => {
      if (!size) return;
      const joined = new Uint8Array(size);
      let offset = 0;
      for (const frame of audio) {
        joined.set(frame, offset);
        offset += frame.byteLength;
      }
      work.push(joined);
      audio = [];
      size = 0;
    };
    for (const item of this.items) {
      if (item === "segment") {
        flush();
        work.push(item);
        continue;
      }
      if (size + item.byteLength > SPEECH_STREAM_MAX_CHUNK_BYTES) flush();
      audio.push(item);
      size += item.byteLength;
    }
    flush();
    this.items = [];
    this.bytes = 0;
    return work;
  }
}

/** One socket owns one meeting track. Audio is buffered without blocking reads and inferred in batches. */
export const runMeetingSpeechSocket = Effect.fn("speech.runMeetingSocket")(function* (
  socket: Socket.Socket,
  speech: Pick<SpeechService.SpeechService["Service"], "startMeetingStream">,
) {
  const scope = yield* Scope.Scope;
  const writer = yield* socket.writer;
  const send = (event: SpeechMeetingStreamEvent) => writer.write(JSON.stringify(event));
  const backlog = new MeetingAudioBacklog();
  const wake = yield* Queue.sliding<void>(1);
  let stream: SpeechService.MeetingSpeechStream | undefined;
  let ended = false;
  const fail = Effect.fn("speech.failMeetingSocket")(function* (message: string) {
    if (ended) return;
    ended = true;
    yield* send({ type: "error", message });
    yield* writer.write(new Socket.CloseEvent(1008, "Speech stream ended"));
  });
  const failed = (cause: unknown) =>
    Effect.logError("meeting transcription operation failed", { cause }).pipe(
      Effect.andThen(fail("Live transcription failed.")),
    );
  const drain = Effect.gen(function* () {
    if (!stream) return;
    for (const item of backlog.take()) {
      if (ended) return;
      if (item === "segment") yield* send({ type: "segment", text: yield* stream.segment });
      else yield* send({ type: "update", ...(yield* stream.feed(item)) });
    }
  });
  yield* Effect.forever(Queue.take(wake).pipe(Effect.andThen(drain))).pipe(
    Effect.catch(failed),
    Effect.forkScoped,
  );
  const receive = (data: string | Uint8Array) => {
    if (ended) return Effect.void;
    return Effect.gen(function* () {
      if (typeof data === "string") {
        if (new TextEncoder().encode(data).byteLength > SPEECH_MAX_OPTIONS_BYTES)
          return yield* fail("Invalid speech stream command.");
        const command = yield* decodeMeetingCommand(data);
        if (command.type === "start") {
          if (stream) return yield* fail("Speech stream already started.");
          stream = yield* speech.startMeetingStream(command.options).pipe(Scope.provide(scope));
          yield* send({ type: "ready" });
          return;
        }
        if (!stream) return yield* fail("Start speech transcription before segmenting.");
        backlog.push("segment");
      } else {
        if (data.byteLength > SPEECH_STREAM_MAX_CHUNK_BYTES)
          return yield* fail("Speech audio chunk is too large.");
        if (!stream) return yield* fail("Start speech transcription before sending audio.");
        backlog.push(data);
      }
      Queue.offerUnsafe(wake, undefined);
    }).pipe(Effect.catch(failed));
  };
  const reader = yield* socket.reader;
  yield* Effect.gen(function* () {
    while (true) {
      const frames = yield* reader.pull;
      yield* Effect.forEach(frames, receive, { discard: true });
    }
  }).pipe(Effect.ignore);
});

export const speechStreamRouteLayer = Layer.unwrap(
  Effect.gen(function* () {
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const speech = yield* SpeechService.SpeechService;
    const route = (
      path: HttpRouter.PathInput,
      run: (socket: Socket.Socket) => Effect.Effect<void, Socket.SocketError, Scope.Scope>,
    ) =>
      HttpRouter.add(
        "GET",
        path,
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          const session = yield* auth
            .authenticateWebSocketUpgrade(request, "media")
            .pipe(Effect.result);
          if (session._tag === "Failure") return HttpServerResponse.empty({ status: 401 });
          if (!session.success.scopes.includes(AuthOrchestrationOperateScope))
            return HttpServerResponse.empty({ status: 403 });
          const socket = yield* request.upgrade;
          yield* run(socket).pipe(Effect.scoped);
          return HttpServerResponse.empty();
        }),
      );
    return Layer.mergeAll(
      route(SPEECH_STREAM_PATH, (socket) => runSpeechSocket(socket, speech)),
      route(SPEECH_MEETING_STREAM_PATH, (socket) => runMeetingSpeechSocket(socket, speech)),
    );
  }),
);
