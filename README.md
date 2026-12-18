# Agent-Native Desktop

**Apps that adapt to every person.**

Download free, open-source apps for your Mac. Sketch in Excalidraw, plan a budget in GridCraft, or write code in T3 Code. Install a mod someone else made, or ask an agent like Claude or Codex to change how an app works.

[**Download for macOS**](https://www.agent-native.com/download/) · [Browse the Store](https://www.agent-native.com/apps/?preview=store) · [Desktop guides](./docs/README.md)

Builder maintains Agent-Native Desktop as an unofficial fork of [T3 Code](https://github.com/pingdotgg/t3code). Thanks to Theo, Julius, and the T3 Code contributors for the agent runtime, conversation UI, and developer tools. This fork is unaffiliated with T3 Tools, Inc., which neither maintains nor endorses it.

## Try your first mod

1. On an Apple silicon Mac, open the [DMG](https://github.com/BuilderIO/agent-native-desktop-releases/releases/latest/download/Agent-Native-arm64.dmg), drag **Agent-Native** to **Applications**, and open it.
2. In **Store → Apps**, find **Excalidraw** and choose **Get**. Open it from **My Apps** and sketch a diagram.
3. Save your drawing. In **Store → Mods**, find **Code window** for Excalidraw and choose **Add**. When it’s ready, reopen your drawing and put an editable code snippet next to the diagram.

Browsing the Store and opening apps you already installed are free. **Get** and **Add** need a connected AI: they open one agent chat for that app, and nothing downloads or builds before that chat starts. The agent handles missing tools in the chat; the first build may still take several minutes. [Learn how to remove a mod or undo an install.](./docs/user/launcher-mods.md#add-reviewed-changes)

## Make an app your own

- **Check a scanned document.** In PdfCraft, use **Compare OCR** to compare the text embedded in a PDF with a fresh scan and choose which regions to replace.
- **Combine mods.** In T3 Code, add **Simple Sidebar** for a compact thread list and **Inbox** to see which conversations need your attention.
- **Ask for a change.** [Connect an agent](./docs/user/install.md#providers), open FigCraft, and choose **Mods → Make your own mod**. Try “Add a button that centers the selected shape on the canvas.” Review the diff, choose **Build preview**, and test the button. Choose **Keep** to use it next time.
- **Work with an agent.** Open a project, ask your agent to fix a bug, and [review the changes](./docs/user/source-control.md). In a [connected workspace](./docs/user/workspace-apps.md), open Calendar and ask “When do I have an hour free tomorrow?”

Source editing is in preview on Intel and Apple silicon Macs for supported editors, including FigCraft and PhotoCraft. The T3 Store app and its mods require Apple silicon.

![PhotoCraft’s Layers and Properties panels beside a poster as its background changes from blue to teal](https://raw.githubusercontent.com/BuilderIO/agent-native/3669e5286d67a94cefa5d28a41761948f432ff6c/.github/readme/photocraft.gif)

_Editing a poster with PhotoCraft’s built-in tools._

## Run Desktop from source

Install [Vite+](https://viteplus.dev/guide/), then run these commands from the repository root.

```sh
vp i --frozen-lockfile
vp run dev:desktop --no-seed
```

Use `vp run build:desktop` for a local build and `vp run check:changed` before opening a pull request. See the [development guide](./docs/operations/00_development.md), [architecture](./docs/internals/01_architecture.md), [contributing guide](./CONTRIBUTING.md), and [upstream sync notes](./docs/UPSTREAM-T3-SYNC.md).

To build your own app, start with the [Agent-Native framework](https://github.com/BuilderIO/agent-native).

## Privacy and licensing

Desktop sends usage metadata to Builder. Set `AGENT_NATIVE_TELEMETRY=0` before launch to opt out. See [what gets sent and how optional feedback works](./docs/user/telemetry.md).

The original [MIT license](./LICENSE) credits T3 Tools, Inc. Its [trademark policy](./TRADEMARK.md) covers the T3 name and artwork. Bundled components and artwork have their own [licenses and credits](./third-party-licenses.config.json).
