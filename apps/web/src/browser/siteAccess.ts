import { BrowserSitePolicy } from "@t3tools/contracts/browserApproval";
import { msg } from "gt-react";

export const BROWSER_SITE_POLICIES = BrowserSitePolicy.literals;

export const BROWSER_SITE_POLICY_LABELS: Record<BrowserSitePolicy, string> = {
  allow: msg("Allow"),
  ask: msg("Ask"),
  block: msg("Block"),
};

export function browserSitePolicyFrom(value: unknown): BrowserSitePolicy | null {
  return BROWSER_SITE_POLICIES.find((policy) => policy === value) ?? null;
}
