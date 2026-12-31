# Mods moved to Agent Native

Edit [mods](https://github.com/BuilderIO/agent-native/tree/main/mods), the [CLI and apply code](https://github.com/BuilderIO/agent-native/tree/main/packages/mods) and [an-mod skill](https://github.com/BuilderIO/agent-native/tree/main/skills/an-mod) in the public repository.

After the public change lands, run `node agent-native/sync-mods.ts --revision <full-commit>` to fetch the snapshot and update `agent-native/mods/revision`. Desktop imports that snapshot from `agent-native/upstream`. The install step restores it automatically. Test the Store and packaged build with the new pin. Keep host UI and Electron integration here.

The same revision supplies [Store search and listings](https://github.com/BuilderIO/agent-native/tree/main/packages/mods/desktop/store), [embedded app mods](https://github.com/BuilderIO/agent-native/tree/main/packages/mods/desktop/localWeb), [app manifests and routing](https://github.com/BuilderIO/agent-native/tree/main/packages/core/src) and [browser control](https://github.com/BuilderIO/agent-native/tree/main/packages/browser-control-extension-core). Keep app availability, user grants and native integration in Desktop. Changes under the generated upstream directory are replaced on sync.

Check the pinned search index offline with `node apps/server/scripts/generate-store-search-index.ts --check`. For a deliberate refresh, set `AGENT_NATIVE_REPO` to the public worktree and run the same command without `--check`. This sends public listing text to the model and writes the result in the public worktree.

## Store installation sources

Prefer a pinned download from the publisher. When an app needs changes, keep its upstream commit, build inputs and patches together in GitHub. Use the same local builder for Get, mods and updates. Normal setup can run without an agent. For a patch conflict, keep the installed version running and adapt the patch in a separate checkout. Verify the replacement before switching and retain the previous edition for rollback.

Three cases need extra care.

- **Anarlog** uses a signed Mac package. The managed build keeps recordings in a separate library, requires Desktop's sandbox on relaunch and prevents recording from resuming without an explicit start. A stock replacement needs to preserve those protections and access to existing recordings.
- **Patched web editors** use the [shared recipes](https://github.com/BuilderIO/agent-native/blob/main/mods/editor-builds.json) for local mods and release builds. The distributed Desktop build still pins optimized ZIPs for first use. The local path needs several GB, Apple tools for some editors and a different optimization profile. Before changing a default, verify output quality, offline assets, save and reopen, existing mods, unsaved work, same-version updates and rollback. Keep the cache key in sync with the recipe inputs.
- **DBeaver** comes directly from its publisher. Three optional plugins ship as small, checksum-verified JARs alongside their source patches to avoid requiring a Java compiler. Use the [reproducible plugin build](../../native/dbeaver-assistant/build.ts) to verify them against the installed DBeaver version.

Existing downloads may be needed for older installs or rollback. Keep those pins isolated from fresh installs. A temporary CI build used for testing does not need a public release.
