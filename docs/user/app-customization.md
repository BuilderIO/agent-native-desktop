# Customize an app

Desktop setup starts with choosing your apps and an available coding agent. Pick a suggested customization or write your own. Your agent edits the app while you stay in setup; after the turn finishes, the desktop builds and applies the result to the live preview. Setup progress survives a restart. **Enter my workspace** finishes setup, and **Choose apps** in the sidebar opens it again.

You can also customize from a normal conversation: “Change the Mail app to combine multiple inboxes into one feed.” Explicit requests to change an app’s software open its source thread and apply the completed change automatically. Ordinary data requests, such as archiving emails, stay with the app’s normal tools. Agents can prepare any catalog app’s source through `t3_customize_app`.

For manual source work, open an app and choose **Customize** from its header or the command palette. Continue in that app’s worktree thread, then choose **Apply** after the turn finishes. The client builds once; using your version does not leave an app development server running. **Original / My version** switches presentations without changing your signed-in account. Failed builds retain the last applied version.

Use the thread’s diff, checkpoints, and revert controls to review or undo source changes, then Apply again. **Sync** merges updates from the configured source checkout against the recorded template baseline, preserving edits that do not conflict. Shared framework source stays at the fork’s base version; framework upgrades need a separate review. Resolve conflicts before applying.

This local desktop prototype needs an app-source checkout configured once; other apps reuse it. Web, mobile, and remote environments cannot activate local builds. Server actions, database schemas, and server framework changes require a separate runtime; client builds continue using the hosted app’s actions and authentication. Each template must support a client-only build, and its source must match the hosted API. A prepared source workspace alone does not establish compatibility.
