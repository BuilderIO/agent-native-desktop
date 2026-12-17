# Ask Agent

Ask a connected agent about a line or hunk in a diff.

## Apply and adapt

Start with a disposable copy at the revision in `mod.json`. Apply the host rebrand first. The host applies its pinned agent bridge once before this patch. Keep the bridge while either Ask Agent or Review since last pass is enabled. Run git apply --check on changes.patch before applying it to the staged tree.

Change only askEnabled in app/src/lib/agent-native/bridge.ts. Keep reviewEnabled independent and preserve the checks for a selected line or hunk and a connected recipient.

If context moved, locate the equivalent symbols at the new revision and compare them with changes.patch. Preserve unrelated edits and neighboring mods. Stop if the intent is ambiguous. Review and test the staged diff before replacing a working build.

## Verify and undo

Select a line in a disposable diff. Check that Ask Agent offers the intended selection for review. A missing selection must leave the action unavailable. Do not send a real request during validation. Disable this mod through the app, verify the original behavior and confirm other active mods survive. The overview image shows the base app.
