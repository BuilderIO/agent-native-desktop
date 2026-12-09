import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";
import {
  desktopOnboardingHref,
  readDesktopOnboardingResume,
} from "../../packages/shared/src/labsDesktopOnboarding.ts";

const labsResume = "https://labs.agent-native.com/dispatch/connect-agent?step=resume";

NodeTest.test("resumes Dispatch in the canonical Labs workspace", () => {
  for (const destination of [
    labsResume,
    "https://labs.agent-native.com/connect-agent?step=resume",
    "https://apps.agent-native.com/dispatch/connect-agent?step=resume",
  ]) {
    NodeAssert.equal(readDesktopOnboardingResume(desktopOnboardingHref(destination)), labsResume);
  }
});

NodeTest.test("accepts only the Agent-Native handoff for the exact workspace resume route", () => {
  const valid = desktopOnboardingHref(labsResume);
  for (const link of [
    valid.replace("agentnative-app:", "t3code:"),
    valid.replace("//app/", "//other/"),
    valid.replace("/labs-onboarding?", "/other?"),
    `${valid}&resume=${encodeURIComponent(labsResume)}`,
    `${valid}#extra`,
    ...[
      "http://labs.agent-native.com/dispatch/connect-agent?step=resume",
      "https://labs.agent-native.com.example.test/dispatch/connect-agent?step=resume",
      "https://user@labs.agent-native.com/dispatch/connect-agent?step=resume",
      "https://labs.agent-native.com/other/connect-agent?step=resume",
      "https://labs.agent-native.com/dispatch/connect-agent?step=resume&next=/settings",
      "https://labs.agent-native.com/dispatch/connect-agent?step=resume#extra",
    ].map(desktopOnboardingHref),
  ]) {
    NodeAssert.equal(readDesktopOnboardingResume(link), null);
  }
});
