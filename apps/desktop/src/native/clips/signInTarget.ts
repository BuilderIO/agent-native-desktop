import type { SignInProvider } from "./SettingsBackend.ts";

/** The hosted Clips sign-in page. A chosen provider rides along so the page starts it on arrival. */
export function clipsSignInTarget(appUrl: string, provider?: SignInProvider): URL {
  if (!provider) return new URL(appUrl);
  const target = new URL("/sign-in", appUrl);
  target.searchParams.set("signin_provider", provider);
  return target;
}
