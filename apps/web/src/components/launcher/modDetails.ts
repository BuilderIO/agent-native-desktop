import type { IntentDetails } from "../customApps/ModTransfer";
import type { SourceMod } from "./sourceClient";

/** Author intent that came with a mod, if any. Everything in it is self-declared. */
export function modDetails(mod: SourceMod): IntentDetails | undefined {
  const { goal, context, author, sharedAt, screenshots } = mod;
  const lists = [
    mod.examples,
    mod.preservedBehaviors,
    mod.surfaces,
    mod.changes,
    mod.acceptanceChecks,
  ];
  if (
    !mod.intent &&
    !goal &&
    !context &&
    !author &&
    !sharedAt &&
    !screenshots?.length &&
    !lists.some((list) => list?.length)
  ) {
    return undefined;
  }
  return {
    intent: mod.intent ?? mod.instructions,
    ...(context && { context }),
    ...(author && { author }),
    ...(goal && { goal }),
    ...(mod.examples && { examples: mod.examples }),
    ...(mod.preservedBehaviors && { preservedBehaviors: mod.preservedBehaviors }),
    ...(mod.surfaces && { surfaces: mod.surfaces }),
    ...(mod.changes && { changes: mod.changes }),
    ...(mod.acceptanceChecks && { acceptanceChecks: mod.acceptanceChecks }),
    ...(screenshots && { screenshots }),
    ...(sharedAt && { sharedAt }),
  };
}
