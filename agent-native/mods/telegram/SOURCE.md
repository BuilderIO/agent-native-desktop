# Skyline source

Skyline is an unofficial client for the Telegram network. It is not made, endorsed or supported by Telegram.

It is a modified copy of [Telegram Web A](https://github.com/Ajaxy/telegram-tt), licensed under the
GNU General Public License version 3 (the `LICENSE` file in this folder and in every Skyline download).

## Rebuild from source

Use the [Skyline source directory](https://github.com/BuilderIO/agent-native-desktop/tree/main/agent-native/mods/telegram)
in the Agent-Native Desktop checkout that matches your download. The build requires Node.js 24 or newer
and a Telegram API identity registered by the person or organization shipping the build.

1. Compare both patches in the checkout with the copies in the download’s `source-patches/` directory.
   `001-private-agents.patch` adds the private agent panel and `002-branding.patch` changes the branding.
2. From the checkout’s `agent-native/mods/telegram/` directory, follow the credential instructions in
   `build.sh` and run it with a new, empty output directory. The script replaces that directory.
3. The script fetches [Telegram Web A](https://github.com/Ajaxy/telegram-tt) at revision
   `37a8b9bbb9e62ca712076eb5a40799ebfd5405e9` (13.0.6), applies both patches, copies the artwork
   from `brand/` and builds Skyline. The download includes the GPL, this guide and the patches.

Use the [Desktop issue tracker](https://github.com/BuilderIO/agent-native-desktop/issues) for source requests.

## Telegram API terms

Skyline follows https://core.telegram.org/api/terms. The sponsored message surfaces in the chat list, the
search results, the message list and the bot ad pane are unchanged. No patch in this folder touches them, and
`SkylineSource.test.ts` fails if one does. Skyline shows no Telegram logo.

## What the private Claude panel sees

Only text typed into its own box. It has no access to chats, drafts, contacts, files, the open page or its
screen, and it never posts into Telegram.
