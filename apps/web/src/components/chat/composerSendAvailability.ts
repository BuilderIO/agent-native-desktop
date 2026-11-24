import { msg } from "gt-react";
import { m } from "~/i18n/messages";

/**
 * The send control is disabled for two reasons that are not a disconnect (no AI connected, no
 * project chosen), and reusing "Environment disconnected" for them names a cause nobody can act
 * on. Null keeps the environment's own copy; anything else is the placeholder's exact words.
 */
export function composerUnavailableReason(input: {
  readonly environmentUnavailable: boolean;
  readonly projectSelectionRequired: boolean;
  readonly noProviderAvailable: boolean;
}): string | null {
  if (input.environmentUnavailable) return null;
  if (input.projectSelectionRequired) return m(msg("Choose a project above to start a thread"));
  if (input.noProviderAvailable) return m(msg("Connect AI to send a message"));
  return null;
}
