import type { RuntimeMode } from "@t3tools/contracts";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../test/render";
import { runtimeModeOptionList } from "./chat/runtimeModeConfig";
import { ComposerContextPermissions } from "./ComposerContextPermissions";

const options = runtimeModeOptionList();

// The draft strip's chip, as ChatView renders it: no composer footer on screen at all.
function StripPermissions(props: { onRuntimeModeChange?: (mode: RuntimeMode) => void }) {
  const [mode, setMode] = useState<RuntimeMode>("full-access");
  return (
    <>
      <ComposerContextPermissions
        runtimeMode={mode}
        runtimeModeOptions={options}
        onRuntimeModeChange={(next) => {
          props.onRuntimeModeChange?.(next);
          setMode(next);
        }}
      />
      <p role="status">{mode}</p>
    </>
  );
}

// Measured on 0.2.333 in a fresh profile: the chip said aria-haspopup="menu", had no
// aria-expanded, and a click, element.click() and focus+Enter all left role=menu at 0, because it
// asked the composer footer to open a control that is inert while no provider is connected.
it("opens the permissions menu from the chip itself", async () => {
  await using screen = await render(<StripPermissions />, { router: false });
  const trigger = screen.getByRole("button", { name: "Permissions: Full access" });

  await expect.element(trigger).toHaveAttribute("aria-haspopup", "menu");
  await expect.element(trigger).toHaveAttribute("aria-expanded", "false");

  await userEvent.click(trigger);
  await expect.element(trigger).toHaveAttribute("aria-expanded", "true");
  await expect.element(page.getByRole("menuitemradio", { name: "Supervised" })).toBeVisible();
});

it("picks a mode from the chip's menu and closes it", async () => {
  const onRuntimeModeChange = vi.fn();
  await using screen = await render(
    <StripPermissions onRuntimeModeChange={onRuntimeModeChange} />,
    {
      router: false,
    },
  );
  await userEvent.click(screen.getByRole("button", { name: "Permissions: Full access" }));
  await userEvent.click(page.getByRole("menuitemradio", { name: "Supervised" }));

  expect(onRuntimeModeChange).toHaveBeenCalledWith("approval-required");
  await expect.element(screen.getByRole("status")).toHaveTextContent("approval-required");
  await expect
    .element(page.getByRole("menuitemradio", { name: "Supervised" }))
    .not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("button", { name: "Permissions: Supervised" }))
    .toBeVisible();
});
