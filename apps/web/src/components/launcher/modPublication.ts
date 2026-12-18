import type { AppControlResult } from "@t3tools/contracts";
import { msg } from "gt-react";
import { m } from "~/i18n/messages";
import { publicationTurn } from "./publicationChat";
import { source, type ReviewReceipt } from "./sourceClient";

type Submission = {
  id: string;
  workspace: string;
  reviewedDigest: string;
  account: string;
  repo?: string;
  receiptId?: string;
  action: "modPublish" | "modSubmit";
};

function toolError(status: "failed" | "unavailable", message: string): AppControlResult {
  return { status, message };
}

const pending = new Map<
  string,
  {
    key: string;
    id: string;
    current: () => boolean;
    apply: () => Promise<AppControlResult>;
  }
>();

// The model can echo a click, never choose a destination, workspace or patch.
export async function confirmModPublication(
  key: string,
  id: string,
  confirmation: string,
): Promise<AppControlResult> {
  const request = pending.get(confirmation);
  if (!request || request.key !== key || request.id !== id || !request.current())
    return toolError(
      "unavailable",
      "No active confirmation for this listing. Do not upload anything.",
    );
  pending.delete(confirmation);
  return request.apply();
}

export async function submitMod(request: Submission, trigger: HTMLElement) {
  const publishing = request.action === "modPublish";
  const title = publishing ? m(msg("Publish on GitHub")) : m(msg("Submit for review"));
  let receipt: ReviewReceipt | undefined;
  let applying: Promise<AppControlResult> | undefined;
  const status = await publicationTurn(
    request.id,
    request.workspace,
    trigger,
    title,
    (confirmation) =>
      [
        "First call app_open_publish_mod with " +
          JSON.stringify({ app: request.id, confirmation }) +
          ".",
        publishing
          ? "Only publish the approved version on GitHub and in the Store."
          : "Private review only. Do not publish.",
        "Use only this tool. Never send files yourself. Report the verified result and next step briefly. On failure stop, without retrying the submission.",
      ].join(" "),
    (key, messageId, current) => {
      async function apply(): Promise<AppControlResult> {
        const result = await source(request);
        const verified = result.receipt;
        if (
          !verified ||
          (publishing &&
            !(
              verified.status === "approved" &&
              verified.repo &&
              verified.revision &&
              verified.id === request.receiptId &&
              verified.repo === request.repo
            ))
        )
          return toolError(
            "failed",
            "Publication could not be confirmed. Check the listing before any further action.",
          );
        receipt = verified;
        return {
          status: "ok",
          message:
            verified.repo && verified.revision
              ? "Published and verified. Share https://github.com/" +
                verified.repo +
                "/tree/" +
                verified.revision
              : "Private review status: " +
                verified.status +
                ". Public release requires a separate click on Publish on GitHub.",
        };
      }
      pending.set(messageId, { key, id: request.id, current, apply: () => (applying = apply()) });
      return () => pending.delete(messageId);
    },
  );
  await applying;
  if (!receipt && (applying || status === "completed" || status === "failed"))
    throw new Error(m(msg("Could not confirm submission. Try again.")));
  return receipt;
}
