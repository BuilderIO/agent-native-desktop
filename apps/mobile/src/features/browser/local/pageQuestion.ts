import { displayHost, libraryUrl } from "@t3tools/shared/browserLibrary";

const MAX_TITLE_LENGTH = 160;

const cleanTitle = (title: string) =>
  title
    .replace(/\p{Cc}+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_TITLE_LENGTH);

/**
 * What a draft question about a page starts with: the page's title and address, so the user sees
 * exactly what the agent will be told. Null for a page the library does not keep (about:, file:).
 */
export function pageQuestionDraft(
  page: { readonly url: string; readonly title: string },
  lead: string,
): string | null {
  const url = libraryUrl(page.url);
  if (url === null) return null;
  const title = cleanTitle(page.title) || displayHost(url);
  return `${lead}\n${title}\n${url}\n\n`;
}

export function pageQuestionTitle(page: { readonly url: string; readonly title: string }): string {
  return cleanTitle(page.title) || displayHost(page.url);
}
