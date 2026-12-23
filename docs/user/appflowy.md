# AppFlowy

AppFlowy is a free, open-source workspace for notes, documents and databases. In Apps & Mods you build it on this Mac and it opens separately, with its own local workspace. No account or server is needed, and your pages stay on this Mac. It is an unofficial listing and is not made or endorsed by AppFlowy.IO.

## Get and open

On an Apple silicon Mac with Xcode set up, choose **Get** in Apps & Mods. Agent Native downloads the pinned source and build tools into its own data folder, builds the app, checks its signature and opens your edition. Allow several GB of free space and time for the first build. You can cancel and retry. Your Mac's selected developer directory and shell settings stay unchanged.

Agent Native does not download or open the official AppFlowy app. It keeps its settings, including whether it uses an account and where its data lives, in one macOS preference list that every copy of it on this Mac shares. macOS offers no way to give a signed app a private one, and Agent Native never changes your preferences. If you have the official app in Applications, open it from there; Agent Native leaves it alone.

Your own edition opens with a private home folder, so its pages and databases live in Agent Native's data folder and your own AppFlowy data is never read. It asks for an account unless its saved settings say local, so Launch sets that one setting, only in the edition's own preferences and only when it has no value yet. If the edition already uses an account, Launch stops and leaves it alone.

An earlier version of Agent Native downloaded the official release into its own folder. That copy cannot be opened privately and is no longer used. The AppFlowy page offers **Remove old copy**, and Remove in Apps & Mods deletes it too. Neither touches your pages, your own AppFlowy or any preferences.

## Notion

Notion sync is not included. AppFlowy's own Notion zip import and cloud features need AppFlowy Cloud, which this local workspace does not use. To bring pages over, export them from Notion as Markdown and CSV, then use AppFlowy's Import to add the files.

## Ask an assistant about selected text

Choose **Get** on the **Ask an assistant about selected text** card in the Mods tab. If AppFlowy is already running, reopen it to connect the assistant. In that edition, select text in a page and press the assistant button in the toolbar. Choose a connected assistant, add an optional question and press Ask.

- Only the selected text (at most 6000 characters) and your question (at most 500) are sent, through your connected assistant.
- The assistant cannot see other pages, the sidebar or your workspace, and it cannot change a page. The reply is shown in the dialog. Copy reply and Insert below only act when you press them.
- The assistant button exists only in the AppFlowy you build here.

## Agent mentions

Get **Agent mentions** in the Mods tab and reopen AppFlowy. At the end of a paragraph, type “@Claude make this shorter” and press **Command + Return**. To comment on a passage, select it, press **Command + Return** and enter a comment such as “@ChatGPT what’s missing?” Check the text and assistant, then press **Ask**.

The reply appears alongside the passage. **Insert below** adds it as an ordinary paragraph you can undo. Uninstall Agent mentions and reopen AppFlowy to turn off the shortcut. Your notes and any replies you inserted stay in place.

## Export Markdown

Choose **Get** on **Export Markdown** in AppFlowy’s Mods tab. The first time, Desktop builds an edition with the exporter. Quit AppFlowy if it’s running and launch it again from Desktop.

- For a folder of notes, open the menu beside a page or space in the sidebar and choose **Export Markdown**. The export includes its subpages.
- For the whole workspace, choose **Settings > Manage data > Export Markdown**.

Pick a destination. Each export creates a new folder with a Markdown file for each document. A page with subpages has a matching folder next to its file. Headings, checklists, tables and code stay editable. Database contents, chats and attachment files are excluded.

To remove the actions, choose **Manage > Uninstall mod** and reopen AppFlowy. Your notes and the copies you exported stay where they are.

## Edit and roll back

Once the source is on this Mac you can edit the Dart files under `frontend/appflowy_flutter/lib/` with your own assistant, review the changes, build again, try it and keep or discard it.

**Roll back** returns to the edition you kept before the current one. If there is none, it removes the current one and puts the source back to the reviewed starting point, so there is nothing to launch until you build again. It does not roll back your pages, and it does not bring back the official app. The finished app is named "AppFlowy (modified)" and keeps its settings apart from the official one.

## Source

AppFlowy is licensed AGPL-3.0. The pinned upstream revision and the changes are in [the Agent-Native repository](https://github.com/BuilderIO/agent-native/tree/main/mods/appflowy). Editions are built on your Mac and are not redistributed.
