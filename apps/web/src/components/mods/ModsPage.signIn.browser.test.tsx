import "~/index.css";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { ModsStore } from "./ModsPage";

const { reviewed } = vi.hoisted(() => ({
  reviewed: {
    items: [],
    error: true,
    loading: false,
    busy: false,
    refresh: vi.fn(),
  },
}));
vi.mock("../launcher/useReviewedMods", () => ({ useReviewedMods: () => reviewed }));
vi.mock("../launcher/sourceClient", () => ({ hasSource: true, source: vi.fn() }));
vi.mock("../launcher/useAdaptationHost", () => ({
  useAdaptationHost: () => ({ local: { ready: false } }),
}));

it("keeps local rows, flags built-in app rows as unverified and retries both reads once", async () => {
  const retry = vi.fn();
  await using screen = await render(
    <ModsStore
      state={{ enabledStarterMods: ["mail-priority-inbox"], pausedStarterMods: [] }}
      issue="Sign in to a built-in app to check your installed mods."
      signInRequired
      retry={retry}
      readOnly
      change={() => undefined}
    />,
  );
  await expect.element(screen.getByRole("button", { name: "Priority Inbox" })).toBeVisible();
  await expect.element(screen.getByText("Not verified")).toBeVisible();
  const retries = screen.getByRole("button", { name: "Retry", exact: true });
  await expect.element(retries).toBeVisible();
  await retries.click();
  expect(retry).toHaveBeenCalledOnce();
  expect(reviewed.refresh).toHaveBeenCalledOnce();
});
