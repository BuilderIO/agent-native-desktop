// oxlint-disable effecttsgo/node-builtin-import -- Builds paths inside the unpacked pinned release.
import * as NodePath from "node:path";
import { dbgateMods } from "../../../../../agent-native/upstream/packages/mods/desktop/localWeb/dbgateMods.ts";
import type { LocalWebManifest } from "../LocalWebManifest.ts";

// DbGate Community Edition. The official desktop download also contains the API server, so it runs
// headless with its own Node on the private socket and keeps connections in the private profile.
const version = "7.4.0";
const base = `https://github.com/dbgate/dbgate/releases/download/v${version}`;
const entry = "DbGate.app/Contents/MacOS/DbGate";

export const dbgate: LocalWebManifest = {
  id: "dbgate",
  name: "DbGate",
  version,
  repo: "https://github.com/dbgate/dbgate",
  license: "GPL-3.0",
  release: {
    arm64: {
      url: `${base}/dbgate-${version}-mac_arm64.zip`,
      bytes: 200_867_479,
      sha256: "d188187566de8127224899e3567e1eeb7c5091982c7c5194fce67b88c279f3ae",
      extract: ["DbGate.app"],
      entry,
      entrySha256: "ce37fdf28aec437e4f410fe9237aedab0b99e84072f94ccb008fad068de7faa1",
    },
    x64: {
      url: `${base}/dbgate-${version}-mac_x64.zip`,
      bytes: 206_239_712,
      sha256: "f41841aa67d64834c3e80e578d35cd6d4a34e6fbc689fb1f0249501aefc0c413",
      extract: ["DbGate.app"],
      entry,
      entrySha256: "ddf8f6beae9252ba7b97493ed63cbd1c67f0a0a5442c4ff8ff0827488591f294",
    },
  },
  run: {
    args: ({ runtime }) => [
      NodePath.join(runtime, "DbGate.app/Contents/Resources/app.asar/packages/api/dist/bundle.js"),
      "--listen-api",
    ],
    env: ({ socket }) => ({
      ELECTRON_RUN_AS_NODE: "1",
      DEVWEB: "1",
      PROD_DBGATE_CLOUD: "1",
      PORT: socket,
    }),
    ready: "/index.html",
    startPath: () => "/index.html",
  },
  mods: dbgateMods,
  promptHint:
    "DbGate is a database client. Connections and tables are listed in a left panel, and each table or query opens in a tab with a toolbar at the bottom. Prefer data-testid attributes, roles and labels over generated class names.",
};
