import { Sparkles } from "lucide-react";

import { AntigravityIcon, ClaudeAI, OpenAI } from "../Icons";
import type { ModelCreatorFamily } from "./modelCreatorFamily";

// Steve 11/5: rows carry the model creator's mark, so a reseller's logo is not repeated in front of every model. The
// marks are ones this bundle already ships (the Anthropic and OpenAI glyphs, and Google's, which arrives with the
// Antigravity provider) - no file is taken from another product for this.
const CREATOR_ICONS = {
  anthropic: ClaudeAI,
  openai: OpenAI,
  google: AntigravityIcon,
} as const;

export function ModelCreatorIcon({
  family,
  className,
}: {
  readonly family: ModelCreatorFamily;
  readonly className?: string;
}) {
  const Icon = CREATOR_ICONS[family];
  return <Icon className={className} aria-hidden="true" />;
}

/** The routes that belong to no creator (Auto, Pi default) keep a neutral glyph rather than anyone's logo. */
export function NeutralModelIcon({ className }: { readonly className?: string }) {
  return <Sparkles className={className} aria-hidden="true" strokeWidth={1.7} />;
}
