# Agent Native Git (preview)

Agent Native Git is an unofficial fork of the open source [GitHub Desktop](https://github.com/desktop/desktop) (MIT). It is not made or endorsed by GitHub, and GitHub's names and logos are not used.

## What you get

- Right-click a line number or hunk in a diff and choose **Ask Agent**. The connected assistant (Claude when available) receives the repository, branch, commit, file, line range and hunk text, and answers in the Agents tab.
- **Review since last pass** sends only what changed in the working tree since the assistant last received a review. The first pass sends everything, and says so.
- The chat opened by Ask Agent or Review since last pass can read the full text of that one diff through a read-only tool, `agent_native_git_context`, which exists only in that chat. It returns the shared hunk or changes with their repository and revision, and nothing else from the repository. The share ends the moment you change repository, selection or revision (a new commit or checkout), start another Ask Agent, close the Agent Native Git tab, or after ten minutes. The tool then answers revoked. Other chats never see the tool. The Agents tab on the app's Store page says the same.
- Line findings appear as badges on the exact diff lines and in the Agent Native Git tab. They are stored on this computer. Nothing is posted to GitHub.

## How it is installed

Setup downloads one pinned upstream revision, applies the reviewed patches in `agent-native/mods/github-desktop`, and builds the app on this Mac. It needs Node.js 22 or newer, about 6 GB of free space, and runs the project's install scripts, so it asks before starting. Agent Native does not redistribute a GitHub Desktop binary or the Git it bundles. Remove deletes the app and keeps your repositories.

## What is turned off

The fork has no GitHub sign-in, no update check, no usage reporting and no URL schemes. It never receives GitHub's developer credentials.

## Known gaps

- Apple silicon only, and the preview flag must be on.
- Ask Agent sends a fixed review prompt. There is no custom question box yet.
- A Review since last pass share notices a new commit or checkout, but not edits to the working tree after it was sent. It stays the diff you sent.
- Welcome artwork and the Windows icon still show upstream imagery.
