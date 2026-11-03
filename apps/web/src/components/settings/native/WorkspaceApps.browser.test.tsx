import type { EnvironmentId } from "@t3tools/contracts";
import {
  DESKTOP_ORIGIN_ALLOWLIST,
  DESKTOP_WORKSPACES,
  WorkspaceAppHost,
  WorkspaceAppLayout,
  AppCatalog,
  shellAppKey,
  useWorkspaceApp,
  openWorkspaceApp,
  resolveWorkspaceApps,
} from "@agent-native/shell";
import { expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../../test/render";

import "~/index.css";

// Component fixture, not Electron acceptance: a real webview guest never mounts
// in this browser, so the DOM element is an inert custom tag and the per-guest
// id is faked.
const closeWorkspaceApps = vi.fn(async () => true);
const closeWorkspaceApp = vi.fn(async () => true);
const entries = resolveWorkspaceApps(DESKTOP_WORKSPACES, DESKTOP_ORIGIN_ALLOWLIST).entries;

const guestIds = new WeakMap<Element, number>();
let nextGuestId = 1;
Object.defineProperty(HTMLElement.prototype, "getWebContentsId", {
  configurable: true,
  value(this: Element) {
    const existing = guestIds.get(this);
    if (existing !== undefined) return existing;
    const id = nextGuestId++;
    guestIds.set(this, id);
    return id;
  },
});

function installBridge() {
  Object.defineProperty(window, "desktopBridge", {
    configurable: true,
    value: {
      native: {
        closeWorkspaceApps,
        closeWorkspaceApp,
        onAppMemoryPressure: () => () => {},
      },
    },
  });
}

const getConfig = async (_environmentId: EnvironmentId, profileId: string) => ({
  partition: `persist:t3code-preview-agent-native-app-${profileId}`,
});

it("keeps Mail mounted while switching Mail to Calendar and back", async () => {
  installBridge();
  await using screen = await render(
    <WorkspaceAppHost environmentId={"env-1" as EnvironmentId} getConfig={getConfig} />,
    { router: false },
  );

  await act(async () => {
    await openWorkspaceApp(entries[0]!);
  });
  const mail = screen.container.querySelector("webview");
  expect(mail).not.toBeNull();
  const mailSrc = mail!.getAttribute("src");

  await act(async () => {
    await openWorkspaceApp(entries[1]!);
  });
  expect(screen.container.querySelectorAll("webview")).toHaveLength(2);

  // oxlint-disable-next-line t3code/no-wall-clock-in-tests -- this browser fixture measures the synchronous retained switch the design promises under 100ms.
  const started = performance.now();
  await act(async () => {
    await openWorkspaceApp(entries[0]!);
  });
  // oxlint-disable-next-line t3code/no-wall-clock-in-tests -- same measurement.
  expect(performance.now() - started).toBeLessThan(100);

  const active = [...screen.container.querySelectorAll("webview")].find(
    (element) => element.getAttribute("src") === mailSrc,
  );
  expect(active?.isSameNode(mail)).toBe(true);
  expect(active?.closest("[aria-hidden='true']")).toBeNull();
  expect(
    [...screen.container.querySelectorAll("webview")].filter(
      (element) => element.getAttribute("src") === mailSrc,
    ),
  ).toHaveLength(1);
  expect(closeWorkspaceApps).not.toHaveBeenCalled();
  expect(closeWorkspaceApp).not.toHaveBeenCalled();
});

function SelectedCatalog() {
  const selected = useWorkspaceApp();
  return (
    <AppCatalog
      entries={entries}
      onOpen={openWorkspaceApp}
      selectedKey={selected ? shellAppKey(selected) : null}
    />
  );
}

it("highlights the selected sidebar app for clicks and host selection changes", async () => {
  installBridge();
  await using screen = await render(<SelectedCatalog />, { router: false });
  const mail = screen.getByRole("button", { name: "Mail", exact: true });
  await mail.click();
  await expect.element(mail).toHaveAttribute("aria-current", "page");
  await expect.element(mail).toHaveClass("bg-sidebar-row-active");
  const calendar = screen.getByRole("button", { name: "Calendar", exact: true });
  await calendar.click();
  await expect.element(calendar).toHaveAttribute("aria-current", "page");
  await expect.element(mail).not.toHaveAttribute("aria-current");
  await act(async () => {
    await openWorkspaceApp(entries[0]!);
  });
  await expect.element(mail).toHaveAttribute("aria-current", "page");
  await expect.element(calendar).not.toHaveAttribute("aria-current");
});

it("renders an app with an older bridge without per-guest cache support", async () => {
  Object.defineProperty(window, "desktopBridge", {
    configurable: true,
    value: { native: { closeWorkspaceApps: async () => true } },
  });
  await using screen = await render(
    <WorkspaceAppHost environmentId={"env-1" as EnvironmentId} getConfig={getConfig} />,
    { router: false },
  );
  await act(async () => {
    await openWorkspaceApp(entries[1]!);
  });
  const guest = screen.container.querySelector("webview");
  expect(guest?.getAttribute("src")).toBe(entries[1]!.url);
});

it("fills the main column beside the sidebar when the retained guests are absolutely positioned", async () => {
  await using screen = await render(
    <div style={{ display: "flex", width: 1000 }}>
      <aside style={{ width: 240, flexShrink: 0 }} />
      <WorkspaceAppLayout>
        <div className="absolute inset-0" data-testid="retained-pane" />
      </WorkspaceAppLayout>
    </div>,
    { router: false },
  );
  const pane = screen.container.querySelector('[data-testid="retained-pane"]')!;
  expect(pane.getBoundingClientRect().width).toBe(760);
});
