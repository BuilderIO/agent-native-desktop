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

it("shows no page-level sign-in box, keeps built-in rows as unverified and offers one Retry for a failed read", async () => {
  await using screen = await render(
    <ModsStore
      state={{ enabledStarterMods: ["mail-priority-inbox"], pausedStarterMods: [] }}
      signInRequired
      readOnly
      change={() => undefined}
    />,
  );
  await expect.element(screen.getByRole("button", { name: "Priority Inbox" })).toBeVisible();
  await expect.element(screen.getByText("Not verified")).toBeVisible();
  await expect.element(screen.getByText(/Sign in to a built-in app/)).not.toBeInTheDocument();
  const retries = screen.getByRole("button", { name: "Retry", exact: true });
  await expect.element(retries).toBeVisible();
  await retries.click();
  expect(reviewed.refresh).toHaveBeenCalledOnce();
});
