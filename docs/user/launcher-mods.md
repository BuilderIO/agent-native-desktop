# Review and install launcher mods

On Intel and Apple silicon Macs, get FigCraft or PhotoCraft from the App Store. T3 is also available on Apple silicon. Open the app and choose **Mods → Make your own mod**. The first edit prepares a private source checkout. Have the agent make a real code change, review the diff, then choose **Build preview**. Check the exact screen or behavior you changed. **Keep** promotes the running build across relaunches. **Roll back** restores the previous edition (or returns to stock).

For T3, **Share mod** offers the latest independently applicable change. A second change that depends on an earlier mod may be unavailable to share.

## Add reviewed changes

Browsing the Store and opening apps you already installed are free and need no AI. Choose **Get** on an app or **Add** on each source patch you want. **Get** and **Add** need a connected AI. They open one agent chat for that app before anything installs: no download, checkout, or build starts first. All selections for the same app use that one chat. Asking in plain words in a chat, such as "Get this app" or "Add these mods", does the same thing.

If no AI is connected, **Connect AI** keeps your selections. Dismissing it does nothing. After you connect, your **Get** resumes once with the same selections.

The agent handles missing local build tools and other recoverable steps in the chat, and asks for consent only when a step needs it. Allow about 6 GB for T3 or 5 GB per editor during setup. You can leave the Store and keep working. Selections for the same app queue in the chat and share a build when they can. You can cancel one queued item without stopping the others. Items for other apps run independently. Cancelling an install leaves no downloads, builds, or counted installs behind.

**Ready** means the change is saved and verified. If the app was already running, save your document and reopen the app to load the change. **Remove** takes out just that patch. **Undo** restores the app’s previous edition, including all changes from that build. If the selection conflicts, the previous edition stays available. Keep or discard any open source draft before retrying.

Imports, changed packages and new edits still go through review. An exact reviewed patch is applied as-is; the agent does not rewrite it.

If the source version has changed or patches overlap, choose **Adapt with** on the mod. Confirm the account and model before sharing an editable copy of the app source and the mod details. This uses an available GPT Sol model on ChatGPT or Sonnet on Claude. Your normal chat preferences stay the same.

Open the chat to handle any approvals. When the turn finishes, choose **Review changes**. **Use as draft** copies the reviewed changes into the source workspace. Preview and test the result from the app’s Mods panel before choosing **Keep**. **Discard** deletes the suggestion and leaves your saved edition alone.

## Change how a workspace app looks

For any hosted workspace app, open the app's **More** menu and choose **Customize appearance**. Pick a quick change (larger or smaller text, more contrast, calm motion) or paste your own CSS, then choose **Apply**. This changes colors, spacing and type only. It does not change what the app does, who you are signed in as, what you can access, or the data it shows. **Undo** restores the previous look, and **Reset to original** removes your CSS. It stays on this device across quits and relaunches, per app.

Styles never load files or addresses from the network (`@import` and remote `url()` are rejected, up to 64 KiB), and they are not applied on sign-in or consent pages or on pages outside the app's own origin.

## What travels and per-app limits

| Kind                         | Package, source pipeline, and limits                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T3 source                    | [The guest manifest](../../agent-native/shell/t3Guest.ts) pins a Git commit and a separate verified runtime archive. A [version 1 source mod](../../apps/desktop/src/electron/SourceModStore.ts) has `version`, `app` (`t3`), `base` (full Git commit), `name`, `instructions` and `patch`. Edits are limited to plain-text files under `apps/web/src`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| FigCraft & PhotoCraft source | [Editor sources](../../agent-native/shell/editorSources.ts) pin upstream Git commits (`figcraft` 0.20.0, `photocraft` 0.24.6), matching `craft-fonts` commits, and exact `wasm-bindgen` versions (`0.2.129` for FigCraft, `0.2.130` for PhotoCraft). [Editor source editions](../../apps/desktop/src/electron/EditorSourceEditions.ts) check out real upstream Rust/WebAssembly source, apply any bundled native default patches underneath your edits, compile locally via Trunk, and serve the verified `dist/` bundle on the same isolated editor origin so local documents and state survive preview, Keep, Roll back, and relaunch. Edits are limited to plain-text source files under `apps/{figcraft,photocraft}-web/` and `crates/*/src/` (up to 2 MB diff); `Cargo.toml`, `Cargo.lock`, `Trunk.toml`, and `build.rs` are blocked, and `<canvas id="figcraft_canvas">` / `<canvas id="photocraft_canvas">` must stay in `index.html`. On Intel and Apple silicon Macs, missing Git, Rust 1.100.0 (`wasm32-unknown-unknown`), Trunk, and exact `wasm-bindgen` binaries install locally inside the app profile after consent (up to 211 MB of downloads, about 5 GB for the checkout and Cargo cache). Other platforms reuse compatible tools on `PATH`. |
| Other packaged editors (CSS) | Other pinned web editors in [the editor catalog](../../agent-native/shell/artcraftCatalog.ts) without a source build manifest use [custom styles](../../apps/desktop/src/electron/EditorStyles.ts) (`mod.css`, up to 64 KiB local CSS). Pause restores normal appearance. Preview again after a version change.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Drawing tools and appearance | Get or remove a bundled canvas tool or theme preference. A recipe shares settings. These actions do not build code or count as source installs.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |

## Publish a community mod in the Store

Keep local changes private for as long as you like. Check the name, description and both screenshots in the Store listing, and open **Details** to check the code. **Submit for review** sends the code, listing and both screenshots to Store reviewers. The draft stays private after approval.

