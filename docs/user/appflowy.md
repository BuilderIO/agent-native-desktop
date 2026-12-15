# AppFlowy

AppFlowy is a free, open-source workspace for notes, documents and databases. In the Store you build it on this Mac and it opens separately, with its own local workspace. No account or server is needed, and your pages stay on this Mac. It is an unofficial listing and is not made or endorsed by AppFlowy.IO.

## Set up and open

AppFlowy is built on your Mac from its open source, so it can have its own settings and workspace. **Set up AppFlowy** in the Store opens its page, which walks through four steps:

1. **Install the build tools.** You need Xcode, Flutter 3.27.4 (exactly that version), Rust, cargo-make, duckscript and CocoaPods. Agent Native downloads none of them and lists the ones this Mac is missing, with how to get each. Press **Check again** after installing.
2. **Get the source.** Downloads about 90 MB from AppFlowy's GitHub at the exact commit that built 0.15.3 and applies the reviewed change. You are asked before anything downloads.
3. **Build AppFlowy.** You do not need to edit anything. The build takes a long time and several GB of disk space.
4. **Try the new build, then keep it.** Keep makes it the AppFlowy that **Launch** opens. Discard throws the build away.

Agent Native does not download or open the official AppFlowy app. It keeps its settings, including whether it uses an account and where its data lives, in one macOS preference list that every copy of it on this Mac shares. macOS offers no way to give a signed app a private one, and Agent Native never changes your preferences. If you have the official app in Applications, open it from there; Agent Native leaves it alone.

Your own edition opens with a private home folder, so its pages and databases live in Agent Native's data folder and your own AppFlowy data is never read. It asks for an account unless its saved settings say local, so Launch sets that one setting, only in the edition's own preferences and only when it has no value yet. If the edition already uses an account, Launch stops and leaves it alone.

An earlier version of Agent Native downloaded the official release into its own folder. That copy cannot be opened privately and is no longer used. The AppFlowy page offers **Remove old copy**, and Remove in the Store deletes it too. Neither touches your pages, your own AppFlowy or any preferences.

## Notion

Notion sync is not included. AppFlowy's own Notion zip import and cloud features need AppFlowy Cloud, which this local workspace does not use. To bring pages over, export them from Notion as Markdown and CSV, then use AppFlowy's Import to add the files.

## Ask an assistant about selected text

Turn on **Ask an assistant about selected text** in the Mods tab, then build and keep your own AppFlowy (see Set up and open). In that edition, select text in a page and press the assistant button in the toolbar. Choose a connected assistant, add an optional question and press Ask.

- Only the selected text (at most 6000 characters) and your question (at most 500) are sent, through your connected assistant.
- The assistant cannot see other pages, the sidebar or your workspace, and it cannot change a page. The reply is shown in the dialog. Copy reply and Insert below only act when you press them.
- The assistant button exists only in the AppFlowy you build here.

## Edit and roll back

Once the source is on this Mac you can edit the Dart files under `frontend/appflowy_flutter/lib/` with your own assistant, review the changes, build again, try it and keep or discard it.

**Roll back** returns to the edition you kept before the current one. If there is none, it removes the current one and puts the source back to the reviewed starting point, so there is nothing to launch until you build again. It does not roll back your pages, and it does not bring back the official app. The finished app is named "AppFlowy (modified)" and keeps its settings apart from the official one.

## Source

AppFlowy is licensed AGPL-3.0. The pinned upstream revision and the change are in `agent-native/mods/appflowy` of this repository. Editions are built on your Mac and are not redistributed.
