import type { BrowserSitePolicy } from "@t3tools/contracts/browserApproval";

export type BrowserSitePolicies = Readonly<Record<string, BrowserSitePolicy>>;

/**
 * The site a page belongs to, without `www.`, or null for a page that is not a website (the new tab
 * page, `about:blank`, a file). Those carry nothing the agent could read from or do to a site.
 */
export function siteOf(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  const host = parsed.hostname.toLowerCase().replace(/\.$/u, "");
  if (host === "") return null;
  return host.startsWith("www.") ? host.slice(4) : host;
}

/** Whether a host is a bare address, which has no parent domain to carry a rule. */
const isAddressHost = (site: string) => /^[\d.:[\]]+$/u.test(site);

/**
 * The user's rule for a site. A rule for `google.com` covers `mail.google.com`, the closest rule
 * wins, and a site with no rule asks.
 */
export function policyFor(policies: BrowserSitePolicies, site: string): BrowserSitePolicy {
  if (isAddressHost(site)) return policies[site] ?? "ask";
  const labels = site.split(".");
  for (let start = 0; start === 0 || labels.length - start >= 2; start += 1) {
    const rule = policies[labels.slice(start).join(".")];
    if (rule !== undefined) return rule;
  }
  return "ask";
}

/** `site` set to `policy`, keeping no rule of its own when the sites above it already say so. */
export function withSitePolicy(
  policies: BrowserSitePolicies,
  site: string,
  policy: BrowserSitePolicy,
): BrowserSitePolicies {
  const inherited = withoutSitePolicy(policies, site);
  return policyFor(inherited, site) === policy ? inherited : { ...inherited, [site]: policy };
}

export function withoutSitePolicy(
  policies: BrowserSitePolicies,
  site: string,
): BrowserSitePolicies {
  return Object.fromEntries(Object.entries(policies).filter(([host]) => host !== site));
}
