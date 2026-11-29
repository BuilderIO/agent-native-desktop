import { BROWSER_ORIGIN_APP } from "@t3tools/contracts";

export { BROWSER_ORIGIN_APP };

export const isBrowserOrigin = (originApp: string | null | undefined): boolean =>
  originApp === BROWSER_ORIGIN_APP;
