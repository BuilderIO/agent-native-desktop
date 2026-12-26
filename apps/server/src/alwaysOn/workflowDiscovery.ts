import { TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import { type ProactiveCard } from "@t3tools/contracts/alwaysOn";
import {
  WEEKLY_WORKFLOW_CARD_PREFIX,
  WORKFLOW_CARD_PREFIX,
} from "@t3tools/shared/workflowDiscovery";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

const text = (max: number) => TrimmedNonEmptyString.check(Schema.isMaxLength(max));

const Example = Schema.Struct({
  date: Schema.String,
  source: text(90).check(
    Schema.isPattern(/^(?:https:\/\/\S+|(?:mail|calendar|slack|content|chat|skill|memory):\S+)$/),
  ),
  evidence: text(55),
});

export const WorkflowSuggestion = Schema.Struct({
  key: text(80).check(Schema.isPattern(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)),
  title: text(80),
  proposal: text(275),
  kind: Schema.Literals(["routine", "filter"]),
  score: Schema.Literal(10),
  examples: Schema.Tuple([Example, Example]),
});
export type WorkflowSuggestion = typeof WorkflowSuggestion.Type;

const SOURCE_LABELS: Readonly<Record<string, string>> = {
  mail: "Mail",
  calendar: "Calendar",
  slack: "Slack",
  content: "Docs",
  chat: "Chat",
  skill: "Skill",
  memory: "Memory",
};

/** Where an example came from, without the record id or URL that only tells examples apart. */
const sourceLabel = (source: string) =>
  SOURCE_LABELS[source.slice(0, source.indexOf(":"))] ??
  (URL.canParse(source) ? new URL(source).hostname.replace(/^www\./, "") : "Web");

export const WORKFLOW_DAY_MS = 24 * 60 * 60 * 1000;

export function workflowSuggestionCard(
  suggestion: WorkflowSuggestion,
  nowMs: number,
  weekly: boolean,
): ProactiveCard | null {
  const sources = new Set<string>();
  for (const example of suggestion.examples) {
    const date = Date.parse(example.date);
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(example.date) ||
      !Number.isFinite(date) ||
      DateTime.formatIsoDate(DateTime.makeUnsafe(date)) !== example.date ||
      date < Math.floor(nowMs / WORKFLOW_DAY_MS) * WORKFLOW_DAY_MS - 30 * WORKFLOW_DAY_MS ||
      date > nowMs
    ) {
      return null;
    }
    sources.add(example.source.toLowerCase());
  }
  if (sources.size !== 2) return null;

  const filter = suggestion.kind === "filter";
  return {
    kind: "note",
    title: suggestion.title,
    summary: suggestion.proposal,
    reason: "10/10",
    details: suggestion.examples.map(({ date, source, evidence }) => ({
      label: date,
      value: `${evidence} (${sourceLabel(source)})`,
    })),
    actions: [
      {
        label: filter ? "Create Filter" : "Turn into Routine",
        prompt: filter
          ? `Use Mail manage-gmail-filters to create only this inbox filter. Report the result. Proposal: ${suggestion.proposal}`
          : `Use schedule_task to create only this routine. Report the result. Proposal: ${suggestion.proposal}`,
      },
    ],
    urgency: "normal",
    dedupeKey: `${weekly ? WEEKLY_WORKFLOW_CARD_PREFIX : WORKFLOW_CARD_PREFIX}${suggestion.key}`,
  };
}
