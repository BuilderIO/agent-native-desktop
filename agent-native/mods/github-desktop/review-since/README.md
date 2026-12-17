# Review since last pass

Send only what changed since the assistant last received a review.

## Apply and adapt

Start with a disposable copy at the revision in `mod.json`. Apply the host rebrand first. The host applies its pinned agent bridge once before this patch. Keep the bridge while either Ask Agent or Review since last pass is enabled. Run git apply --check on changes.patch before applying it to the staged tree.

Change only reviewEnabled in app/src/lib/agent-native/bridge.ts. Keep askEnabled independent. Preserve the local repository checks and the per-recipient review baseline.

If context moved, locate the equivalent symbols at the new revision and compare them with changes.patch. Preserve unrelated edits and neighboring mods. Stop if the intent is ambiguous. Review and test the staged diff before replacing a working build.

## Verify and undo

Use a disposable repository and a local test recipient. Compare the first review with a second after editing one file. Check that the second includes just the new change. No real recipient is required. Disable this mod through the app, verify the original behavior and confirm other active mods survive. The overview image shows the base app.
