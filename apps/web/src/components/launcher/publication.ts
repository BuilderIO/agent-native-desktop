import type { AppControlResult } from "@t3tools/contracts/agentNativeApps";
import { msg } from "gt-react";
import { m } from "~/i18n/messages";
import { trackPublishCompleted } from "~/lib/publishIntent";
import { publicationTurn } from "./publicationChat";
import { source, type ReviewReceipt } from "./sourceClient";

type Submission = {
  id: string;
  workspace?: string;
  reviewedDigest: string;
  account: string;
  repo?: string;
  receiptId?: string;
  action: "modPublish" | "modSubmit" | "communityDraft" | "communityPublish";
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
export async function confirmPublication(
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

export async function submitPublication(request: Submission, trigger: HTMLElement) {
  const app = request.action === "communityDraft" || request.action === "communityPublish";
  const id = app ? "local:" + request.id : request.id;
  const publishing = request.action === "modPublish" || (app && !!request.receiptId);
  const title = publishing ? m(msg("Publish on GitHub")) : m(msg("Submit for review"));
  let receipt: ReviewReceipt | undefined;
  let applying: Promise<AppControlResult> | undefined;
  const status = await publicationTurn(
    id,
    request.workspace,
    trigger,
    title,
    (confirmation) =>
      [
        app
          ? "First call app_open_publish_app with " + JSON.stringify({ confirmation }) + "."
          : "First call app_open_publish_mod with " +
            JSON.stringify({ app: request.id, confirmation }) +
            ".",
        publishing
          ? "Only publish the approved version on GitHub and in Apps & Mods."
          : request.action === "communityPublish"
            ? "Submit only the listing for the existing public repository for review. Do not push."
            : "Private review only. Do not publish.",
        "Use only this tool. Never send files yourself. Report the verified result and next step briefly. On failure stop, without retrying the submission.",
      ].join(" "),
    (key, messageId, current) => {
      async function apply(): Promise<AppControlResult> {
        const result = await source(request);
        if (
          request.action === "communityPublish" &&
          result.submission?.repo &&
          result.submission.repo === request.repo &&
          result.submission.status === "pending"
        ) {
          receipt = { id: result.submission.repo, status: "pending", repo: result.submission.repo };
          trackPublishCompleted("app");
          return {
            status: "ok",
            message: "Submitted for review. Repository: https://github.com/" + receipt.repo,
          };
        }
        const verified = request.action === "communityPublish" ? undefined : result.receipt;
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
        if (publishing) trackPublishCompleted("mod");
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
      pending.set(messageId, { key, id, current, apply: () => (applying = apply()) });
      return () => pending.delete(messageId);
    },
  );
  await applying;
  if (!receipt && (applying || status === "completed" || status === "failed"))
    throw new Error(m(msg("Could not confirm submission. Try again.")));
  return receipt;
}
