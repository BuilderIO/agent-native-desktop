// Pure helpers for `verify-store-journey-headless.ts --app all`.
// Targets come from the rendered Store cards, never from a second hand-maintained catalog.

export interface RenderedGetCard {
  /** Name taken from the exact `Get <name>` button label. */
  readonly name: string;
  readonly disabled: boolean;
  /** Visible text of the card that owns the button. */
  readonly cardText: string;
}

export type TargetKind = "requestable" | "unavailable" | "paid";

export interface ClassifiedTarget extends RenderedGetCard {
  readonly kind: TargetKind;
  readonly reason?: string;
}

// Product data has no price field today, so a paid card is recognised by what a person would see on it.
const PAID_PATTERN = /(?:^|[\s(])\$\s?\d|\bsubscri(?:be|ption)\b|\bper (?:month|year|seat)\b/i;

export function classifyTarget(card: RenderedGetCard): ClassifiedTarget {
  if (PAID_PATTERN.test(card.cardText)) {
    return { ...card, kind: "paid", reason: "Card shows a price or subscription." };
  }
  if (card.disabled) {
    return { ...card, kind: "unavailable", reason: "Get is disabled on this card." };
  }
  return { ...card, kind: "requestable" };
}

/** Collapse repeated cards (a name can render in several rails). Duplicate Get buttons for one name are kept once. */
export function dedupeTargets(cards: readonly RenderedGetCard[]): readonly ClassifiedTarget[] {
  const seen = new Map<string, ClassifiedTarget>();
  for (const card of cards) {
    const next = classifyTarget(card);
    const prior = seen.get(card.name);
    // Any copy that is not requestable wins, so a hidden paid or disabled twin is never requested.
    if (!prior || (prior.kind === "requestable" && next.kind !== "requestable")) {
      seen.set(card.name, next);
    }
  }
  return [...seen.values()];
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * The Connect AI dialog must name exactly this target. `FigCraft` must not match `FigCraft Pro`,
 * and a dialog for another app is a cross-target mistake.
 */
export function dialogNamesTarget(dialogText: string, name: string): boolean {
  // The name must end the sentence: `FigCraft` is not `FigCraft Pro`.
  return new RegExp(
    `Connect AI to finish installing ${escapeRegExp(name)}\\s*(?:[.!?,:;]|$)`,
    "im",
  ).test(dialogText);
}

export type GetDialogKind = "consent" | "github-import" | "other";

/**
 * Get opens one of two dialogs while signed out: the Connect AI consent, or the GitHub import dialog
 * titled `Get <name>` for apps built from a repository. Anything else is a failure.
 */
export function classifyGetDialog(
  dialogText: string,
  name: string,
  all: readonly string[],
): {
  readonly kind: GetDialogKind;
  readonly namesTarget: boolean;
  readonly wrongTarget: string | null;
} {
  const lines = dialogText.split("\n").map((line) => line.trim());
  if (/Connect AI to finish installing/i.test(dialogText)) {
    return {
      kind: "consent",
      namesTarget: dialogNamesTarget(dialogText, name),
      wrongTarget: dialogNamedOtherTarget(dialogText, name, all),
    };
  }
  const heading = lines.find((line) => /^Get\s+\S/.test(line)) ?? "";
  if (heading) {
    const wrongTarget = all.find((other) => other !== name && heading === `Get ${other}`) ?? null;
    return { kind: "github-import", namesTarget: heading === `Get ${name}`, wrongTarget };
  }
  return { kind: "other", namesTarget: false, wrongTarget: null };
}

export function dialogNamedOtherTarget(
  dialogText: string,
  name: string,
  all: readonly string[],
): string | null {
  for (const other of all) {
    if (other === name) continue;
    // A longer name that contains this one is only "other" when the dialog uses the longer name.
    if (dialogNamesTarget(dialogText, other) && !dialogNamesTarget(dialogText, name)) return other;
  }
  return null;
}

export interface TargetOutcome {
  readonly name: string;
  readonly ok: boolean;
}

/**
 * Every discovered target must end up requested, labelled unavailable, or labelled paid. Anything
 * unaccounted for is a silent skip. Returns the names that were dropped.
 */
export function findSilentSkips(
  discovered: readonly ClassifiedTarget[],
  outcomes: readonly TargetOutcome[],
): readonly string[] {
  const done = new Set(outcomes.map((outcome) => outcome.name));
  return discovered
    .filter((target) => target.kind === "requestable" && !done.has(target.name))
    .map((target) => target.name);
}

export function setDifference(a: readonly string[], b: readonly string[]): readonly string[] {
  const other = new Set(b);
  return a.filter((value) => !other.has(value));
}
