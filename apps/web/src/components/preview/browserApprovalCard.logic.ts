import type {
  BrowserApprovalDecision,
  BrowserApprovalKind,
} from "@t3tools/contracts/browserApproval";
import { msg } from "gt-react";

export interface BrowserApprovalChoice {
  readonly decision: BrowserApprovalDecision;
  readonly label: string;
  readonly emphasis: "primary" | "secondary" | "quiet";
}

/**
 * The answers a question offers, left to right with the one the user most likely wants last. A
 * step that submits, and a saved login, only ever offer allow or deny.
 */
export function browserApprovalChoices(
  kind: BrowserApprovalKind,
): ReadonlyArray<BrowserApprovalChoice> {
  switch (kind) {
    case "action":
      return [
        { decision: "deny", label: msg("Deny"), emphasis: "secondary" },
        { decision: "allow", label: msg("Approve"), emphasis: "primary" },
      ];
    case "credential":
      return [
        { decision: "deny", label: msg("Deny"), emphasis: "secondary" },
        { decision: "allow", label: msg("Fill in"), emphasis: "primary" },
      ];
    case "site":
      return [
        { decision: "blockSite", label: msg("Block site"), emphasis: "quiet" },
        { decision: "deny", label: msg("Deny"), emphasis: "secondary" },
        { decision: "allowSite", label: msg("Always allow"), emphasis: "secondary" },
        { decision: "allow", label: msg("Allow for this chat"), emphasis: "primary" },
      ];
  }
}

/** Focus the card only from the page or from nowhere, never out of a field the user is typing in. */
export function cardMayTakeFocusFrom(active: Element | null, body: Element): boolean {
  return active === null || active === body || active.closest("[data-preview-view]") !== null;
}
