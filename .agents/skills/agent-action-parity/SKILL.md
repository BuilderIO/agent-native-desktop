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

Keep verified instant installs fast. For a local build, work requiring judgment, or the first failed automatic check, start an install turn in a normal chat. An empty conversation, a prefilled prompt or a Retry button does not complete the handoff. Respect Explore without AI, explicit cancellation and approvals. Never let an agent tool invocation recursively create an agent. Show actionable blockers in plain language, keep raw logs private and verify the installed result.

From the Store, start a new chat and open the app beside it when ready. From an open app, create a sibling chat while preserving the app and draft. For multiple mods, carry every selection into the job. Prepare independent work in parallel, combine overlapping changes against the current source, validate the combined result, and keep the last working version if validation fails.

## Regression prompts

- “Get openDAW.” Start from a clean profile without a Rust toolchain. Check the studio opens, makes sound where supported and survives a restart.
- “Install these three mods and keep my changes.” Choose two that edit the same file. Start a fourth action from another app. Verify each behavior and remove just one mod.
- “Update my T3 mods and rebuild my custom app from the latest upstream.” Verify revision, retained edits, saved build and exact launch target. Explain any version constraint.
- “Install Ghostty with the chat shortcut and pin it to my Dock.” Verify the actual shortcut and managed app identity. Test pinning twice in an isolated Dock fixture. Never change a user's Dock for QA.
