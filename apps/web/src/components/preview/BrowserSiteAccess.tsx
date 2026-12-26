import type { BrowserSitePolicy } from "@t3tools/contracts/browserApproval";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { policyFor, siteOf, withSitePolicy } from "@t3tools/shared/browserSitePolicy";
import { useGT, useMessages } from "gt-react";
import { Shield, ShieldBan, ShieldCheck } from "lucide-react";
import { useState } from "react";

import {
  BROWSER_SITE_POLICIES,
  BROWSER_SITE_POLICY_LABELS,
  browserSitePolicyFrom,
} from "~/browser/siteAccess";
import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "~/hooks/useSettings";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { PreviewFaviconIcon } from "./PreviewFaviconIcon";

const POLICY_ICON = { allow: ShieldCheck, ask: Shield, block: ShieldBan } as const;

/** What the agent may do on the site the tab shows. Pages that are not websites have no site. */
export function BrowserSiteAccess({
  threadRef,
  url,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly url: string;
}) {
  const site = siteOf(url);
  return site === null ? null : <SiteAccessControl threadRef={threadRef} site={site} />;
}

function SiteAccessControl({
  threadRef,
  site,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly site: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const policies = useEnvironmentSettings(
    threadRef.environmentId,
    (settings) => settings.browserSitePolicies,
  );
  const updateSettings = useUpdateEnvironmentSettings(threadRef.environmentId);
  const saved = policyFor(policies, site);
  // Holds the pick until the server's settings arrive, and lapses once they change from `from`.
  const [pick, setPick] = useState<{
    readonly site: string;
    readonly from: BrowserSitePolicy;
    readonly to: BrowserSitePolicy;
  } | null>(null);
  const shown = pick?.site === site && pick.from === saved ? pick.to : saved;
  const Icon = POLICY_ICON[shown];
  const label = gt`Site access`;

  const choose = (next: BrowserSitePolicy) => {
    if (next === shown) return;
    setPick({ site, from: saved, to: next });
    updateSettings(
      { browserSitePolicies: withSitePolicy(policies, site, next) },
      { onFailed: () => setPick(null) },
    );
  };

  return (
    <Popover>
      <Tooltip>
        <TooltipTrigger
          render={
            <PopoverTrigger
              render={<Button variant="ghost" size="icon-xs" type="button" aria-label={label} />}
            />
          }
        >
          <Icon />
        </TooltipTrigger>
        <TooltipPopup>{label}</TooltipPopup>
      </Tooltip>
      <PopoverPopup align="end" width="sm" padding="compact">
        <div className="flex w-full min-w-0 flex-col gap-2">
          <div className="flex min-w-0 items-center gap-2 text-sm font-medium">
            <PreviewFaviconIcon
              threadRef={threadRef}
              url={`https://${site}`}
              className="size-4 shrink-0"
            />
            <span className="truncate">{site}</span>
          </div>
          <ToggleGroup
            aria-label={label}
            className="w-full"
            value={[shown]}
            onValueChange={(next) => {
              const policy = browserSitePolicyFrom(next[0]);
              if (policy !== null) choose(policy);
            }}
          >
            {BROWSER_SITE_POLICIES.map((policy) => (
              <Toggle key={policy} value={policy} className="flex-1">
                {m(BROWSER_SITE_POLICY_LABELS[policy])}
              </Toggle>
            ))}
          </ToggleGroup>
        </div>
      </PopoverPopup>
    </Popover>
  );
}
