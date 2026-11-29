/** Web pages handed over from outside the app open in the browser; files and everything else keep their own routes. */
export function linkGoesToBrowser(url: string, browserEnabled: boolean): boolean {
  return browserEnabled && /^https?:\/\//i.test(url);
}
