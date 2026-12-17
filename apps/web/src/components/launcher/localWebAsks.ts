import type { LocalWebId } from "@t3tools/shared/localWebApps";
import { msg } from "gt-react";
import { m } from "~/i18n/messages";

export interface LocalWebAsk {
  readonly app: string;
  readonly title: string;
  readonly prompt: string;
}

const MAX_SELECTION = 6_000;
const SUMMARIZE_TITLE = msg("Summarize this text");
const ACTION_ITEMS_TITLE = msg("Find action items in this text");

function fenced(text: string) {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}\n${text}\n${fence}`;
}

// What each action sends. The person sees this exact text and can edit it before anything is sent.
const memos: Record<string, (selection: string) => LocalWebAsk> = {
  summarize: (selection) => ({
    app: "Memos",
    title: m(SUMMARIZE_TITLE),
    prompt: `Summarize the text a person selected in their Memos notes in a few short sentences. You only have this text, so do not guess at anything else in their notes.\n\n${fenced(selection)}`,
  }),
  "action-items": (selection) => ({
    app: "Memos",
    title: m(ACTION_ITEMS_TITLE),
    prompt: `List the action items in the text a person selected in their Memos notes as a short checklist, one line each, with any owner or date it names. If there are none, say so. You only have this text.\n\n${fenced(selection)}`,
  }),
};

const asks: Partial<Record<LocalWebId, Record<string, (selection: string) => LocalWebAsk>>> = {
  memos,
};

export function localWebAsk(id: LocalWebId, action: string, selection: string) {
  return asks[id]?.[action]?.(selection.slice(0, MAX_SELECTION)) ?? null;
}
