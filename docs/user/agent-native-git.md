# GitHub Desktop (unofficial fork)

Agent Native Git is an unofficial fork of the open source [GitHub Desktop](https://github.com/desktop/desktop) (MIT). It is not made or endorsed by GitHub, and it uses its own name and icon.

The Store lists **GitHub Desktop** with an **Unofficial fork** badge. Choose **Get** to review the local build prompt. After the build, opening GitHub Desktop displays its repository view directly in the tab. **More options** opens the review controls. Close the tab before updating or removing the build.

The fork runs in a separate process named **Agent Native Git**. It sends its window frames over a private pipe and receives input from the tab. The fork uses its own executable icon. The Store icon identifies the upstream project. The base build has no agent bridge, agent menu or review progress controls. It keeps the branding and account changes described below.

## Optional review mods

In **Mods**, choose **Ask Agent**, **Review since last pass**, **Review progress**, or any combination. Review the source changes, build a preview and keep it to use the changes. To remove a mod, switch it off and repeat the review and build steps. Removing the last agent mod also removes the shared bridge.

### Ask Agent and Review since last pass

- Right-click a line number or hunk in a diff and choose **Ask Agent**. A private question box opens over the diff with the file, lines and exact revision (HEAD, branch and the file's object id, or the commit in History). Type your own question, and pick the agent from the list of connected local agents or type `@Claude` (or any listed name). Nothing is chosen for you, and if that agent is gone the question fails and says so instead of going to another one.
- **Cancel** withdraws a question that is still on its way. A question that already reached the agent cannot be unsent, but cancelling discards its reply, so no findings are saved. If the file changed after you selected the lines, the question is refused so it is never asked about stale text.
- Questions are delivered while the Agent Native window is open, even if the GitHub Desktop tab is not showing. With the window closed the question box says so and cannot send.
- **Review since last pass** sends only what changed in the working tree since the assistant last received a review, to the agent you pick in the tab. The first pass sends everything, and says so.
- Line findings appear as badges on the exact diff lines and in the GitHub Desktop tab, with the agent and the question they answer. They are stored on this computer. Nothing is posted to GitHub.
- The chat opened by Ask Agent or Review since last pass can read the full text of that one diff through a read-only tool, `agent_native_git_context`, which exists only in that chat. It returns the shared hunk or changes with their repository and revision, and nothing else from the repository. The share ends the moment you change repository, selection or revision (a new commit or checkout), edit the working tree of a Review since last pass or the hunk you shared, start another Ask Agent, close the GitHub Desktop tab, or after ten minutes. The tool then answers revoked. Other chats never see the tool. The Agents tab on the app's Store page says the same.

## How it is installed

Setup downloads one pinned upstream revision, applies only the branding and account patch in `agent-native/mods/github-desktop`, and builds the app on this Mac. It uses Node.js 22 or 24 if you have it, and otherwise downloads a checked copy of Node.js 22 (about 50 MB). It needs about 6 GB of free space and runs the project's install scripts, so it asks before starting. Agent Native does not redistribute a GitHub Desktop binary or the Git it bundles. Remove deletes the app and keeps your repositories.

## Edit its source

The Mods tab can set up an editable copy of the same pinned source on this Mac, with only the base patch applied. Earlier preview builds used a different source folder. Their edits remain there and are not imported automatically. Ask your assistant to change files under `app/src/ui/`, `app/styles/` or `app/src/lib/review-progress/` in that folder. Anything else, including the main process, build scripts and package files, is refused.

1. **Review changes** shows the exact diff. **Build preview** builds only the diff you reviewed, with the project's install scripts, and takes a few minutes the first time.
2. **Try preview** opens the build with its own empty settings and no repositories, so it never shares data with, or hands off to, the app you use. Add a throwaway folder to try it.
3. **Keep** makes it the build Launch opens, after you quit the running app. **Discard** drops unkept edits. **Roll back** returns to the previous build, then to the Store build.

### Review progress

An optional, separately reviewed mod. Turn it on in the Mods tab and it shows up as a diff to build like any edit. It adds a row above the changed files with the count, **Mark** (or **Unmark**) and **Next** (the next file that is not reviewed), and a check beside each reviewed file. A file goes back to unreviewed, with a dot, as soon as its change differs from what you reviewed, whoever edited it. Marks are stored in the app, never in the repository, and nothing is written to it.

## What is turned off

The fork works with the repositories on this Mac. It has no GitHub account sign-in, no update check, no usage reporting and no URL schemes, and it never receives GitHub's developer credentials. Pushes and pulls use your own Git credentials.

## Known gaps

- Apple silicon only.
- Older builds need a rebuild for tab support. Earlier custom editions remain on disk in the previous source folder (source-v2). Reapply any mods or edits you want in the new checkout.
- Questions longer than the assistant route allows are shortened in the diff text only, and the prompt says so.
- Welcome artwork and the Windows icon still show upstream imagery.