Choose **Publish on GitHub** to create a public repository using the account signed in to GitHub CLI. Only the reviewed package, listing, patch, images and accompanying metadata are included. The Store checks the files against the approved draft before listing the mod. If the connection drops after the upload, retry with the same account and unchanged draft.

Choose **View source on GitHub** to inspect the listed commit before downloading. Source availability lets you inspect a change. Review the patch before applying it.

## Contribute directly to the T3 catalog by pull request

Anyone can propose a mod. No team account, token or GitHub CLI is needed, and the app never publishes anything itself.

1. Make and keep a change, then choose **Share mod → Submit for review**.
2. Save the `.t3mod.json` file when the save dialog opens. Cancel to send nothing.
3. GitHub opens the upload page for [`BuilderIO/agent-native`](https://github.com/BuilderIO/agent-native) at `community-mods/t3/<base>`. Drop the saved file in and choose **Propose changes**. GitHub forks the repository under your own account and opens a pull request.

Open **App Store → T3 → Mods** before installing T3. A new public profile can browse Simple Sidebar and Inbox offline. Browser Element Picker appears on compatible hosts. Desktop includes these reviewed patches from the [public manifest](https://github.com/BuilderIO/agent-native/blob/49ec10287caa7ebaaea593bb4ee27a5d447a917e/community-mods/t3/manifest.json). Browsing makes no catalog request. Adding a mod opens an agent chat for T3, and the first build can require downloads, which the agent handles in the chat.

**Mod Store → Refresh T3 mods** replaces that snapshot with the current compatible listings, even when the new list is empty. Desktop reads the manifest and files anonymously from `raw.githubusercontent.com`, checks the listed sizes, Git blob IDs and mod format, and keeps the last successful page for offline use. The directory is owned by CODEOWNERS. Only changes reviewed and merged into `main` appear. Private and local catalogs stay separate.

Reviewers use the same checklist as below, on the exact pull request head:

- One new `community-mods/t3/<base>/*.t3mod.json` file and nothing else.
- Run the patch in an isolated profile with no personal accounts: read the whole diff, including new files, for secrets, network calls, unexpected data access and unrelated changes.
- Build the preview and check the changed screen, then Keep, relaunch and **Roll back**.
- Run `node community-mods/t3/build-manifest.ts` on the pull request branch and commit the updated `manifest.json` with it. Refresh lists only what the manifest names.
- Merge to accept. Close to reject. The contributor keeps their own file and fork.

Until `community-mods/t3/manifest.json` exists on `main`, Refresh says "The public mod catalog is not published yet." and Submit still saves the file.

[Source editions](../../apps/desktop/src/electron/SourceEditions.ts) fetch the pinned commit, limit edits to supported text under `apps/web/src`, install the filtered pnpm workspace with a frozen lockfile and lifecycle scripts disabled, and run `vp build --outDir <candidate>` in `apps/web`. Keep checks the reviewed source and build. Reapplying an exact patch on its base gives reproducible source. Builds can differ across environments.

A mod for a different base cannot be applied directly. A newer approved pin can replay the saved tree in a separate checkout using a three-way merge. A conflict or failed build leaves the working edition in place. Review any adaptation as a new change. [Replay tests](../../apps/desktop/src/electron/SourceEditions.test.ts) and [editor replay tests](../../apps/desktop/src/electron/EditorSourceEditions.test.ts) exercise both outcomes.

## Run a private rehearsal

For trusted QA profiles sharing a filesystem, use a dedicated local bare Git repository with a `main` commit. Everyone who can write this repository can change its contents. Use private pull requests when reviewers and authors need separate permissions.

```sh
export AGENT_NATIVE_MOD_CATALOG_GIT_DIR="/absolute/path/to/qa-mods.git"
git --git-dir="$AGENT_NATIVE_MOD_CATALOG_GIT_DIR" config agentnative.modCatalog true
# Optional, after informing participants
git --git-dir="$AGENT_NATIVE_MOD_CATALOG_GIT_DIR" config agentnative.modCounts true
```

Start each QA launcher with that environment. It uses this repository instead of GitHub. From the desktop source root with workspace dependencies installed and Node 24.2 or newer, run the [review command](../../apps/desktop/src/electron/ReviewCatalog.ts).

```sh
reviewer=apps/desktop/src/electron/ReviewCatalog.ts
node "$reviewer" list
node "$reviewer" show "$head" > candidate.t3mod.json
```

Set `head` to the full pending commit from the list before running show. Inspect the JSON and use **Advanced → Import** in the review profile to preview the candidate. Run either `node "$reviewer" reject "$head"` or `node "$reviewer" approve "$head"`. Approval verifies one regular file and its ID, adds only its reviewed bytes to current main and retires the pending ref atomically. Refresh on the recipient after approval.

`node "$reviewer" stats` reports cumulative distinct profiles per approved mod when counting is enabled.

- **download** counts a verified catalog page saved by Refresh. All compatible entries on that page download together, even if nobody clicks Get.
- **install** counts Keep after applying and previewing that exact catalog change in one session. An edited draft, discarded preview or failed save adds nothing. Reopening, repeating a refresh or reinstalling on that profile adds nothing. Rollback changes the active Installed badge without erasing history.

A random identifier stays in each local catalog cache. The repository receives a per-mod digest in Git refs, with no account names or prompts. Counts are best effort. A missing or unwritable repository can miss an event, and clearing a profile can create a new identity. These totals are unsuitable for prizes based on verified people.
