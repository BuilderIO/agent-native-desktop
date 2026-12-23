# Mailspring

Mailspring in Apps & Mods is an unofficial build of the open-source Mailspring mail client. It is not made, endorsed or supported by Mailspring's authors. Agent Native builds the pinned source on your Mac, so Get takes a few minutes and needs an internet connection once.

## Get, open and remove

- **Get** downloads Mailspring 1.26.2 and its sync engine at pinned revisions, checks both, applies one reviewed patch and builds on your Mac. The sync engine is the unmodified upstream binary. Agent Native checks its checksum and macOS signature before it opens.
- **Open** starts Mailspring in its own window with its own profile folder. Your mail stays in that folder on this Mac.
- **Remove** deletes the build and keeps your profile, so your accounts and mail come back when you Get it again.

## Signing in

IMAP and SMTP accounts work out of the box. Mailspring's own Google and Microsoft sign-in identities are removed from this build, so Gmail and Microsoft 365 sign-in are not available yet. Use an IMAP account, or another provider that offers IMAP.

## Keyboard palette

Turn the mod on in the app's Mods tab. Press Cmd+Shift+P in Mailspring to find a mail command by name, see its shortcut and run it, for example archive, reply, mark as read or go to Starred. Turn the mod off and reopen Mailspring to return to stock behavior.

## Read-only mail assistant

Close Mailspring, turn on **Read-only mail assistant** in Mods, then reopen Mailspring. Open a conversation or select up to 20 threads and ask your assistant to summarize them. Each request uses the current selection. Clear the selection and close the open conversation to share nothing.

The assistant cannot search the inbox, send, move or delete mail. Turn off the mod at any time to disconnect immediately. Closing Mailspring also stops access.

## Edit the source

**Show source** opens the checkout. Edit it and reopen Mailspring. **Revert my edits** restores the reviewed build.

## Source and license

Mailspring and its sync engine are licensed GPL-3.0. The pinned revisions, the patch and the keyboard mod are in [the Agent-Native repository](https://github.com/BuilderIO/agent-native/tree/main/mods/mailspring), with the license text. This build removes crash reporting and the in-app update feed. It never sends a test email when you add an account, and it does not add itself to your login items.
