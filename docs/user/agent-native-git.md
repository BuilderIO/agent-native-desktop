# Agent Native Git (preview)

Agent Native Git is an unofficial fork of the open source [GitHub Desktop](https://github.com/desktop/desktop) (MIT). It is not made or endorsed by GitHub, and GitHub's names and logos are not used.

## What you get

- Right-click a line number or hunk in a diff and choose **Ask Agent**. A private question box opens over the diff with the file, lines and exact revision (HEAD, branch and the file's object id, or the commit in History). Type your own question, and pick the agent from the list of connected local agents or type `@Claude` (or any listed name). Nothing is chosen for you, and if that agent is gone the question fails and says so instead of going to another one.
- **Cancel** withdraws a question that is still on its way. A question that already reached the agent cannot be unsent, but cancelling discards its reply, so no findings are saved. If the file changed after you selected the lines, the question is refused so it is never asked about stale text.
- Questions are delivered while the Agent Native window is open, even if the Agent Native Git tab is not showing. With the window closed the question box says so and cannot send.
- **Review since last pass** sends only what changed in the working tree since the assistant last received a review, to the agent you pick in the tab. The first pass sends everything, and says so.
- Line findings appear as badges on the exact diff lines and in the Agent Native Git tab, with the agent and the question they answer. They are stored on this computer. Nothing is posted to GitHub.

## How it is installed

Setup downloads one pinned upstream revision, applies the reviewed patches in `agent-native/mods/github-desktop`, and builds the app on this Mac. It needs Node.js 22 or newer, about 6 GB of free space, and runs the project's install scripts, so it asks before starting. Agent Native does not redistribute a GitHub Desktop binary or the Git it bundles. Remove deletes the app and keeps your repositories.

## What is turned off

The fork has no GitHub sign-in, no update check, no usage reporting and no URL schemes. It never receives GitHub's developer credentials.

## Known gaps

- Apple silicon only, and the preview flag must be on.
- A build made before this question box existed is marked outdated and must be set up again.
- Questions longer than the assistant route allows are shortened in the diff text only, and the prompt says so.
- Welcome artwork and the Windows icon still show upstream imagery.
