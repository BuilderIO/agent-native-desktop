import type { ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import type { OnboardingApp, OnboardingGoal } from "@t3tools/contracts/telemetry";
import { msg } from "gt-react";

import { canGet, canLaunch, editors, isAppInstalled } from "~/components/launcher/library";

/** With fewer goals than this left, the page is no real choice. */
const MIN_GOALS = 3;

// Every prompt has to work in a new, empty app. The agent can draw in Excalidraw. A downloaded
// FigCraft or PhotoCraft has no canvas for it, and their mods start with a long source build, so
// those ask for steps to follow. The rest ask for text to paste or for one listed mod.
const goals: readonly {
  readonly id: OnboardingGoal;
  readonly label: string;
  readonly apps: Readonly<Partial<Record<OnboardingApp, string>>>;
}[] = [
  {
    id: "diagram",
    label: msg("Draw a diagram"),
    apps: {
      excalidraw: msg(
        "Draw a flowchart of how we ship: sketch, prototype, check if it's ready, then ship it or get feedback.",
      ),
      mermaid: msg(
        "Write a Mermaid flowchart for signing in, including a forgotten password, that I can paste into the editor.",
      ),
      drawdb: msg(
        "Write the SQL tables for a small bookshop with books, authors and orders, and show me how to import them here.",
      ),
    },
  },
  {
    id: "photo",
    label: msg("Edit a photo"),
    apps: {
      photocraft: msg(
        "Show me step by step how to make a Summer Market poster here, with a coral background, a big yellow sun and a bold title.",
      ),
      lightcraft: msg(
        "Which sliders brighten a dark photo without washing out the sky? List them in the order I should move them.",
      ),
      squoosh: msg("Install the Crop freely mod so I can crop an image before I compress it."),
    },
  },
  {
    id: "design",
    label: msg("Design a screen"),
    apps: {
      figcraft: msg(
        "Show me step by step how to design a phone sign-in screen here, with email, password and a Continue button.",
      ),
      opendesign: msg(
        "Install the Check tap targets mod so I can find buttons that are too small to tap.",
      ),
      openpencil: msg("Install the Compare gaps mod so I can spot uneven spacing between cards."),
    },
  },
  {
    id: "code",
    label: msg("Write code"),
    apps: {
      "code-server": msg(
        "Install the Vertical Tabs mod so I can search my open files in a sidebar.",
      ),
      zed: msg("Install the Cursor mode mod so Zed looks and works like Cursor."),
      ghostty: msg(
        "Suggest a command that lists the ten biggest files in my Downloads folder, and explain each part.",
      ),
    },
  },
];

export type GoalApp = { readonly app: ArtcraftApp; readonly prompt: string };

/** What this device can get, in page order. Empty when too little is left to choose from. */
export function installableGoals() {
  const available = goals
    .map(({ id, label, apps }) => ({
      id,
      label,
      apps: Object.entries(apps).flatMap(([appId, prompt]): GoalApp[] => {
        const app = editors.find((entry) => entry.id === appId);
        return app && canLaunch(app) && canGet(app) && !isAppInstalled(appId)
          ? [{ app, prompt }]
          : [];
      }),
    }))
    .filter((goal) => goal.apps.length > 0);
  return available.length < MIN_GOALS ? [] : available;
}
