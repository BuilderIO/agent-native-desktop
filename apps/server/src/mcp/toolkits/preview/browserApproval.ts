import {
  BROWSER_ORIGIN_APP,
  type PreviewAutomationApprovalRequiredError,
  type PreviewAutomationOperation,
  type PreviewAutomationStatus,
} from "@t3tools/contracts/previewAutomation";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { type PreviewTabId } from "@t3tools/contracts/preview";
import * as Effect from "effect/Effect";

import * as BrowserApprovals from "../../../preview/BrowserApprovals.ts";
import { policyFor, siteOf } from "@t3tools/shared/browserSitePolicy";
import * as ServerSettings from "../../../serverSettings.ts";
import type { McpThreadInvocationScope } from "../../McpInvocationContext.ts";
import * as PreviewAutomationBroker from "../../PreviewAutomationBroker.ts";

/** Operations that touch no page content, so they need no say from the user about a site. */
const NEEDS_NO_SITE: ReadonlySet<PreviewAutomationOperation> = new Set([
  "status",
  "close",
  "resize",
  "setColorScheme",
  "recordingStop",
]);

const denied = (message: string) =>
  new OrchestratorMcpFailure({ code: "capability_denied", message });

const WAITING_MESSAGE =
  "The user has not answered yet; their approval card is showing. Call this tool again with the same arguments to keep waiting. Do not work around it.";

/** What the agent is told when the user answers a card with no. */
const declinedMessage = (what: string) =>
  `The user declined: ${what}. Do not try again or find another way to do it; tell the user what you were trying to do and let them decide.`;

const urlOfInput = (input: unknown): string | null => {
  if (typeof input !== "object" || input === null) return null;
  const { url, target } = input as { url?: unknown; target?: unknown };
  if (typeof url === "string") return url;
  if (typeof target === "object" && target !== null) {
    const { kind, url: targetUrl } = target as { kind?: unknown; url?: unknown };
    if (kind === "url" && typeof targetUrl === "string") return targetUrl;
    // A dev server on this machine.
    if (kind === "environment-port") return "http://localhost/";
  }
  return null;
};

/**
 * The site an operation reads or acts on: where it is going when it navigates or opens a page, and
 * otherwise the site the tab is showing now. Null when it touches no website. A tab that cannot be
 * read fails the call, since the step it would have gated is about to run on that tab.
 */
const siteOfOperation = Effect.fn("BrowserApproval.siteOfOperation")(function* (
  scope: McpThreadInvocationScope,
  operation: PreviewAutomationOperation,
  input: unknown,
  tabId: PreviewTabId | undefined,
) {
  if (operation === "navigate" || operation === "open") {
    const destination = urlOfInput(input);
    if (destination !== null) return siteOf(destination);
    if (operation === "open") return null;
  }
  const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
  const page = yield* broker.invoke<PreviewAutomationStatus>({
    scope,
    operation: "status",
    input: {},
    timeoutMs: 2_000,
    updateCurrentTab: false,
    ...(tabId === undefined ? {} : { tabId }),
  });
  return page.url === null ? null : siteOf(page.url);
});

/**
 * The user's say over which sites the browser's agent may use: a blocked site is refused, a site that
 * asks puts a card in front of the user the first time in a chat, and an allowed site passes. Other
 * chats' previews are not the browser's to gate. A rule that cannot be read denies the call. Returns
 * the site, for the card of a step that needs one.
 */
export const requireBrowserSiteAccess = Effect.fn("BrowserApproval.requireBrowserSiteAccess")(
  function* (
    scope: McpThreadInvocationScope,
    operation: PreviewAutomationOperation,
    input: unknown,
    tabId: PreviewTabId | undefined,
  ) {
    if (scope.thread.originApp !== BROWSER_ORIGIN_APP || NEEDS_NO_SITE.has(operation)) return null;
    const site = yield* siteOfOperation(scope, operation, input, tabId);
    if (site === null) return null;
    const settings = yield* ServerSettings.ServerSettingsService;
    const policies = yield* settings.getSettings.pipe(
      Effect.map((current) => current.browserSitePolicies),
      Effect.mapError(() =>
        denied(`The browser's site rules could not be read, so ${site} was not used.`),
      ),
    );
    const policy = policyFor(policies, site);
    if (policy === "allow") return site;
    if (policy === "block") {
      return yield* denied(
        `The user blocked the browser's agent from ${site}. Do not use this site; tell the user if you need it.`,
      );
    }
    const approvals = yield* BrowserApprovals.BrowserApprovals;
    const threadId = scope.thread.threadId;
    if (yield* approvals.siteGranted(threadId, site)) return site;
    const answer = yield* approvals.ask({
      threadId,
      kind: "site",
      site,
      summary: `Use ${site}`,
    });
    if (answer === "allowed") return site;
    return yield* denied(answer === "waiting" ? WAITING_MESSAGE : declinedMessage(`using ${site}`));
  },
);

/**
 * Puts a step the browser handed back to the user and returns once they allow it. The step then runs
 * with the summary they approved, so a page that changed its button since asks again.
 */
export const approveStep = Effect.fn("BrowserApproval.approveStep")(function* (
  scope: McpThreadInvocationScope,
  site: string | null,
  required: PreviewAutomationApprovalRequiredError,
) {
  const approvals = yield* BrowserApprovals.BrowserApprovals;
  const answer = yield* approvals.ask({
    threadId: scope.thread.threadId,
    kind: "action",
    site: site ?? "this page",
    summary: required.summary,
  });
  if (answer === "allowed") return required.summary;
  return yield* denied(answer === "waiting" ? WAITING_MESSAGE : declinedMessage(required.summary));
});

export { WAITING_MESSAGE, declinedMessage, denied };
