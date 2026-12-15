# AppFlowy

AppFlowy is a free, open-source workspace for notes, documents and databases. In the Store it opens separately, with its own local workspace. No account or server is needed, and your pages stay on this Mac. It is an unofficial listing and is not made or endorsed by AppFlowy.IO.

## Install and open

**Get** downloads AppFlowy's own signed 0.15.3 release, checks its checksum and Apple signature, and keeps it inside Agent Native. A copy you already have in Applications is used instead, after the same signature check.

The official release keeps its settings, including whether it uses an account and where its data lives, in one macOS preference list that every copy of it shares. macOS offers no way to give a signed app a private one, and Agent Native never changes your preferences. So **Open** does not start the official release. If you have it in Applications, open it from there, or set up your own edition (below), which has its own settings.

An edition opens with a private home folder, so its pages and databases live in Agent Native's data folder and your own AppFlowy data is never read. It asks for an account unless its saved settings say local, so Open sets that one setting, only in the edition's own preferences and only when it has no value yet. If the edition already uses an account, Open stops and leaves it alone.

Removing AppFlowy deletes the app and its wiring. Your pages stay in the private folder, and no preferences are changed or deleted.

## Notion

Notion sync is not included. AppFlowy's own Notion zip import and cloud features need AppFlowy Cloud, which this local workspace does not use. To bring pages over, export them from Notion as Markdown and CSV, then use AppFlowy's Import to add the files.

## Ask an assistant about selected text

Turn on **Ask an assistant about selected text** in the Mods tab, then build and keep your own edition (below). In that edition, select text in a page and press the assistant button in the toolbar. Choose a connected assistant, add an optional question and press Ask.

- Only the selected text (at most 6000 characters) and your question (at most 500) are sent, through your connected assistant.
- The assistant cannot see other pages, the sidebar or your workspace, and it cannot change a page. The reply is shown in the dialog. Copy reply and Insert below only act when you press them.
- The official release has no assistant button.

## Your own edition

**Set up source editing** fetches AppFlowy's source at the exact commit that built the release and applies the reviewed assistant change. You can edit the Dart files under `frontend/appflowy_flutter/lib/` with your own assistant, review the changes, build a preview, try it and keep or discard it. **Roll back** returns to the official release.

Building needs Xcode, CocoaPods, Flutter 3.27.4, Rust, cargo-make and duckscript on this Mac. Agent Native downloads none of them, and Mods lists the ones missing. A build takes a long time and several GB of disk space. The finished app is named "AppFlowy (modified)" and keeps its settings apart from the official one.

## Source

AppFlowy is licensed AGPL-3.0. The pinned upstream revision and the change are in `agent-native/mods/appflowy` of this repository. Editions are built on your Mac and are not redistributed.
