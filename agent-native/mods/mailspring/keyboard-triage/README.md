# Keyboard palette

Press `Cmd+Shift+P` in Mailspring to open a filterable modal listing existing Mailspring mail and navigation commands, then run the selected action from the keyboard. Turning the mod off removes the plugin folder from the managed Mailspring profile and returns to stock Mailspring behavior on next launch.

## Where to find it and how to verify

1. Turn on **Keyboard palette** in Agent Native for Mailspring, then launch (or restart) Mailspring.
2. Focus a mailbox window and press `Cmd+Shift+P` (`mod+shift+p`).
3. Type a partial query such as `arch` to filter commands (Archive, Archive and open next, Archive and open previous, Search mail).
4. Use `ArrowUp` / `ArrowDown` and press `Enter` to close the modal and dispatch the command, or press `Escape` to dismiss without acting.
5. Turn the mod off in Agent Native and relaunch Mailspring. Confirm `Cmd+Shift+P` no longer opens the palette and `profile/packages/keyboard-triage` is absent.

## Affected files and symbols

`changes.patch` is an additive Mailspring plugin tree materialized into `<profile>/packages/keyboard-triage/` only while enabled:

- `package.json`: Mailspring plugin manifest (`name: "keyboard-triage"`, `main: "./lib/main"`, `engines.mailspring: "*"`, GPL-3.0).
- `keymaps/keyboard-triage.json`: binds `keyboard-triage:toggle` to `mod+shift+p`.
- `lib/main.js`: exports `activate()` and `deactivate()`. Registers `keyboard-triage:toggle` on `document.body` via `AppEnv.commands.add`, opens the modal via `Actions.openModal`, and dispatches selected commands via `Actions.composeNewBlankDraft()` (for `keyboard-triage:compose`) or a bubbling `CustomEvent` on `document.activeElement || document.body`.
- `lib/commands.js`: exports `COMMANDS` (21 built-in Mailspring command descriptors with label, command id, and shortcut hint) and `filterCommands(query)` (case-insensitive multi-word substring filter).
- `lib/palette.js`: exports `KeyboardTriagePalette` React component (`role="dialog"`, `role="listbox"`, `role="option"`), handling keyboard navigation (`ArrowDown`, `ArrowUp`, `Enter`, `Escape`) and mouse hover/click selection.
- `styles/keyboard-triage.less`: modal layout and fixed light-surface colors (`.keyboard-triage`, `.keyboard-triage-input`, `.keyboard-triage-list`, `.keyboard-triage-row`, `.keyboard-triage-empty`), because Mailspring modals ignore active themes.

## Invariants and interactions

- Additive extension only: never edits Mailspring's source tree (`001-standalone.patch` stays separate and managed by `MailspringApp.ts`).
- Read-only dispatch wrapper: every entry dispatches an existing Mailspring command and adds no network calls, mail sync logic, or MCP permissions.
- Isolated profile storage: `MailspringApp.ts` validates this package via `readModPackage`, verifies the pinned commit base (`4de23b01338843c07615238d12de1931ff54680c`) and package digest, materializes `changes.patch` in an isolated staging directory, and promotes it into `<profile>/packages/keyboard-triage`.
- Compatible with Mailspring's separate Local agents toggle (`agentsEnabled` in Desktop state); toggling Keyboard palette never alters `config.json` MCP settings or user mail data.

## Adapting to upstream or local changes

If a future Mailspring release renames a command event (for example `core:*` or `navigation:*`), `Actions.openModal`, `Actions.closeModal`, `Actions.composeNewBlankDraft`, or `AppEnv.commands.add`, inspect upstream `app/src/flux/actions.ts`, `app/src/command-registry.ts`, and `app/keymaps/` at the new pinned commit. Update the matching command ids or modal hooks inside `changes.patch`, bump `version` and `base` in `mod.json`, and update the pinned digest in `apps/desktop/src/electron/MailspringApp.ts`. Keep unrelated plugin commands and keymap bindings intact.

## Tests, failure cases and Undo

- Automated checks live in `apps/desktop/src/electron/MailspringApp.test.ts` (package validation via `readModPackage`, digest verification, additive materialization into `profile/packages/keyboard-triage`, symlink boundary enforcement, tamper rejection, missing package rejection, and toggle on/off).
- Failure cases: if the package is missing, fails `readModPackage` validation, targets a mismatched base commit, or fails the pinned digest check, `MailspringApp.ts` refuses to enable the mod and leaves any existing installed tree untouched. Symlinks escaping the managed Mailspring directory are refused before deletion.
- Undo: disable **Keyboard palette** (`setMod(false)`) to remove `<profile>/packages/keyboard-triage`. If Mailspring is running, `status().restartNeeded` becomes `true` until Mailspring is restarted; user accounts, mail database, and local source edits remain untouched.
