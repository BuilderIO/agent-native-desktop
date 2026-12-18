# Ghostty on macOS

Turn on a mod in the Ghostty Store listing, then open Ghostty from Agent Native.

## Toggle tabs

Visit two tabs in the same window. Press ⌘B to return to the last tab you used and press it again to switch back. This works while a command is running. ⌘9 still selects the rightmost tab and Control-Tab still advances one tab.

Allow Agent Native in macOS System Settings under Privacy & Security → Accessibility. Keep Agent Native open while using the shortcut. The helper checks for ⌘B only in the isolated Ghostty process and remembers tab buttons in memory. It does not read tab titles, terminal contents or the clipboard. Turning the mod off removes the shortcut immediately.

## Ask Agent Native

Both shortcuts work at a zsh prompt in Ghostty 1.4.0.

- **Suggest commands** (⌘I) asks for a shell command and an explanation of its flags. Type a goal at the prompt and press ⌘I instead of Return, or press ⌘I on an empty line to enter your goal.
- **Fix errors** (⇧⌘I) uses the highlighted diagnostic and the last nonzero exit status when available. Without a selection, or from the command palette, you can describe the error yourself.

Check the context shown in Ghostty. Press Return to cancel, or type `y` and press Return to open an editable message in Agent Native. You decide whether to send it. Neither shortcut runs a command. ⌘K still clears the screen and ⌥⌘I still opens the inspector.

The integration uses Ghostty's existing keybindings and shell integration. Turn the mods off and reopen Ghostty to remove them. Personal overrides in the isolated profile's `user.ghostty` load last. The mods leave the system Ghostty configuration and shell startup files untouched.
