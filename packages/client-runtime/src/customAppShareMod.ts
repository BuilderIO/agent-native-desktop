/** The request a custom app's Share as mod menu item starts a new thread with. */
export const customAppShareModPrompt = (appName: string, appId: string) =>
  [
    `Package my customizations in ${appName} (${appId}) as a reusable curated mod recipe for Labs.`,
    `1. Call custom_app_share_mod for ${appId}. It returns a share worktree (path) on a new branch from Labs main, and my custom worktree (sourcePath). If it is refused with capability_denied, tell me Share as mod needs this thread on Full access with Plan mode off, and stop.`,
    `2. Run \`git status --porcelain\` in sourcePath. If it lists files, stop and ask me to publish those edits first: the recipe only covers published changes.`,
    `3. Read \`git diff origin/main...HEAD\` in sourcePath.`,
    `4. In path, write \`mods/<slug>/mod.json\` and \`mods/<slug>/MOD.md\` in the format of the existing mods/*: mod.json has id, name, tagline, app (${appId}), author {name, github}, a semver version and previewKind "board" or "editor"; MOD.md has a title and Goal, Behavior & UX, Constraints / Keep Base Intact and Verification sections, says to commit with a \`Mod: <slug>@<sha>\` trailer, and describes the change without patch hunks or secrets.`,
    `5. Run \`node scripts/sync-starter-catalog.ts\` in path to update the starter catalog.`,
    `6. Show me the draft and stop. Only when I say so: check that \`git branch --show-current\` in path prints the share branch, commit there, push it from path with \`git push origin <branch>:<branch>\`, and open a pull request into BuilderIO/agent-native-labs. Never push my custom branch.`,
  ].join("\n");
