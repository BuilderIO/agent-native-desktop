// Adapted from Craft Anything's investigation skill. See third-party-licenses/craft-anything/LICENSE-MIT.
const replicaSkill = `<replica_skill>
Craft Anything · Compare one user workflow at a time. Use only visible UI and behavior, screenshots, and public or user-supplied source. Use available tools only. No setup, downloads, credentials, private internals or extra permissions.
Start with the reference state, action and expected result. Build the smallest working flow, then compare the same inputs and viewport side by side. Check layout, interaction, empty and error states. Correct differences and repeat. Separate observations from inference. Cite what you checked and say what remains unverified. Source alone cannot prove runtime behavior.
</replica_skill>`;

const localApp =
  /(?:^|[/\\])launcher-packages[/\\]projects[/\\]app-[a-f0-9]{24}[/\\]workspace[/\\]?$/i;

export function withReplicaSkill(guide: string, text: string, cwd: string | null): string {
  if (!guide) return guide;
  const request = text
    .trimStart()
    .slice(0, 240)
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(
      /^(?:(?:can|could|would) you |please |i (?:want|need) (?:you to )?|let['’]s ){1,3}/,
      "",
    );
  const action = /^(build|create|make|develop|replicate|recreate|clone) (?:me |us )?(.+)/.exec(
    request,
  );
  if (!action) return guide;

  const [, verb, description] = action;
  const target = description!
    .split(/[,;!?]|\s+(?:with|using|from|for)\s+/, 1)[0]!
    .replace(/\.$/, "");
  if (!target || /\b(?:repo|repository|git|database|branch|backup)\b|:\/\//.test(target))
    return guide;

  const inLauncher = localApp.test(cwd ?? "");
  const app = /\b(?:app|application|website|ui)\b/.test(target);
  if (!inLauncher && !app) return guide;

  const direct = verb === "replicate" || verb === "recreate" || verb === "clone";
  const replica = direct
    ? /^(?:[\w-]+ ){0,3}(?:app|application|website|ui)\b/.test(target) ||
      (inLauncher && /^[\w-]+$/.test(target))
    : /^(?:(?:a|an|the|my) )?(?:[\w-]+ ){0,3}(?:replica|clone)(?: of .+| app)?$/.test(target) ||
      /\b(?:app|application|website|ui) (?:just )?(?:like|that (?:replicates|matches|looks like|works like)|that(?: is|['’]s) a (?:replica|clone) of) .+/.test(
        target,
      ) ||
      /-like (?:app|application|website|ui)\b/.test(target);
  return replica ? `${guide}\n\n${replicaSkill}` : guide;
}
