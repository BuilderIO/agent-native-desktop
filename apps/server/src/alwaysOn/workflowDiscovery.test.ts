import { assert, it } from "@effect/vitest";
import { ProactiveCard } from "@t3tools/contracts/alwaysOn";
import * as Schema from "effect/Schema";

import { WorkflowSuggestion, workflowSuggestionCard } from "./workflowDiscovery.ts";

const isCard = Schema.is(ProactiveCard);
const isSuggestion = Schema.is(WorkflowSuggestion);
const nowMs = Date.parse("2026-12-07T18:00:00.000Z");
const suggestion = {
  key: "summarize-vendor-invoices",
  title: "Summarize vendor invoices",
  proposal: "Every Friday, group that week's vendor invoices by vendor and report totals.",
  kind: "routine",
  score: 10,
  examples: [
    {
      date: "2026-11-27",
      source: "chat:invoice-summary-1",
      evidence: "Manually grouped vendor invoices",
    },
    {
      date: "2026-12-04",
      source: "https://www.example.com/invoices/2",
      evidence: "Manually grouped vendor invoices",
    },
  ],
} satisfies WorkflowSuggestion;

it("builds a valid card with evidence and the action for each proposal kind", () => {
  const routine = workflowSuggestionCard(suggestion, nowMs, false);
  assert.isTrue(isCard(routine));
  assert.deepStrictEqual(routine?.details, [
    { label: "2026-11-27", value: "Manually grouped vendor invoices (Chat)" },
    { label: "2026-12-04", value: "Manually grouped vendor invoices (example.com)" },
  ]);
  assert.strictEqual(routine?.actions?.[0]?.label, "Turn into Routine");

  const filter = workflowSuggestionCard({ ...suggestion, kind: "filter" }, nowMs, true);
  assert.isTrue(isCard(filter));
  assert.strictEqual(filter?.actions?.[0]?.label, "Create Filter");
});

it("rejects low scores, stale or future evidence, and repeat citations", () => {
  assert.isFalse(isSuggestion({ ...suggestion, score: 9 }));
  for (const date of ["2026-10-01", "2026-12-08", "2026-11-31"]) {
    assert.isNull(
      workflowSuggestionCard(
        {
          ...suggestion,
          examples: [suggestion.examples[0], { ...suggestion.examples[1], date }],
        },
        nowMs,
        false,
      ),
    );
  }
  assert.isNull(
    workflowSuggestionCard(
      {
        ...suggestion,
        examples: [suggestion.examples[0], suggestion.examples[0]],
      },
      nowMs,
      false,
    ),
  );
});
