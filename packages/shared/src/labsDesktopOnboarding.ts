import { parseUrl } from "./url.ts";

export const AGENT_NATIVE_DESKTOP_SCHEME = "agentnative-app";
const HANDOFF_URL = `${AGENT_NATIVE_DESKTOP_SCHEME}://app/labs-onboarding`;
const LABS_ORIGIN = "https://labs.agent-native.com";
const APPS_ORIGIN = "https://apps.agent-native.com";
const RESUME_PATH = "/connect-agent";
const MOUNTED_RESUME_PATH = `/dispatch${RESUME_PATH}`;

export function desktopOnboardingHref(resume: string): string {
  const link = new URL(HANDOFF_URL);
  link.searchParams.set("resume", resume);
  return link.href;
}

export function readDesktopOnboardingResume(value: string): string | null {
  const link = parseUrl(value);
  if (
    !link ||
    link.protocol !== `${AGENT_NATIVE_DESKTOP_SCHEME}:` ||
    link.host !== "app" ||
    link.pathname !== "/labs-onboarding" ||
    link.username ||
    link.password ||
    link.hash ||
    link.searchParams.size !== 1
  ) {
    return null;
  }
  const resume = parseUrl(link.searchParams.get("resume") ?? "");
  if (
    !resume ||
    (resume.origin !== LABS_ORIGIN && resume.origin !== APPS_ORIGIN) ||
    (resume.pathname !== RESUME_PATH && resume.pathname !== MOUNTED_RESUME_PATH) ||
    resume.username ||
    resume.password ||
    resume.hash ||
    resume.searchParams.size !== 1 ||
    resume.searchParams.get("step") !== "resume"
  ) {
    return null;
  }
  // Apps is a public alias. The workspace pane owns the canonical Labs session.
  return `${LABS_ORIGIN}${MOUNTED_RESUME_PATH}?step=resume`;
}
