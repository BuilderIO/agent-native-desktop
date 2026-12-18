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

Browsing the Store and opening an already installed app stay free and need no AI. `Get` (and `Add` for mods) requires a connected AI and opens exactly one agent chat per app and environment before any install side effect. No download, checkout, build, or install count starts before that chat. The fast installer is a tool the agent calls; never run it on its own before the agent, and never let a tool call recursively create another chat. Reuse that one chat for every selection for the same app in the same environment.

If no AI is connected, **Connect AI** keeps the current selections. Dismissing it does nothing and starts nothing. After a successful connection, resume the pending `Get` once with the same selections. Never resume it twice, and never after dismissal.

The agent handles recoverable steps in chat, including missing tools and dependencies. Ask for real consent only when a step needs it. Cancelling stops with no install side effects and no install counted. Items for the same app queue visibly in that chat and can be cancelled one at a time. Items for other apps run independently. Preserve unsaved drafts, the open app, focus, and other running jobs.

Show compact live progress in the chat even when an install finishes quickly. Handle recoverable problems in the chat; do not surface a Retry button, error toast, or dead end for them. Verify the actual result - the app or mod opens and works - before reporting success or counting the install. Keep raw logs private and show blockers in plain language.

The same rules apply from chat. A plain request such as "Get openDAW" or "Install these three mods" reaches the same chat, service, and result as the UI `Get` or `Add`. An empty conversation or a prefilled prompt alone does not complete the handoff.

From the Store, start the chat and open the app beside it when ready. From an open app, create a sibling chat while preserving the app and draft. For multiple mods, carry every selection into the one job for that app. Prepare independent work in parallel, combine overlapping changes against the current source, validate the combined result, and keep the last working version if validation fails.

## Regression prompts

- “Get openDAW.” Start from a clean profile without a Rust toolchain and with no AI connected. Dismiss **Connect AI**: selections stay and nothing downloads or builds. Connect AI: the same `Get` resumes once in one chat, the agent handles the missing toolchain in chat, and no second chat opens. Check the studio opens, makes sound where supported and survives a restart. Repeat and cancel in the chat: no download, build, or install count.
- “Install these three mods and keep my changes.” Choose two that edit the same file. Queue them visibly for the same app and cancel one without stopping the other. Start a fourth action from another app and check it runs independently. Verify each behavior, the install count, and remove just one mod.
- “Update my T3 mods and rebuild my custom app from the latest upstream.” Verify revision, retained edits, saved build and exact launch target. Explain any version constraint.
- “Install Ghostty with the chat shortcut and pin it to my Dock.” Verify the actual shortcut and managed app identity. Test pinning twice in an isolated Dock fixture. Never change a user's Dock for QA.
