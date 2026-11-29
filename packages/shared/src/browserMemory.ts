import { siteOf } from "./browserSitePolicy.ts";

const BROWSER_MEMORY_TITLE_CHARS = 200;

/** A site on this machine or its network, which is the user's own work and not their browsing. */
const isPrivateHost = (site: string) =>
  site === "localhost" ||
  site.endsWith(".localhost") ||
  site.endsWith(".local") ||
  site.endsWith(".internal") ||
  /^[\d.]+$/u.test(site) ||
  site.includes(":");

/**
 * What browsing memory keeps of a visit: the page's address without its query or fragment, which
 * carry search terms, tokens and sign-in codes, and its title. Null for a page that is not a public
 * website. The page's content is never kept.
 */
export function browserMemoryEntryOf(
  url: string,
  title: string,
): { readonly url: string; readonly site: string; readonly title: string } | null {
  const site = siteOf(url);
  if (site === null || isPrivateHost(site)) return null;
  const parsed = new URL(url);
  if (parsed.username !== "" || parsed.password !== "") return null;
  return {
    url: `${parsed.protocol}//${parsed.host}${parsed.pathname}`,
    site,
    title: title.trim().slice(0, BROWSER_MEMORY_TITLE_CHARS),
  };
}
