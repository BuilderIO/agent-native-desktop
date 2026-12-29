import type { WorkspaceAppReviewView } from "@agent-native/shell";
import { visibleText } from "@t3tools/client-runtime/app-action-approval";
import type { PendingAppActionApproval } from "@t3tools/contracts/agentNativeApps";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { SquareCheckIcon, SquareIcon } from "lucide-react";

const strict = { onExcessProperty: "error" } as const;
const readUpdate = Schema.decodeUnknownOption(
  Schema.Struct({
    pageId: Schema.String,
    bodyOperationId: Schema.optional(Schema.String),
    expectedContentJson: Schema.String,
    contentJson: Schema.String,
  }),
  strict,
);
const readDoc = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ type: Schema.Literal("doc"), content: Schema.Array(Schema.Unknown) }),
  ),
  strict,
);
const colors = {
  textColor: Schema.optional(Schema.Null),
  backgroundColor: Schema.optional(Schema.Null),
};
const paragraph = Schema.Struct({
  type: Schema.Literal("paragraph"),
  attrs: Schema.optional(Schema.Struct(colors)),
  content: Schema.Tuple([Schema.Struct({ type: Schema.Literal("text"), text: Schema.String })]),
});
const readList = Schema.decodeUnknownOption(
  Schema.Struct({
    type: Schema.Literal("taskList"),
    attrs: Schema.optional(Schema.Struct({ ...colors, childIndent: Schema.optional(Schema.Null) })),
    content: Schema.NonEmptyArray(
      Schema.Struct({
        type: Schema.Literal("taskItem"),
        attrs: Schema.Struct({
          ...colors,
          continuationIndent: Schema.optional(Schema.Null),
          checked: Schema.Boolean,
        }),
        content: Schema.Tuple([paragraph]),
      }),
    ),
  }),
  strict,
);

// An excerpt could hide an edit elsewhere on the page. Show it only when the
// complete change is one plain checklist appended to the reviewed original.
function appendedTasks(request: PendingAppActionApproval, review: WorkspaceAppReviewView) {
  if (
    request.tool !== "update-content-page" ||
    (request.app !== "content" && request.app !== "content-2")
  )
    return null;
  const body = readUpdate(review.stored);
  const intended = readUpdate(request.arguments);
  if (Option.isNone(body) || Option.isNone(intended)) return null;
  const { contentJson, expectedContentJson } = body.value;
  if (
    contentJson !== intended.value.contentJson ||
    expectedContentJson !== intended.value.expectedContentJson ||
    ![contentJson, expectedContentJson].every((value) =>
      review.fields?.some((field) => field.value === value && field.at === undefined),
    )
  )
    return null;
  const before = readDoc(expectedContentJson);
  const after = readDoc(contentJson);
  if (
    Option.isNone(before) ||
    Option.isNone(after) ||
    JSON.stringify(before.value.content) !== JSON.stringify(after.value.content.slice(0, -1))
  )
    return null;
  const list = readList(after.value.content.at(-1));
  if (Option.isNone(list)) return null;
  const tasks = [];
  for (const item of list.value.content) {
    const label = item.content[0].content[0].text;
    if (!label.trim() || label.includes("[redacted]")) return null;
    tasks.push({ checked: item.attrs.checked, label: visibleText(label) });
  }
  return tasks;
}

export function DocsChecklistPreview({
  request,
  review,
}: {
  request: PendingAppActionApproval;
  review: WorkspaceAppReviewView;
}) {
  const gt = useGT();
  const tasks = appendedTasks(request, review);
  if (!tasks) return null;
  const heading = gt`Proposed checklist`;
  return (
    <div className="space-y-1.5 pb-3">
      <div className="text-muted-foreground">{heading}</div>
      <ul aria-label={heading} className="space-y-1.5 text-foreground select-text">
        {tasks.map(({ label, checked }, index) => {
          const Icon = checked ? SquareCheckIcon : SquareIcon;
          return (
            // A held document is immutable and can repeat task names.
            // oxlint-disable-next-line react/no-array-index-key
            <li key={index} className="flex items-start gap-2">
              <Icon
                className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                role="img"
                aria-label={checked ? gt`Completed` : gt`Not completed`}
              />
              <span dir="auto" className="min-w-0 whitespace-pre-wrap wrap-anywhere">
                {label}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
