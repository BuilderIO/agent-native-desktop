import { AlwaysOnError, type AlwaysOnSlackWatchChannel } from "@t3tools/contracts/alwaysOn";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

interface SlackWatchMessage {
  readonly ts: string;
  readonly text: string;
  readonly user?: string;
  readonly threadTs?: string;
}

interface SlackWatchChannelBatch {
  readonly channelId: string;
  readonly label: string | null;
  readonly previousCursor: string | null;
  readonly messages: ReadonlyArray<SlackWatchMessage>;
  readonly nextCursor: string | null;
}

export class AlwaysOnSlackWatch extends Context.Service<
  AlwaysOnSlackWatch,
  {
    readonly readSubscribed: (input: {
      readonly channels: ReadonlyArray<AlwaysOnSlackWatchChannel>;
    }) => Effect.Effect<ReadonlyArray<SlackWatchChannelBatch>, AlwaysOnError>;
  }
>()("t3/alwaysOn/slackWatch/AlwaysOnSlackWatch") {}

export const layer = Layer.succeed(
  AlwaysOnSlackWatch,
  AlwaysOnSlackWatch.of({
    readSubscribed: Effect.fn("AlwaysOnSlackWatch.readSubscribed")(function* ({ channels }) {
      if (channels.length === 0) return [];
      return yield* new AlwaysOnError({
        code: "unavailable",
        message: "Slack not connected for Assistant channel watch.",
      });
    }),
  }),
);
