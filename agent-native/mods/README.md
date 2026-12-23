# Mods moved to Agent Native

Edit [mods](https://github.com/BuilderIO/agent-native/tree/main/mods), the [CLI and apply code](https://github.com/BuilderIO/agent-native/tree/main/packages/mods) and [an-mod skill](https://github.com/BuilderIO/agent-native/tree/main/skills/an-mod) in the public repository.

After the public change lands, run `node agent-native/sync-mods.ts --revision <full-commit>` to fetch the snapshot and update `agent-native/mods/revision`. Desktop imports that snapshot from `agent-native/upstream`. The install step restores it automatically. Test the Store and packaged build with the new pin. Keep host UI and Electron integration here.

The same revision supplies [Store search and listings](https://github.com/BuilderIO/agent-native/tree/main/packages/mods/desktop/store), [embedded app mods](https://github.com/BuilderIO/agent-native/tree/main/packages/mods/desktop/localWeb), [app manifests and routing](https://github.com/BuilderIO/agent-native/tree/main/packages/core/src) and [browser control](https://github.com/BuilderIO/agent-native/tree/main/packages/browser-control-extension-core). Keep app availability, user grants and native integration in Desktop. Changes under the generated upstream directory are replaced on sync.

Check the pinned search index offline with `node apps/server/scripts/generate-store-search-index.ts --check`. For a deliberate refresh, set `AGENT_NATIVE_REPO` to the public worktree and run the same command without `--check`. This sends public listing text to the model and writes the result in the public worktree.
