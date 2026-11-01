# Workspace extension surfaces

An authenticated host pushes a scoped inventory. Each app has an id, name and verified first-party marker, with either a `chromeSurface: { path, capabilities }` declaration or the earlier direct surface fields. Apps without a surface are hidden. Invalid declarations reject the push; a page cannot supply an inventory or elevate privileges.

Paths are relative to the authenticated authority. Credentials, foreign origins, traversal and encoded path separators are rejected. The only hosted surface capability in this version is `clipboard-write`. Frames are sandboxed with scripts, forms and same-origin storage; top navigation, popups and other capabilities are not granted. The local Clips recorder is a bundled extension module, not remotely loaded code.

UI identities include the connection authority, workspace, account epoch and app id. The sticky selection is scoped to that connection and epoch. Host disconnect, expiry or identity revocation removes the chat and app frames. New native connections and restarted workers require fresh nonce pairing and a current host-pushed inventory.
