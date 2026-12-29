import { userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type ServerProvider } from "@t3tools/contracts/server";

import { render } from "../../../test/render";
import { ProviderEnvironmentSection, ProviderRecoveryNotice } from "./ProviderEnvironmentSection";

const savedSecret = {
  name: "FAKE_API_KEY",
  value: "",
  sensitive: true,
  valueRedacted: true,
} as const;

describe("ProviderEnvironmentSection saved secrets", () => {
  it("requires a replacement before renaming or unlocking a stored secret", async () => {
    const onChange = vi.fn();
    await using screen = await render(
      <ProviderEnvironmentSection environment={[savedSecret]} onChange={onChange} />,
    );
    const name = screen.getByRole("textbox", { name: "Environment variable name 1" });
    const value = screen.getByLabelText("Environment variable value 1");
    const lock = screen.getByRole("button", {
      name: "Mark environment variable FAKE_API_KEY as sensitive",
    });

    await expect.element(name).toBeDisabled();
    await expect.element(lock).toBeDisabled();
    await userEvent.fill(value, "unused-draft");
    await userEvent.clear(value);
    await userEvent.tab();
    expect(onChange).not.toHaveBeenCalled();
    await expect.element(name).toBeDisabled();
    await expect.element(lock).toBeDisabled();

    await userEvent.fill(value, "fake-replacement");
    await userEvent.tab();
    expect(onChange).toHaveBeenLastCalledWith([
      { ...savedSecret, value: "fake-replacement", valueRedacted: false },
    ]);
    await expect.element(name).toBeEnabled();
    await expect.element(lock).toBeEnabled();
    await userEvent.fill(name, "RENAMED_KEY");
    await userEvent.tab();
    await userEvent.click(
      screen.getByRole("button", { name: "Mark environment variable RENAMED_KEY as sensitive" }),
    );
    expect(onChange).toHaveBeenLastCalledWith([
      { name: "RENAMED_KEY", value: "fake-replacement", sensitive: false, valueRedacted: false },
    ]);
    await userEvent.click(
      screen.getByRole("button", { name: "Remove environment variable RENAMED_KEY" }),
    );
    expect(onChange).toHaveBeenLastCalledWith([]);
  });
});

describe("ProviderEnvironmentSection failed saves", () => {
  it("keeps the edit, says it was not saved, and saves it on retry", async () => {
    const saved = { name: "BASE_URL", value: "old", sensitive: false };
    const onChange = vi.fn(async () => false);
    await using screen = await render(
      <ProviderEnvironmentSection environment={[saved]} onChange={onChange} />,
    );
    const status = screen.getByRole("status");

    await userEvent.fill(screen.getByLabelText("Environment variable value 1"), "new");
    await userEvent.keyboard("{Enter}");
    await expect.element(status).toHaveTextContent("Not saved");
    await expect.element(screen.getByLabelText("Environment variable value 1")).toHaveValue("new");

    onChange.mockResolvedValue(true);
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onChange).toHaveBeenLastCalledWith([{ ...saved, value: "new", valueRedacted: false }]);
    await expect.element(status).toHaveTextContent("Saved");
  });
});

