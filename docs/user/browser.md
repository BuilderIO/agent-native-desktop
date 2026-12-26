# Browser

The desktop app includes a full-window browser you can use day to day. Open **Browser** from the
apps in the sidebar, or press `mod+alt+c` (rebind `browser.open` in
[keybindings](./keybindings.md)). Press it again to bring the chat in beside the page, and again
to go back to the full window.

Tabs, the address bar, bookmarks, history and the new tab page work like any browser. Typing in the
address bar suggests your open tabs first, then bookmarks, then history. Star a page to bookmark
it; bookmarks show in a bar under the address bar. Links from other apps open here when the
desktop app is your [default browser](./default-browser.md).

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

To use your signed-in sessions from another browser, see [Import browser sessions](./browser-import.md).

## Thread preview browser

You and your agents can also open a built-in preview browser in a thread's right panel (or click a running dev server in **Servers**) to inspect local dev servers, pick elements, annotate UI issues, and record flows. Configure defaults in **Settings → Browser** (profiles, viewport/zoom/appearance, links/search, recording frame rate, **Agent browser access**, and **Auto-show floating preview**):

- Toggle **Settings → Browser → Agent browser access** (per environment or project override; takes effect when the next agent session starts). When it is off, T3 Code also stops turning on [Claude in Chrome](./providers-claude.md#claude-in-chrome) automatically. Your own Claude in Chrome settings, such as `--chrome`, still apply.
- **Floating preview**: By default, agent-opened tabs float over chat, and closing the right panel floats its browser tab (**Settings → Browser → Auto-show floating preview**). Turn this off to open agent tabs in the right panel instead and to close the panel without a float.
- **From the terminal**: On Linux hosts, pages that commands in a thread's terminal open, like sign-in links, can open as tabs here. On the desktop app this follows **Open links in** ([details](./terminal.md#links-that-open-a-browser)).
- **Take control**: Click **Take control** before interacting with an agent's tab, and release control when you want the agent to resume.
