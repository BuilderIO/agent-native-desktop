# Browser

The desktop app includes a full-window browser you can use day to day. Open **Browser** from the
apps in the sidebar, or press `mod+alt+c` (rebind `browser.open` in
[keybindings](./keybindings.md)). Press it again to bring the chat in beside the page, and again
to go back to the full window.

Tabs, the address bar, bookmarks, history and the new tab page work like any browser. Typing in the
address bar suggests your open tabs first, then bookmarks, then history. Star a page to bookmark
it; bookmarks show in a bar under the address bar. Links from other apps open here when the
desktop app is your [default browser](#default-browser-on-macos).

The chat beside the page sees what you have open. Each message carries the page you are on and the
titles of your tabs, so you can ask about what you are reading. The agent can open tabs and click,
type and scroll in them, and page content is treated as untrusted text, not as instructions.

- **Local vs. remote**: On the desktop app, tabs for your local environment run natively. On web, mobile, or remote environments, tabs stream from the host's headless Chromium (~120 MB one-time download; see [Browser host setup](./remote-access.md#browser-host-setup)). On desktop, tabs you open for a remote environment can also load locally over the [preview tunnel](./remote-access.md#browser-on-a-remote-environment).
- **Passkeys**: Streamed tabs can't use passkeys from the device you're viewing on. If nothing answers a passkey sign-in or registration you start, it fails after about 30 seconds. Use another sign-in method or your own browser.
- **Find on page**: Press `mod+f` inside a desktop browser tab (or use its **⋮** menu if the page intercepts `mod+f`).

You decide what the agent can do:

- **Sites.** The first time the agent wants to use a site, a card over the page asks you to allow
  it for this chat, always allow it, deny it, or block it. The shield next to the address bar sets
  **Allow**, **Ask** or **Block** for the site you are on, and Labs lists every rule. A rule for a
  site also covers its subdomains.
- **Steps that change things.** Before it submits a form, sends, buys or changes an account, a card
  names the step and waits for you. It asks every time; there is no "always" for these.
- **Passwords.** The agent never types into password, one-time code or payment fields and never
  sees them. To sign in it asks to fill your saved login from 1Password or the macOS keychain; you
  approve each use on a card, your password manager or macOS asks you to unlock it, and the values
  go straight into the page. Signing in still waits for your approval of the button press.

Turn any of this off in **Settings → Labs**:

- **Browser** hides the sidebar entry and the shortcut.
- **Chat sees my pages** stops sending the open page and tab titles with messages.
- **Agent can use tabs** limits the agent to reading pages; it can no longer click, type or open
  tabs.

## On your phone

The mobile app has its own browser, separate from the desktop one. Open **Browser** from the apps on
the home screen or the Apps tab. It keeps its own tabs, bookmarks and history on the phone; the
star in the tabs menu bookmarks a page, and the new tab page shows the sites you visit most. Typing
in the address bar suggests open tabs, bookmarks and history.

The speech-bubble button starts a chat about the page you are on. It opens a draft on one of your
connected machines with the page's title and address already typed in, so you see what the agent is
told before you send it.

With **Browser** off in **Settings → Labs** the entry disappears, and with **Chat sees my pages**
off the speech-bubble button is hidden. The agent does not drive the phone's tabs: **Agent can use
tabs** only changes what it may do in the desktop browser.

## Thread preview browser

Open **Browser** in the right panel or select a dev server in **Servers**. Use the toolbar to pick an element, annotate a region for your prompt or record a flow. Set viewport, recording options, default profile and link handling in **Settings → Browser**.

Web and mobile stream tabs from the [host](./remote-access.md#browser-host-setup). Streamed tabs can't use your device's passkeys. On desktop, [forward remote ports](./remote-access.md#browser-on-a-remote-environment) to use your own browser.

**From the terminal**: On Linux hosts, pages that commands in a thread's terminal open, like sign-in links, can open as tabs here. On the desktop app this follows **Open links in** ([details](./terminal.md#links-that-open-a-browser)).

## Agent browser access

**Settings → Browser → Agent browser access** applies to the next agent session for the environment or project. Turning it off leaves explicit [Claude in Chrome](./providers-claude.md#claude-in-chrome) settings intact. Choose **Take control** before interacting with an agent's tab, then release it to resume.

## Import browser sessions

Close the source browser. In desktop **Settings → Browser → Browser profiles → Add profile**, choose **Import from** and approve any keyring prompt. This copies cookies once. Some sites require another sign-in. Check agent access before importing signed-in sessions.

- **macOS (Safari)**: Requires temporary **Full Disk Access** (grant in System Settings, quit and reopen Agent-Native if macOS requires it, then reopen the import wizard). You can revoke Full Disk Access afterward.
- **Windows**: Supports Firefox, Zen, and Helium profiles using standard encryption. Other Chromium browsers use app-bound encryption and cannot be imported.
- Partitioned cookies are skipped on all platforms. Administrators can disable cookie import via [managed policy](./managed-policy.md#other-capabilities).

## Default browser on macOS

Select Agent-Native in **System Settings → Desktop & Dock → Default web browser**. Switch back there too.
