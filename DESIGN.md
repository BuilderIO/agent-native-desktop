# Design

## Open question

Should the `agent-native-app-close-blocked` event carry a reason (unsafe-to-preserve, actual unsaved state, or timeout)? The shell receives only `{guestId}`, so it cannot tell them apart. Until a typed reason exists, the shell uses a neutral message that does not tell the user to save.
