# Ghostty handoff

Ghostty sends escape sequences to the foreground program. These shortcuts require an interactive shell prompt with the managed bindings loaded. The zsh hook restores the original startup directory before loading the user's shell configuration. It installs the widgets at the first prompt so the user's keymap has already loaded.

Ghostty 1.4's chained `write_selection_file:paste` action writes the selected text to a temporary file and pastes its path without a newline. The zsh widget reads that path separately from the command buffer. The helper accepts only a Ghostty selection file in the temporary directory. The command palette emits a single action, so it asks for a description instead. Neither path reads scrollback or the clipboard.

Terminal text is untrusted. The helper strips control characters and redacts recognizable secrets before review. Redaction is best effort. Only an explicit confirmation creates a private, short-lived file in the isolated profile. The desktop link contains only its random ID. The host claims the file atomically before reading it, requires the review and no-execution flags, and repeats sanitization. The renderer uses the existing linked-prompt flow, including its protection for an existing unsent message. Sending remains a separate user action.
