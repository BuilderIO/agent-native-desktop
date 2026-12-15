# AppFlowy source

AppFlowy is a free, open-source workspace app made by AppFlowy.IO. It is licensed under the GNU Affero
General Public License version 3 (the `LICENSE` file in this folder). Agent Native Desktop is not made,
endorsed or supported by AppFlowy.IO.

- Upstream: https://github.com/AppFlowy-IO/AppFlowy
- Pinned revision: `8fcee27d9bd93aad4ee0191d5d8d915d6a9a4e93` (0.15.3), the commit that built the signed release
- Changes: `001-agent-bridge.patch` and `002-macos-deployment-target.patch` in this folder

## Two ways to run it

1. **The official release.** Desktop downloads AppFlowy's own signed and notarized 0.15.3 DMG from the upstream
   GitHub release, checks its SHA-256 and Apple Developer ID, and runs it unmodified. Its source is the pinned
   revision above. Desktop does not redistribute it.
2. **Your own edition.** Desktop checks out the pinned revision on your Mac, applies both patches and
   builds it there with your Flutter, Rust and Xcode tools. The build never leaves your Mac. The patch and
   every edit you keep are your corresponding source, available under the same license to anyone who receives
   that build. The edition is renamed "AppFlowy (modified)" and uses its own bundle identifier.

## What the patch changes

It adds one toolbar button to the document editor, "Ask an assistant about the selected text", and a loopback
bridge that exists only when Desktop starts the edition with a per-launch token. The bridge carries the
selected text (at most 6000 characters), your question (at most 500) and the reply. It cannot read other
pages, list the workspace or edit a document. Insert below adds the reply only when you press it. The stock
app and the official release have none of this.

`002-macos-deployment-target.patch` only raises the macOS deployment target from 10.14 to 12.0 and builds for
Apple silicon (`arm64`), which current Xcode requires and the arm64 backend needs. No behavior changes. Roll back in Desktop returns to the official release.

## Notion

AppFlowy's Notion zip import and live sync need AppFlowy Cloud. They are not part of this local workspace.
Export from Notion as Markdown and CSV and import the files with AppFlowy's own importer.

This repository and its issue tracker are the contact for a source request.
