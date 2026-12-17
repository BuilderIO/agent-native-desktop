#!/usr/bin/env node
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { Command, Flag } from "effect/cli";
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import { searchStoreApps } from "../src/agentNativeApps/storeSearch.ts";

// Only bundled public copy goes to the model. Never include installed, private or community rows.
const listings = Object.fromEntries(
  searchStoreApps(undefined, undefined).flatMap((app) => [
    [app.id, app.name + ": " + app.tagline],
    ...app.mods.map((mod) => [app.id + ":" + mod.split(": ")[0], mod]),
  ]),
);
// These listings live in the desktop Mods tab without a corresponding chat listing.
const catalog = {
  ...listings,
  "dispatch:Assistant Mentions": "Tag a named assistant in a comment.",
  "meeting-notes-2:Meetings to Tasks": "Turn action items into task proposals.",
  "figcraft:Agent mentions for FigCraft": "Tag an agent in a canvas comment.",
  "photocraft:Agent mentions for PhotoCraft": "Tag an agent in a layer comment.",
  "t3:Simple Sidebar": "Single-line chats in the sidebar.",
  "t3:Browser Element Picker": "Select an element on a web page.",
  "t3:Inbox": "See pending agent requests.",
  "t3:New Chat in Last Project": "Remember your previous project for new chats.",
};
const Response = Schema.Struct({
  status: Schema.Literal("completed"),
  output: Schema.Array(
    Schema.Struct({
      content: Schema.optional(
        Schema.Array(Schema.Struct({ text: Schema.optional(Schema.String) })),
      ),
    }),
  ),
});
const profilesJson = Schema.fromJsonString(Schema.Record(Schema.String, Schema.String), {
  space: 2,
});
const decodeProfiles = Schema.decodeUnknownEffect(profilesJson);
const encodeProfiles = Schema.encodeEffect(profilesJson);
const decodeResponse = Schema.decodeUnknownEffect(Response);
class InvalidIndex extends Schema.TaggedError<InvalidIndex>()("InvalidIndex", {}) {}

const requestProfiles = Effect.fn("StoreSearch.requestProfiles")(function* () {
  const key = yield* Config.Redacted("OPENAI_API_KEY");
  const client = yield* HttpClient.HttpClient;
  const response = yield* HttpClientRequest.post("https://api.openai.com/v1/responses").pipe(
    HttpClientRequest.bearerToken(key),
    HttpClientRequest.bodyJson({
      model: "gpt-6.1-terra",
      reasoning: { effort: "low" },
      instructions: `Return a JSON object with the exact same keys. Each value must be a string of lowercase English search phrases separated by " | " (maximum 220 characters, only letters, digits and spaces within phrases). Include familiar competing products, synonyms, common tasks, concepts and file extensions. Reserve each precise phrase for the best match. For mods focus on the change. Example: "photoshop | photo editor | remove background | layered psd crop retouch".`,
      input: yield* encodeProfiles(catalog),
      text: { format: { type: "json_object" } },
    }),
    Effect.flatMap(client.execute),
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap((response) => response.json),
    Effect.flatMap(decodeResponse),
    Effect.timeout("3 minutes"),
    Effect.mapError(() => new InvalidIndex()),
  );
  return response.output.flatMap((item) => item.content?.map((part) => part.text) ?? []).join("");
});

export const generateStoreSearchIndex = Effect.fn("StoreSearch.generateStoreSearchIndex")(
  function* (check: boolean) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const target = path.resolve(
      import.meta.dirname,
      "../../../packages/shared/src/storeSearchIndex.json",
    );
    const json = check ? yield* fs.readFileString(target) : yield* requestProfiles();
    const profiles = yield* decodeProfiles(json).pipe(Effect.mapError(() => new InvalidIndex()));
    const keys = Object.keys(catalog);
    if (
      Object.keys(profiles).length !== keys.length ||
      keys.some((key) => {
        const value = profiles[key];
        return !value || value.length > 220 || !/^[a-z0-9]+(?: (?:\| )?[a-z0-9]+)*$/.test(value);
      })
    )
      return yield* new InvalidIndex();
    if (!check) {
      const ordered = Object.fromEntries(keys.map((key) => [key, profiles[key]!]));
      yield* fs.writeFileString(target + ".tmp", (yield* encodeProfiles(ordered)) + "\n");
      yield* fs.rename(target + ".tmp", target);
    }
    yield* Effect.logInfo(`Validated ${keys.length} Store search profiles.`);
  },
);
if (import.meta.main) {
  const command = Command.make(
    "generate-store-search-index",
    {
      check: Flag.Boolean("check").pipe(
        Flag.withDescription("Validate the checked-in profiles offline."),
      ),
    },
    ({ check }) => generateStoreSearchIndex(check),
  );
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.provide(Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer)),
    NodeRuntime.runMain,
  );
}
