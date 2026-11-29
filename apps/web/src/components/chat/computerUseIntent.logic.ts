const MAX_SCANNED_LENGTH = 4000;

const EXPLICIT_PHRASES = [
  /\bcomputer[- ]use\b/,
  /\b(?:control|operate|drive|take over|use)\s+(?:my|the|this)\s+(?:computer|mac|desktop|screen)\b/,
  /\b(?:on|from|using|look at|see)\s+my\s+(?:screen|desktop|mac|computer)\b/,
  /\bmy\s+(?:screen|desktop)\b/,
];

/** Apps people name only when they mean the app itself. */
const NATIVE_APPS =
  "finder|photos|keynote|numbers|pages|system settings|system preferences|garageband|imovie|final cut|logic pro|activity monitor|app store";

/** Apps that also name a service or a document, so they need a verb that acts on the window. */
const AMBIGUOUS_APPS =
  "figma|slack|messages|mail|notes|calendar|safari|chrome|spotify|zoom|xcode|sketch|photoshop|illustrator|excel|word|powerpoint|notion|linear|discord";

const GUI_VERBS =
  "click|tap|press|drag|scroll|toggle|open|launch|quit|switch to|turn on|turn off|enable|disable|select|hover";

const NATIVE_APP_AS_PLACE = new RegExp(
  `\\b(?:in|inside|within|using|via|from|open|launch)\\s+(?:the\\s+)?(?:${NATIVE_APPS})\\b`,
);
const VERB_THEN_APP = new RegExp(
  `\\b(?:${GUI_VERBS})\\b[^.!?\\n]{0,40}?\\b(?:${NATIVE_APPS}|${AMBIGUOUS_APPS})\\b`,
);
const CLICK_THROUGH = /\bclick(?:ing)?\s+(?:through|around)\b/;

function stripCode(text: string): string {
  return text
    .replace(/```[\s\S]*?(?:```|$)/g, " ")
    .replace(/`[^`\n]*`/g, " ")
    .replace(/\bhttps?:\/\/\S+/g, " ");
}

/**
 * Whether a message reads like a task that needs a person's apps driven through their
 * screen, not code or files. Deliberately conservative: a miss costs nothing, since the
 * agent still asks the first time it reaches for the computer.
 */
export function detectComputerUseIntent(text: string | null | undefined): boolean {
  if (!text) return false;
  const scanned = stripCode(text.slice(0, MAX_SCANNED_LENGTH)).toLowerCase();
  if (scanned.trim().length === 0) return false;
  return (
    EXPLICIT_PHRASES.some((pattern) => pattern.test(scanned)) ||
    NATIVE_APP_AS_PLACE.test(scanned) ||
    VERB_THEN_APP.test(scanned) ||
    CLICK_THROUGH.test(scanned)
  );
}
