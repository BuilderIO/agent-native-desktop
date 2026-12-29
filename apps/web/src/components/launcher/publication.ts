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
  selectedChange?: string;
  account: string;
  repo?: string;
  modPath?: string;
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
    return {
      status: "unavailable",
      ...(!id.startsWith("local:") ? { publishBlockReason: "confirmation_inactive" as const } : {}),
      message:
        // oxlint-disable-next-line t3code/no-untranslated-copy -- Private tool result for the agent.
        "No active confirmation for this listing. Do not upload anything. Ask the person to reopen the listing, check its status and review it before choosing whether to confirm again.",
    };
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
          ? app
            ? "Only publish the approved version on GitHub and in Apps & Mods."
            : "Run basic checks, publish the reviewed mod to the author's agent-native-mods GitHub repository and verify the listing in Apps & Mods."
          : request.action === "communityPublish"
            ? "Publish only the listing for the existing public repository to Apps & Mods. Do not push."
            : "Private review only. Do not publish.",
        "Use only this tool. Never send files yourself. Report the verified result and next step briefly. On failure stop, without retrying the submission.",
      ].join(" "),
    (key, messageId, current) => {
      async function apply(): Promise<AppControlResult> {
        const result = await source(request);
        const submission =
          request.action === "communityPublish"
            ? (result.submission as
                | { repo?: string; revision?: string; status?: "approved" | "pending" }
                | undefined)
            : undefined;
        if (
          submission?.repo &&
          submission.repo === request.repo &&
          (submission.status === "approved" || submission.status === "pending")
        ) {
          receipt = {
            id: submission.repo,
            status: submission.status,
            repo: submission.repo,
            ...(submission.revision ? { revision: submission.revision } : {}),
          };
          trackPublishCompleted("app");
          const repoUrl = submission.revision
            ? "https://github.com/" + receipt.repo + "/tree/" + submission.revision
            : "https://github.com/" + receipt.repo;
          return {
            status: "ok",
            message:
              submission.status === "approved"
                ? "Published and listed in Apps & Mods. Repository: " + repoUrl
                : "Submitted for review. Repository: " + repoUrl,
          };
        }
        const verified = request.action === "communityPublish" ? undefined : result.receipt;
        if (
          request.action === "modPublish" &&
          verified &&
          (verified.status === "blocked" || verified.status === "rejected")
        ) {
          receipt = verified;
          return toolError(
            "failed",
            verified.reason ?? "Basic checks blocked this mod. Nothing was uploaded to GitHub.",
          );
        }
        if (
          !verified ||
          (publishing &&
            !(
              verified.status === "approved" &&
              verified.repo &&
              verified.revision &&
              (!request.receiptId || verified.id === request.receiptId) &&
              verified.repo === request.repo &&
              (!request.modPath || !verified.path || verified.path === request.modPath)
            ))
        )
          return toolError(
            "failed",
            "Publication could not be confirmed. Check the listing before any further action.",
          );
        receipt = verified;
        if (publishing) trackPublishCompleted("mod");
        const publishedUrl =
          verified.repo && verified.revision
            ? "https://github.com/" +
              verified.repo +
              "/tree/" +
              verified.revision +
              (verified.path ? "/" + verified.path : "")
            : undefined;
        return {
          status: "ok",
          message: publishedUrl
            ? "Published and verified. Share " + publishedUrl
            : "Review status: " +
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
