# Customize an app

In the desktop app, open Mail and choose **Customize** from its header or the command palette. This prototype asks for a local app-source checkout. It opens an ordinary project and worktree thread where your chosen coding provider can edit the app and its shared client framework.

Continue customizing in that same thread so its edits and checkpoints stay together. Choose **Apply** after the turn finishes to build and load your changes. The build runs once; using your version does not leave an app development server running. **Original / My version** switches presentations without changing your signed-in account. Your selection and source survive a restart, and a failed build retains the last applied version.

Use the thread's normal diff, checkpoints, and revert controls to review or undo source changes, then Apply again. **Sync** merges updates from the chosen source checkout against the recorded template baseline, preserving your edits where they do not conflict. Shared framework source remains at the fork’s base version; framework upgrades need a separate review. Resolve any conflicts in the project before applying.

This prototype runs in the desktop's local environment. Web, mobile, and remote environments cannot activate a local version. Source changes to server actions, database schemas, or server framework code need a separate runtime; the client build continues to use the hosted app's actions and authentication.
