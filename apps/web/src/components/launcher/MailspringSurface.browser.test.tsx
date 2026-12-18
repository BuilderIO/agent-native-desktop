import "../../../test/storeAgent";
import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { MailspringDetailMods, MailspringSurface } from "./MailspringSurface";

const source = vi.hoisted(() => vi.fn());

const confirm = vi.hoisted(() => vi.fn());

vi.mock("./sourceClient", () => ({ hasT3: true, hasSource: true, source }));
vi.mock("~/confirmDialog", () => ({ requestConfirmDialog: confirm }));

const status = {
  supported: true,
  installed: true,
  version: "1.26.2",
  commit: "4de23b01338843c07615238d12de1931ff54680c",
  license: "GPL-3.0",
  sourcePath: "/tmp/mailspring/source",
  profilePath: "/tmp/mailspring/profile",
  running: false,
  engineVerified: true,
  modEnabled: true,
  modVersion: "1.0.0",
  agentsEnabled: false,
  agentsPort: null,
  agentsConnected: false,
  restartNeeded: false,
  sourceChanged: false,
};

it("shows the verified build, launches with the mod and turns local agents on only while closed", async () => {
  source.mockReset();
  source.mockImplementation(async (req: { action: string; enabled?: boolean }) => {
    if (req.action === "mailspringSetAgents")
      return {
        mailspring: { ...status, agentsEnabled: req.enabled === true, agentsPort: 54841 },
      };
    if (req.action === "mailspringLaunch") return { mailspring: { ...status, running: true } };
    return { mailspring: status };
  });

  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <MailspringSurface />
    </GTProvider>,
  );

  await expect.element(screen.getByText("Built from 1.26.2 · Engine verified")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Open Mailspring" })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Revert my edits" })).toBeDisabled();
  confirm.mockResolvedValueOnce(true);
  const agents = screen.getByRole("button", { name: "Get Read-only mail assistant" });
  await agents.click();
  await expect
    .element(screen.getByRole("button", { name: "Manage Read-only mail assistant" }))
    .toBeVisible();
  expect(source).toHaveBeenCalledWith({ action: "mailspringSetAgents", enabled: true });

  await screen.getByRole("button", { name: "Open Mailspring" }).click();
  expect(source).toHaveBeenCalledWith({ action: "mailspringLaunch", enabled: true });
  await expect
    .element(screen.getByRole("button", { name: "Get Read-only mail assistant" }))
    .toBeDisabled();
});

it("keeps a missing legacy Mailspring install read-only and refreshes without reinstalling", async () => {
  source.mockReset();
  source.mockResolvedValue({
    mailspring: { ...status, installed: false, engineVerified: false, sourcePath: null },
  });
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <MailspringSurface />
    </GTProvider>,
  );
  await expect.element(screen.getByText("Not installed")).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Get Mailspring" }))
    .not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Refresh" }).click();
  expect(source.mock.calls).toEqual([
    [{ action: "mailspringStatus" }],
    [{ action: "mailspringStatus" }],
  ]);
  await expect.element(screen.getByText(/Engine verified/)).not.toBeInTheDocument();
});

it("says Connected while agents can reach the open Mailspring and lets the user turn it off at once", async () => {
  source.mockReset();
  const live = {
    ...status,
    running: true,
    agentsEnabled: true,
    agentsPort: 54841,
    agentsConnected: true,
  };
  source.mockImplementation(async (req: { action: string; enabled?: boolean }) =>
    req.action === "mailspringSetAgents"
      ? {
          mailspring: {
            ...live,
            agentsEnabled: false,
            agentsPort: null,
            agentsConnected: false,
            restartNeeded: true,
          },
        }
      : { mailspring: live },
  );
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <MailspringSurface />
    </GTProvider>,
  );
  await expect.element(screen.getByText(/^Connected\./)).toBeVisible();
  const agents = screen.getByRole("button", { name: "Manage Read-only mail assistant" });
  await expect.element(agents).toBeEnabled();
  await agents.click();
  await page.getByRole("menuitem", { name: "Uninstall mod", exact: true }).click();
  expect(source).toHaveBeenCalledWith({ action: "mailspringSetAgents", enabled: false });
  await expect.element(screen.getByText(/^Connected\./)).not.toBeInTheDocument();
});

