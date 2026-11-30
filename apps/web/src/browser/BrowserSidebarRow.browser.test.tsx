import { expect, it, vi } from "vite-plus/test";
import { GTProvider } from "gt-react";

import { render } from "../../test/render";

import "~/index.css";

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useRouter: () => ({}),
}));
vi.mock("../composerDraftStore", () => ({
  useComposerDraftStore: (selector: (store: { getDraftSession: () => undefined }) => unknown) =>
    selector({ getDraftSession: () => undefined }),
}));
vi.mock("../hooks/useShownThreadRouteTarget", () => ({
  useShownThreadRouteTarget: () => ({ shownTarget: null }),
}));
vi.mock("../hooks/useHandleNewThread", () => ({ useNewThreadHandler: () => vi.fn() }));
vi.mock("../hooks/useScratchProject", () => ({ useScratchProject: () => ({}) }));
vi.mock("../hooks/useSettings", () => ({
  usePrimarySettings: (selector: (settings: { aiBrowserEnabled: boolean }) => unknown) =>
    selector({ aiBrowserEnabled: true }),
}));
vi.mock("../state/entities", () => ({ useThreadShell: () => undefined }));
vi.mock("./browserController", () => ({ createBrowserController: () => ({ open: vi.fn() }) }));
vi.mock("./browserOrigin", () => ({ isBrowserOrigin: () => false }));

import { BrowserSidebarRow } from "./BrowserSidebarRow";

it("renders the Browser row without a shortcut hint", async () => {
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <BrowserSidebarRow />
    </GTProvider>,
    { router: false },
  );

  const browser = screen.getByRole("button", { name: "Browser", exact: true }).element();
  expect(browser.textContent).toBe("Browser");
  expect(browser.textContent).not.toContain("⌥⌘C");
});
