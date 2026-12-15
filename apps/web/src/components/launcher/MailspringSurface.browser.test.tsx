import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { MailspringDetailMods, MailspringSurface } from "./MailspringSurface";

const source = vi.hoisted(() => vi.fn());

vi.mock("./sourceClient", () => ({ hasT3: true, hasSource: true, source }));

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
      <MailspringDetailMods />
    </GTProvider>,
  );

  await expect.element(screen.getByText("Built from 1.26.2 · Engine verified")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Open Mailspring" })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Revert my edits" })).toBeDisabled();
  const agents = screen.getByRole("switch", { name: "Allow local agents to read mail" }).first();
  await agents.click();
  await expect.element(screen.getByText("Read-only").first()).toBeVisible();
  expect(source).toHaveBeenCalledWith({ action: "mailspringSetAgents", enabled: true });

  await screen.getByRole("button", { name: "Open Mailspring" }).click();
  expect(source).toHaveBeenCalledWith({ action: "mailspringLaunch", enabled: true });
  await expect
    .element(screen.getByRole("switch", { name: "Allow local agents to read mail" }).first())
    .toBeDisabled();
});

it("offers Get when nothing is installed and never claims a verified engine", async () => {
  source.mockReset();
  source.mockResolvedValue({
    mailspring: { ...status, installed: false, engineVerified: false, sourcePath: null },
  });
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <MailspringSurface />
    </GTProvider>,
  );
  await expect.element(screen.getByRole("button", { name: "Get Mailspring" })).toBeVisible();
  await expect.element(screen.getByText(/Engine verified/)).not.toBeInTheDocument();
});
