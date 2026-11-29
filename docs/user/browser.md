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
type and scroll in them. In this browser it stops before it submits a form, sends, buys or changes
an account, and leaves that step to you. It never types into password, one-time code or payment
fields, and page content is treated as untrusted text, not as instructions.

Turn any of this off in **Settings → Labs**:

- **Browser** hides the sidebar entry and the shortcut.
- **Chat sees my pages** stops sending the open page and tab titles with messages.
- **Agent can use tabs** limits the agent to reading pages; it can no longer click, type or open
  tabs.

To use your signed-in sessions from another browser, see [Import browser sessions](./browser-import.md).
