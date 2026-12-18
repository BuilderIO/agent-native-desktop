# Ghostty on macOS

Turn on a mod in the Ghostty Store listing, then open Ghostty from Agent Native.

## Toggle tabs

Visit two tabs in the same window. Press ⌘B to return to the last tab you used and press it again to switch back. This works while a command is running. ⌘9 still selects the rightmost tab and Control-Tab still advances one tab.

Allow Agent Native in macOS System Settings under Privacy & Security → Accessibility. Keep Agent Native open while using the shortcut. The helper checks for ⌘B only in the isolated Ghostty process and remembers tab buttons in memory. It does not read tab titles, terminal contents or the clipboard. Turning the mod off removes the shortcut immediately.

## Floating command overlay (Suggest commands and Fix errors)

Both shortcuts open a native translucent macOS floating overlay anchored over Ghostty, wired directly to the Claude or ChatGPT account already connected in Agent Native. No shell hooks, ZDOTDIR changes, or extra sign-in are required, so both shortcuts work in zsh, fish, bash, tmux, SSH sessions, and REPLs.

- **Suggest commands** (⌘I) opens the floating bar over Ghostty. Type what you want in plain language to stream a macOS shell command and a one-line explanation of its flags. Press Return to paste the command into Ghostty without running it, or press Esc to dismiss.
- **Fix errors** (⇧⌘I) attaches the highlighted terminal error as a compact context chip, streams a fix command right inside the overlay, and offers a one-click **Open in Agent Native** button when multi-file code edits are needed.

Allow Agent Native in macOS System Settings under Privacy & Security → Accessibility. Keep Agent Native open while using the shortcuts. Neither shortcut auto-runs a command, and stock Ghostty shortcuts (⌘K to clear the screen, ⌥⌘I for the inspector, and ⌘B for Toggle tabs) stay intact. Turning a mod off removes its shortcut immediately without touching your personal Ghostty config or shell startup files.
