import * as NodeChildProcess from "node:child_process";
import { desktopOnboardingHref } from "../../packages/shared/src/labsDesktopOnboarding.ts";

const plist = process.argv[2];
if (!plist) throw new Error("Expected the shipped desktop app's Info.plist path.");

const urlTypes = JSON.parse(
  NodeChildProcess.execFileSync(
    "plutil",
    ["-extract", "CFBundleURLTypes", "json", "-o", "-", plist],
    {
      encoding: "utf8",
    },
  ),
) as Array<{ CFBundleURLSchemes?: string[] }>;
const registered = new Set(urlTypes.flatMap((type) => type.CFBundleURLSchemes ?? []));
const workspaceOrigins = ["https://labs.agent-native.com", "https://apps.agent-native.com"];

async function publicSource(origin: string, path: string): Promise<string> {
  const response = await fetch(new URL(path, origin), {
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`${origin}${path} returned HTTP ${response.status}.`);
  return response.text();
}

async function deployedLinks(origin: string): Promise<string[]> {
  // The public shell includes the actual route bundles even when the experiment is off.
  const markup = await publicSource(origin, "/dispatch/connect-agent");
  const assets = new Set(markup.match(/\/dispatch\/assets\/connect-agent-[\w-]+\.js/g));
  const scripts = await Promise.all([...assets].map((path) => publicSource(origin, path)));
  const links = scripts.flatMap(
    (script) => script.match(/[a-z][\w+.-]*:\/\/app\/labs-onboarding/gi) ?? [],
  );
  if (!links.length)
    throw new Error(`No onboarding handoff was found in the served assets at ${origin}.`);
  return links;
}

for (const origin of workspaceOrigins) {
  const expected = desktopOnboardingHref(`${origin}/dispatch/connect-agent?step=resume`);
  const emitted = process.argv.includes("--deployed") ? await deployedLinks(origin) : [];
  for (const link of new Set([expected, ...emitted])) {
    const scheme = new URL(link).protocol.slice(0, -1);
    if (!registered.has(scheme)) {
      throw new Error(
        `Shipped Info.plist does not register the ${scheme} onboarding scheme emitted for ${origin}.`,
      );
    }
  }
}
console.log("Shipped Info.plist registers every verified onboarding link scheme.");
