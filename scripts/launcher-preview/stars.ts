#!/usr/bin/env node
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { Command } from "effect/cli";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { PreviewFailure } from "./boot.ts";

const t3Repository = "pingdotgg/t3code";
const projects = [
  t3Repository,
  "excalidraw/excalidraw",
  "blender/blender",
  "Foundry376/Mailspring",
  "jgraph/drawio",
  "mermaid-js/mermaid-live-editor",
  "SVG-Edit/svgedit",
  "open-pencil/open-pencil",
  "wrong-nebula/sculta",
  "nexu-io/open-design",
  "doop-design/doop",
  "penpot/penpot",
];

const serialize = Schema.encodeEffect(
  Schema.fromJsonString(
    Schema.Struct({ asOf: Schema.String, stars: Schema.Record(Schema.String, Schema.Int) }),
    { space: 2 },
  ),
);
const parse = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      data: Schema.Record(
        Schema.String,
        Schema.Struct({
          isPrivate: Schema.Literal(false),
          stargazerCount: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
        }),
      ),
    }),
  ),
);

export const refreshStars = Effect.fn("launcher.refreshStars")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const root = yield* path.fromFileUrl(new URL("../../", import.meta.url));
  const launcher = path.join(root, "apps/web/src/components/launcher");
  const sources = [path.join(root, "agent-native/shell/artcraftCatalog.ts")];
  const openApps = path.join(launcher, "openApps.ts");
  if (yield* fs.exists(openApps)) sources.push(openApps);

  // Read static source URLs without loading browser-only localization modules in Node.
  const repos = new Set(projects);
  for (const file of sources) {
    const source = yield* fs.readFileString(file);
    for (const match of source.matchAll(
      /source:\s*["']https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/?["']/g,
    )) {
      if (match[1]) repos.add(match[1]);
    }
  }
  const names = [...repos].sort();
  const fields = names.map((repo, i) => {
    const [owner, name] = repo.split("/");
    return `r${i}:repository(owner:"${owner}",name:"${name}"){isPrivate stargazerCount}`;
  });
  const response = yield* spawner.string(
    ChildProcess.make("gh", ["api", "graphql", "-f", `query=query{${fields.join("\n")}}`]),
  );
  const { data } = yield* parse(response);
  const stars: Record<string, number> = {};
  for (const [i, name] of names.entries()) {
    const info = data[`r${i}`];
    if (!info)
      return yield* new PreviewFailure({ message: `Missing public GitHub data for ${name}` });
    stars[name === t3Repository ? "t3" : name] = info.stargazerCount;
  }
  const asOf = DateTime.formatIsoDate(yield* DateTime.now);
  yield* fs.writeFileString(
    path.join(launcher, "stars.json"),
    (yield* serialize({ asOf, stars })) + "\n",
  );
});

if (import.meta.main) {
  Command.run(
    Command.make("refresh-launcher-stars", {}, () => refreshStars()),
    { version: "0.0.0" },
  ).pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
}