it("shows Mailspring mods as Store cards and asks before letting agents read mail", async () => {
  source.mockReset();
  confirm.mockReset();
  let agents = false;
  source.mockImplementation(async (req: { action: string; enabled?: boolean }) => {
    if (req.action === "mailspringSetAgents") agents = req.enabled === true;
    return { mailspring: { ...status, agentsEnabled: agents } };
  });
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <MailspringDetailMods />
    </GTProvider>,
  );
  await expect.element(screen.getByRole("switch")).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Manage Mail commands" })).toBeEnabled();
  await screen.getByRole("button", { name: "Mail commands", exact: true }).click();
  await expect
    .element(
      screen.getByRole("img", {
        name: "Mailspring's Mail commands palette listing mail actions screenshot 1 of 2",
        exact: true,
      }),
    )
    .toBeVisible();
  await screen.getByRole("button", { name: "Back to mods" }).click();

  confirm.mockResolvedValueOnce(false);
  await screen.getByRole("button", { name: "Get Read-only mail assistant" }).click();
  await expect
    .element(screen.getByRole("button", { name: "Get Read-only mail assistant" }))
    .toBeEnabled();
  expect(source).not.toHaveBeenCalledWith({ action: "mailspringSetAgents", enabled: true });

  confirm.mockResolvedValueOnce(true);
  await screen.getByRole("button", { name: "Get Read-only mail assistant" }).click();
  await expect
    .element(screen.getByRole("button", { name: "Manage Read-only mail assistant" }))
    .toBeEnabled();
  expect(source).toHaveBeenCalledWith({ action: "mailspringSetAgents", enabled: true });
  await screen.getByRole("button", { name: "Manage Read-only mail assistant" }).click();
  await page.getByRole("menuitem", { name: "Uninstall mod", exact: true }).click();
  await expect
    .element(screen.getByRole("button", { name: "Get Read-only mail assistant" }))
    .toBeEnabled();
  expect(confirm).toHaveBeenCalledTimes(2);
});

it("keeps Get unavailable while Mailspring is open or not installed", async () => {
  source.mockReset();
  source.mockResolvedValue({ mailspring: { ...status, running: true, modEnabled: false } });
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <MailspringDetailMods />
    </GTProvider>,
  );
  await expect
    .element(screen.getByRole("button", { name: "Get Read-only mail assistant" }))
    .toBeDisabled();
  await expect.element(screen.getByRole("button", { name: "Get Mail commands" })).toBeEnabled();
});

it.each([
  ["Split inbox", "split-inbox", "splitInboxEnabled", "Split inbox"],
  [
    "Check recipients",
    "check-recipients",
    "checkRecipientsEnabled",
    "Reply recipients in Mailspring",
  ],
] as const)(
  "opens %s from the Store and toggles only that extension",
  async (name, slug, flag, alt) => {
    source.mockReset();
    const modId = `mailspring-${slug}`;
    source.mockImplementation(async (req: { enabled?: boolean; modId?: string }) => ({
      mailspring: { ...status, [flag]: req.modId === modId && req.enabled },
    }));
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <MailspringDetailMods />
      </GTProvider>,
    );
    await screen.getByRole("button", { name, exact: true }).click();
    await expect
      .element(screen.getByRole("img", { name: `${alt} screenshot 1 of 2` }))
      .toBeVisible();
    await screen.getByRole("button", { name: `Get ${name}` }).click();
    await vi.waitFor(() =>
      expect(source).toHaveBeenCalledWith({ action: "mailspringSetMod", modId, enabled: true }),
    );
    await screen.getByRole("button", { name: `Manage ${name}` }).click();
    await page.getByRole("menuitem", { name: "Uninstall mod", exact: true }).click();
    expect(source).toHaveBeenCalledWith({ action: "mailspringSetMod", modId, enabled: false });
    await expect.element(screen.getByRole("button", { name: `Get ${name}` })).toBeEnabled();
  },
);

it("installs and removes Follow-up nudges via mailspringSetMod", async () => {
  source.mockReset();
  let smartFollowupsEnabled = false;
  source.mockImplementation(async (req: { action: string; enabled?: boolean; modId?: string }) => {
    if (req.action === "mailspringSetMod" && req.modId === "mailspring-smart-followups") {
      smartFollowupsEnabled = req.enabled === true;
    }
    return { mailspring: { ...status, smartFollowupsEnabled } };
  });
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <MailspringDetailMods />
    </GTProvider>,
  );

  await screen.getByRole("button", { name: "Get Follow-up nudges" }).click();
  await vi.waitFor(() =>
    expect(source).toHaveBeenCalledWith({
      action: "mailspringSetMod",
      enabled: true,
      modId: "mailspring-smart-followups",
    }),
  );
  await expect
    .element(screen.getByRole("button", { name: "Manage Follow-up nudges" }))
    .toBeEnabled();

  await screen.getByRole("button", { name: "Manage Follow-up nudges" }).click();
  await page.getByRole("menuitem", { name: "Uninstall mod", exact: true }).click();
  expect(source).toHaveBeenCalledWith({
    action: "mailspringSetMod",
    enabled: false,
    modId: "mailspring-smart-followups",
  });
  await expect.element(screen.getByRole("button", { name: "Get Follow-up nudges" })).toBeEnabled();
});
