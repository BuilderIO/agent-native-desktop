import "~/index.css";
import { sourcePackages } from "@agent-native/shell/sourcePackages";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { StoreMods } from "./StoreMods";

vi.mock("./sourceClient", () => ({
  hasSource: true,
  hasT3: false,
  source: async () => ({
    reviewedStatus: {
      items: [
        {
          appId: "posthog",
          id: "posthog:" + sourcePackages["posthog-pin-baseline"].patchId,
          name: "PostHog",
          description: "",
          installed: false,
          canUndo: false,
          phase: "idle",
        },
      ],
      busy: false,
      canRetry: false,
    },
  }),
}));

it("opens the PostHog baseline listing on a desktop without Mac tools", async () => {
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <StoreMods query="pin baseline" onManage={vi.fn()} />
    </GTProvider>,
  );
  await screen.getByRole("button", { name: "Pin baseline", exact: true }).click();
  await expect.element(screen.getByRole("button", { name: "Get Pin baseline" })).toBeEnabled();
  await expect.element(screen.getByRole("group", { name: "Screenshots" })).toBeVisible();
});
