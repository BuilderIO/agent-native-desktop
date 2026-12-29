import { shuffled } from "@agent-native/shell/storeShuffle";
import { Radio as RadioPrimitive } from "@base-ui/react/radio";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { useEffect, useId, useState } from "react";

import { isElectron } from "../../env";
import { trackDesktopEvent } from "../../lib/analytics";
import { cn } from "../../lib/utils";
import { rememberFirstPrompt } from "../../onboarding/firstPrompt";
import { installableGoals, type GoalApp } from "../../onboarding/goalApps";
import { getCatalogApp } from "../launcher/AppGet";
import { hasAppProvider } from "../launcher/installSession";
import styles from "../launcher/launcher-art.module.css";
import { useLibrary } from "../launcher/library";
import { StoreAppPromo } from "../launcher/StorePreview";
import { Button } from "../ui/button";
import { RadioGroup } from "../ui/radio-group";
import { Spinner } from "../ui/spinner";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { WelcomeFrame } from "./SimpleOnboardingPage";

/** The first-run step after connecting an AI, for the `goals` group. Setup is already saved. */
export function GoalsPage({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const router = useRouter();
  const heading = useId();
  // A finished install must not take its card away while the page is still open.
  // No goal should win only because it is first and preselected.
  const [goals] = useState(() => shuffled(installableGoals(), Math.floor(Math.random() * 2 ** 32)));
  const [goalId, setGoalId] = useState(goals[0]?.id);
  const [appId, setAppId] = useState(goals[0]?.apps[0]?.app.id);
  const { getting } = useLibrary();
  const goal = goals.find((entry) => entry.id === goalId);
  const choice = goal?.apps.find((entry) => entry.app.id === appId);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reports the first-run step to external analytics
  useEffect(() => {
    trackDesktopEvent(
      "onboarding.stage_viewed",
      { source: "welcome", stage: "goals", ...(goals[0] && { goal: goals[0].id }) },
      environmentId,
    );
  }, [environmentId, goals]);

  const openStore = () => navigate({ to: "/", hash: "store", replace: true });

  const get = async ({ app, prompt }: GoalApp) => {
    trackDesktopEvent(
      "onboarding.app_selected",
      { source: "welcome", appId: app.id, ...(goalId && { goal: goalId }) },
      environmentId,
    );
    rememberFirstPrompt(app.id, m(prompt));
    // Without a connected AI there is no install chat to move to. The Store shows that Get instead.
    if (!hasAppProvider()) await openStore();
    getCatalogApp(app, router, true);
  };

  return (
    <WelcomeFrame>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto bg-background">
        {isElectron ? (
          <WorkspacePageHeader electron className="pl-(--workspace-controls-left)" />
        ) : null}
        <div className="flex flex-1 flex-col items-center justify-center px-6 py-10">
          <div className="flex w-full max-w-4xl flex-col items-center">
            <h1
              id={heading}
              className="text-center text-2xl font-semibold tracking-tight text-foreground"
            >
              <T>What do you want to do?</T>
            </h1>
            <RadioGroup
              aria-labelledby={heading}
              className="mt-6"
              value={goalId}
              onValueChange={(value) => {
                const next = goals.find((entry) => entry.id === value);
                if (!next || next === goal) return;
                setGoalId(next.id);
                setAppId(next.apps[0]?.app.id);
                trackDesktopEvent(
                  "onboarding.goal_selected",
                  { source: "welcome", goal: next.id },
                  environmentId,
                );
              }}
            >
              <div className="flex flex-wrap justify-center gap-2">
                {goals.map(({ id, label }) => (
                  <RadioPrimitive.Root
                    key={id}
                    value={id}
                    className="flex h-9 cursor-pointer items-center rounded-full border border-border px-4 text-sm font-medium text-foreground outline-none hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring data-checked:border-foreground data-checked:bg-foreground data-checked:text-background"
                  >
                    {m(label)}
                  </RadioPrimitive.Root>
                ))}
              </div>
            </RadioGroup>
            <div className={cn(styles.choiceArea, "mt-6")}>
              <RadioGroup
                aria-label={gt`Apps`}
                value={appId}
                onValueChange={(value) => setAppId(String(value))}
              >
                <div className={styles.choices}>
                  {goal?.apps.map(({ app }) => (
                    <StoreAppPromo key={app.id} app={app} radio />
                  ))}
                </div>
              </RadioGroup>
            </div>
            {choice ? (
              <Button
                size="lg"
                className="mt-7"
                disabled={getting.includes(choice.app.id)}
                onClick={() => void get(choice)}
              >
                {getting.includes(choice.app.id) ? <Spinner /> : null}
                {gt`Get ${{ app: choice.app.name }}`}
              </Button>
            ) : null}
            <Button
              size="sm"
              variant="ghost-muted"
              className="mt-2"
              onClick={() => {
                trackDesktopEvent(
                  "onboarding.browse_all_clicked",
                  { source: "welcome" },
                  environmentId,
                );
                void openStore();
              }}
            >
              <T>Browse all apps</T>
            </Button>
          </div>
        </div>
      </div>
    </WelcomeFrame>
  );
}
