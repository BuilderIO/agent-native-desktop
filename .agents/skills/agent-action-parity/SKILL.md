---
name: agent-action-parity
description: Use when changing Agent-Native app actions, chat tools, install flows or agent guidance. Verify that an ordinary request reaches the same service as the UI and produces the same durable result.
---

# Deliver an action through chat

1. Write the user's request without tool names. Identify the UI entry points, state owner, service, permission boundary, progress and observable result. Try the request in a fresh chat. Keep a failing example when it exposes a gap.
2. Route UI and agent through one service. Include the same options and restrictions, even for retry, cancel, undo and reopening. Check scope, ownership and authorization at execution. Keep the user's unsaved edits, current profile and other running jobs intact.
3. Keep discovery small. Follow the T3 tools in `apps/server/src/mcp/toolkits`. Give each capability a short searchable description using the words users say. Show the active app, edition, current work and available actions briefly. Load the matching schema or app tool details on demand. Verify the context budget and run the relevant model evals in `evals/README.md` when changing model-facing behavior.
4. Test the actual outcome. Check that a tool was found and called, that progress and failure are visible to the initiating chat, and that a cold reopen observes the intended result. Distinguish a queued job, a running job and a completed change. Verify declined approval, cancellation, a second concurrent action and a change of active tab. Record what was simulated.

## Installs

Keep browsing and opening installed apps available without AI. Route every app and mod install through a connected agent, whether requested by `Get`, `Add`, the command palette or plain language. Use one installation chat per app and environment. Only the matching agent tool call may start the fast installer. Never start downloads, checkouts, builds or registration before that call, or open a second chat from the tool.

If disconnected, keep the selections while **Connect AI** is open. Resume each pending item exactly once on connection. Dismissal cancels the request. A later connection must never revive it.

Show compact live progress even for quick installs. Queue same-app items visibly and let users cancel them individually. Keep other apps independent. Preserve drafts, focus and unsaved edits. Open the app beside its chat when ready if the user is still there. From an open app, preserve the current conversation and use a sibling chat for installation.

Have the agent resolve missing dependencies in chat and ask for sign-in or system consent only when needed. Avoid Retry prompts and error toasts for recoverable steps. Keep raw logs private. Combine overlapping mods against the current source and retain the last working edition if validation fails. Verify each result before counting it or offering **Use app**, **Edit app** or relevant mod actions. Never count cancelled items.

## Regression prompts

- “Get openDAW.” Start disconnected without a Rust toolchain. Dismiss **Connect AI** and check that connecting later starts no work. In a separate run, connect from the prompt and verify one install in one chat without a second click. Check the Studio opens, plays audio where supported and survives a restart.
- “Install these three mods and keep my changes.” Choose two that edit the same file. Queue them visibly for the same app and cancel one without stopping the other. Start a fourth action from another app and check it runs independently. Verify each behavior, the install count, and remove just one mod.
- “Update my T3 mods and rebuild my custom app from the latest upstream.” Verify revision, retained edits, saved build and exact launch target. Explain any version constraint.
- “Install Ghostty with the chat shortcut and pin it to my Dock.” Verify the actual shortcut and managed app identity. Test pinning twice in an isolated Dock fixture. Never change a user's Dock for QA.
