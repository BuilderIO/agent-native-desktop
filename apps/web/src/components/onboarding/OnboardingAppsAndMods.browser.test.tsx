import "@fontsource-variable/inter";
import "../../index.css";

import { describe, expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { OnboardingAppsStep } from "./OnboardingAppsStep";
import { OnboardingModsStep } from "./OnboardingModsStep";
import { DEFAULT_SELECTED_APP_IDS, DEFAULT_SELECTED_MOD_IDS } from "./starterCatalog";

describe("OnboardingAppsStep", () => {
  it("pre-selects Beta apps with alternative descriptions and reveals Alpha apps", async () => {
    const toggled: string[] = [];
    const selected = new Set(DEFAULT_SELECTED_APP_IDS);
    await using screen = await render(
      <OnboardingAppsStep
        selectedAppIds={selected}
        busy={false}
        onToggleApp={(id) => toggled.push(id)}
        onBack={() => {}}
        onContinue={() => {}}
        onSkip={() => {}}
      />,
    );

    expect(
      screen.container
        .querySelector('[data-onboarding-app="mail-2"]')
        ?.getAttribute("aria-pressed"),
    ).toBe("true");
    expect(
      screen.container
        .querySelector('[data-onboarding-app="analytics-2"]')
        ?.getAttribute("aria-pressed"),
    ).toBe("true");
    expect(screen.container.textContent).toContain("Notion alternative");
    expect(screen.container.textContent).toContain("Linear alternative");
    expect(screen.container.textContent).toContain("Hex alternative");
    expect(screen.container.querySelector('[data-onboarding-app="crm-2"]')).toBeNull();
    expect(screen.container.querySelector('[data-onboarding-app="slack-2"]')).toBeNull();
    expect(screen.container.textContent).toContain("Continue with 6 apps");

    await screen.getByRole("button", { name: /Early previews/i }).click();

    expect(
      screen.container.querySelector('[data-onboarding-app="crm-2"]')?.getAttribute("aria-pressed"),
    ).toBe("false");
    expect(
      screen.container
        .querySelector('[data-onboarding-app="slack-2"]')
        ?.getAttribute("aria-pressed"),
    ).toBe("false");
    expect(screen.container.textContent).toContain("Attio alternative");
    expect(screen.container.textContent).toContain("Slack alternative");

    await screen.getByRole("button", { name: /Mail/i }).click();
    expect(toggled).toEqual(["mail-2"]);
  });
});

describe("OnboardingModsStep", () => {
  it("filters starter mods to selected apps and toggles split reading pane", async () => {
    const toggled: string[] = [];
    const selectedApps = new Set(["mail-2", "calendar-2", "meeting-notes-2"]);
    const selectedMods = new Set(DEFAULT_SELECTED_MOD_IDS);

    await using screen = await render(
      <OnboardingModsStep
        selectedAppIds={selectedApps}
        selectedModIds={selectedMods}
        busy={false}
        onToggleMod={(id) => toggled.push(id)}
        onBack={() => {}}
        onFinish={() => {}}
        onSkip={() => {}}
      />,
    );

    expect(
      screen.container.querySelector('[data-onboarding-mod="mail-priority-inbox"]'),
    ).not.toBeNull();
    expect(
      screen.container.querySelector('[data-onboarding-mod="mail-split-pane"]'),
    ).not.toBeNull();
    expect(
      screen.container.querySelector('[data-onboarding-mod="calendar-focus-blocks"]'),
    ).not.toBeNull();
    expect(
      screen.container.querySelector('[data-onboarding-mod="calendar-meeting-briefs"]'),
    ).not.toBeNull();
    expect(
      screen.container.querySelector('[data-onboarding-mod="meetings-to-tasks"]'),
    ).not.toBeNull();
    expect(
      screen.container.querySelector('[data-onboarding-mod="mail-compose-dock"]'),
    ).not.toBeNull();
    expect(
      screen.container.querySelector('[data-onboarding-mod="slack-priority-feed"]'),
    ).toBeNull();
    expect(screen.container.textContent).toContain("Start with 2 mods");

    await screen.container
      .querySelector<HTMLButtonElement>('[data-onboarding-mod="mail-split-pane"]')
      ?.click();
    expect(toggled).toEqual(["mail-split-pane"]);
  });
});
