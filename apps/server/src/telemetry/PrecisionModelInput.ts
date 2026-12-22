/** Builds the local follow-up model's input exactly as the Python training code does. */
import type { PrecisionReviewTriple } from "./PrecisionReviewClassifier.ts";

export interface PrecisionModelTextLimits {
  readonly template: string;
  readonly followUpChars: number;
  readonly requestChars: number;
  readonly replyChars: number;
}

// Python's whitespace set, which differs from JavaScript's `\s` (U+001C-U+001F, U+0085, U+FEFF).
const PYTHON_WHITESPACE =
  /[\t-\r\x1c- \x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+/g;

// Python slices by code point. Twice the units always holds that many code points.
const firstCodePoints = (text: string, count: number) =>
  Array.from(text.slice(0, count * 2))
    .slice(0, count)
    .join("");

const lastCodePoints = (text: string, count: number) =>
  Array.from(text.slice(-count * 2))
    .slice(-count)
    .join("");

const collapse = (text: string) => text.replace(PYTHON_WHITESPACE, " ").replace(/^ | $/g, "");

export function formatPrecisionModelInput(
  [request, reply, followUp]: PrecisionReviewTriple,
  limits: PrecisionModelTextLimits,
): string {
  const parts: Record<string, string> = {
    F: collapse(firstCodePoints(followUp, limits.followUpChars)),
    Q: collapse(firstCodePoints(request, limits.requestChars)),
    A: collapse(lastCodePoints(reply, limits.replyChars)),
  };
  // One pass, so placeholder-like text inside a message stays as typed.
  return limits.template.replace(/\{([FQA])\}/g, (_, name: string) => parts[name]!);
}

/** Matches Hugging Face `truncation=True`: the closing special token survives the cut. */
export function truncateTokenIds(ids: ReadonlyArray<number>, maxTokens: number): Array<number> {
  return ids.length <= maxTokens ? [...ids] : [...ids.slice(0, maxTokens - 1), ids.at(-1)!];
}
