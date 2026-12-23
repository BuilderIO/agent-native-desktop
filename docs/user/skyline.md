# Skyline

Skyline is an unofficial Telegram client in Apps & Mods. It is a modified copy of Telegram Web A and is not made, endorsed or supported by Telegram. It uses its own name and icon, and it leaves Telegram's sponsored messages in place.

Skyline appears in Apps & Mods as a listing without Get or Open until a release is published with its own Telegram API identity. Until then it cannot be installed, opened or edited. Skyline never uses Telegram's own apps' identity.

## Ask Claude privately

When Claude is connected in Settings, a Claude button appears beside the message box. It opens a panel in place of the box. You can also type `@cl` in the message box and choose "Claude, Private, not sent to this chat" at the end of the list. The panel answers only what you type into it.

- It has no access to your chats, drafts, contacts, files or the open page, and it cannot share Skyline's screen.
- Nothing is sent to the chat, saved as a draft or shown as typing. Replies stay in the panel and are never posted for you.
- Only what you type in the panel goes to Claude, through your connected Claude, and each request stands alone. Claude has no tools or connectors for it, remembers nothing between requests, and no chat is created in Agent-Native. If Claude cannot be isolated this way, the panel says it is unavailable instead of falling back to anything else. Leaving the chat or closing the panel clears what the panel shows.
- Choosing Claude from the `@` list opens the panel and removes the `@` text. Real mentions in that list work as before, and `@Claude` typed into the normal message box is ordinary Telegram text that mentions whoever has that username.

Desktop only. Mobile and remote windows do not offer Skyline.

## Edit Skyline's source

After the release, Mods can edit Skyline's source in `src/` and rebuild it on your computer. Rolling back returns to the original download. A rebuild needs Node.js 24.15 or newer and Skyline's own Telegram API identity. Without that identity, Mods says it cannot edit Skyline yet and changes nothing.

Skyline refuses any change to code that mentions sponsored messages, because Telegram requires them to stay visible. It also refuses a build that contains a Telegram logo.

## Source

Skyline is licensed GPL-3.0. The pinned upstream revision, the patches and the build script are in [the Agent-Native repository](https://github.com/BuilderIO/agent-native/tree/main/mods/telegram), and every download, including your rebuilds, carries a copy.
