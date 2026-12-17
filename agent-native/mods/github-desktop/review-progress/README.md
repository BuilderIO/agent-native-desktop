# Review progress

Mark changed files reviewed, jump to the next unreviewed one, and see a file go back to unreviewed when it changes again.

## Apply and adapt

Start with a disposable copy at the revision in `mod.json`. Apply the host rebrand first. The change is independent of the bridge. Run git apply --check on changes.patch before applying it to the staged tree.

Keep per-file marks local to the changes list. marks.ts stores review state and signature.ts ties it to the reviewed changes. The changed-file and filter-changes-list views consume that state. Preserve keyboard navigation, the progress bar and styles when rebasing the UI.

If context moved, locate the equivalent symbols at the new revision and compare them with changes.patch. Preserve unrelated edits and neighboring mods. Stop if the intent is ambiguous. Review and test the staged diff before replacing a working build.

## Verify and undo

Mark a file reviewed and jump to the next unreviewed file. Edit the first file, verify it returns to the queue, then restore its original contents. Check app/test/unit/review-progress-test.ts. No agent connection is required. Disable this mod through the app, verify the original behavior and confirm other active mods survive. The overview image shows the base app.