describe("ProviderEnvironmentSection external settings writes", () => {
  it("does not duplicate a redacted published row on the sibling reseed", async () => {
    const onChange = vi.fn();
    await using screen = await render(
      <ProviderEnvironmentSection environment={[]} onChange={onChange} />,
    );

    await userEvent.click(screen.getByRole("button", { name: "Add variable" }));
    await userEvent.fill(
      screen.getByRole("textbox", { name: "Environment variable name 1" }),
      "STORE_ME",
    );
    await userEvent.fill(screen.getByLabelText("Environment variable value 1"), "fake-secret");
    await userEvent.tab();
    expect(onChange).toHaveBeenLastCalledWith([
      { name: "STORE_ME", value: "fake-secret", sensitive: true, valueRedacted: false },
    ]);

    await userEvent.click(screen.getByRole("button", { name: "Add variable" }));
    await userEvent.type(
      screen.getByRole("textbox", { name: "Environment variable name 2" }),
      "UNPUBLISHED_ONE",
    );

    // The stored secret comes back redacted, so the rows reseed without matching the echo.
    await screen.rerender(
      <ProviderEnvironmentSection
        environment={[{ name: "STORE_ME", value: "", sensitive: true, valueRedacted: true }]}
        onChange={onChange}
      />,
    );

    await expect
      .element(screen.getByRole("textbox", { name: "Environment variable name 1" }))
      .toHaveValue("STORE_ME");
    await expect
      .element(screen.getByRole("textbox", { name: "Environment variable name 2" }))
      .toHaveValue("UNPUBLISHED_ONE");
  });

  it("keeps a half-typed value in its row when a variable above it is removed elsewhere", async () => {
    const onChange = vi.fn();
    const environment = [
      { name: "ALPHA", value: "1", sensitive: false },
      { name: "BETA", value: "2", sensitive: false },
      { name: "GAMMA", value: "3", sensitive: false },
    ];
    await using screen = await render(
      <ProviderEnvironmentSection environment={environment} onChange={onChange} />,
    );

    await userEvent.type(screen.getByLabelText("Environment variable value 2"), "X");
    await screen.rerender(
      <ProviderEnvironmentSection environment={environment.slice(1)} onChange={onChange} />,
    );

    const beta = screen.getByLabelText("Environment variable value 1");
    await expect.element(beta).toHaveValue("2X");
    await expect.element(beta).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    expect(onChange).toHaveBeenLastCalledWith([
      { name: "BETA", value: "2X", sensitive: false, valueRedacted: false },
      { name: "GAMMA", value: "3", sensitive: false },
    ]);
  });

  it("does not hand a half-typed value to a variable another tab renamed to its old name", async () => {
    const onChange = vi.fn();
    await using screen = await render(
      <ProviderEnvironmentSection
        environment={[
          { name: "ALPHA", value: "1", sensitive: false },
          { name: "BETA", value: "2", sensitive: false },
        ]}
        onChange={onChange}
      />,
    );

    await userEvent.fill(
      screen.getByRole("textbox", { name: "Environment variable name 1" }),
      "GAMMA",
    );
    await userEvent.keyboard("{Enter}");
    await userEvent.type(screen.getByLabelText("Environment variable value 1"), "X");
    await screen.rerender(
      <ProviderEnvironmentSection
        environment={[
          { name: "GAMMA", value: "1", sensitive: false },
          { name: "ALPHA", value: "2", sensitive: false },
        ]}
        onChange={onChange}
      />,
    );

    await expect.element(screen.getByLabelText("Environment variable value 1")).toHaveValue("1X");
    await expect.element(screen.getByLabelText("Environment variable value 2")).toHaveValue("2");
  });

  it("keeps a half-typed value on its own duplicate when another tab edits the first", async () => {
    const onChange = vi.fn();
    await using screen = await render(
      <ProviderEnvironmentSection
        environment={[
          { name: "DUP", value: "1", sensitive: false },
          { name: "DUP", value: "2", sensitive: false },
        ]}
        onChange={onChange}
      />,
    );

    await userEvent.type(screen.getByLabelText("Environment variable value 2"), "X");
    await screen.rerender(
      <ProviderEnvironmentSection
        environment={[
          { name: "DUP", value: "2", sensitive: false },
          { name: "DUP", value: "2", sensitive: false },
        ]}
        onChange={onChange}
      />,
    );

    await userEvent.keyboard("{Enter}");
    expect(onChange).toHaveBeenLastCalledWith([
      { name: "DUP", value: "2", sensitive: false },
      { name: "DUP", value: "2X", sensitive: false, valueRedacted: false },
    ]);
  });
});

const piProvider: ServerProvider = {
  instanceId: ProviderInstanceId.make("pi"),
  driver: ProviderDriverKind.make("pi"),
  installed: true,
  enabled: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-09-02T00:00:00.000Z",
  models: [],
  skills: [],
  slashCommands: [],
};

describe("ProviderRecoveryNotice", () => {
  it("guides a missing CLI and retries without installing anything", async () => {
    const onRetry = vi.fn();
    await using screen = await render(
      <ProviderRecoveryNotice
        provider={{ ...piProvider, installed: false, status: "error" }}
        onRetry={onRetry}
      />,
    );
    await expect.element(screen.getByText(/is not installed\. Install it yourself/)).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("tells a signed-out provider to sign in manually", async () => {
    await using screen = await render(
      <ProviderRecoveryNotice
        provider={{ ...piProvider, status: "warning", auth: { status: "unauthenticated" } }}
        onRetry={vi.fn()}
      />,
    );
    await expect.element(screen.getByText(/Nothing is signed in for you/)).toBeVisible();
  });

  it("points a failed health check at the binary path and disables Retry while running", async () => {
    await using screen = await render(
      <ProviderRecoveryNotice
        provider={{ ...piProvider, status: "error" }}
        onRetry={vi.fn()}
        isRetrying
      />,
    );
    await expect.element(screen.getByText(/Check the binary path/)).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Retry" })).toBeDisabled();
  });

  it("stays out of the way for a healthy provider", async () => {
    await using screen = await render(
      <ProviderRecoveryNotice provider={piProvider} onRetry={vi.fn()} />,
    );
    expect(screen.container.textContent).toBe("");
  });
});
