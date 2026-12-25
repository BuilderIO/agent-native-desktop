import "~/index.css";
import {
  cancelGuestFrameFocus,
  hasPendingGuestFrameFocus,
  requestGuestFrameFocus,
} from "@agent-native/shell/workspaceAppFocus";
import { useRef } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import {
  isConfirmDialogActive,
  requestConfirmDialog,
  resetConfirmDialogForTests,
} from "~/confirmDialog";
import { act, render } from "../../../test/render";
import { ConfirmDialogHost } from "../ConfirmDialogHost";

describe("dialog initial focus", () => {
  it.each([
    {
      label: "destructive opt-in",
      options: { variant: "destructive", initialFocus: "confirm", confirmLabel: "Uninstall" },
      focused: "Cancel",
      confirmed: false,
    },
    { label: "opt-in", options: { initialFocus: "confirm" }, focused: "Confirm", confirmed: true },
  ] as const)(
    "focuses $focused for a $label confirmation",
    async ({ label, options, focused, confirmed }) => {
      resetConfirmDialogForTests();
      await using _screen = await render(<ConfirmDialogHost />);
      let confirmation: Promise<boolean> | undefined;
      await act(() => {
        confirmation = requestConfirmDialog(
          label === "destructive opt-in" ? "Uninstall Excalidraw?" : "Continue?",
          options,
        );
      });

      await expect.element(page.getByRole("button", { name: focused, exact: true })).toHaveFocus();
      if (label === "destructive opt-in") {
        await expect.element(page.getByRole("button", { name: "Uninstall" })).toBeVisible();
      }
      await userEvent.keyboard("{Enter}");
      await expect(confirmation).resolves.toBe(confirmed);
    },
  );
});

describe("confirm dialog final focus", () => {
  it("keeps typing in a text field focused by a confirmed action after the closing animation finishes", async () => {
    resetConfirmDialogForTests();
    let confirmation: Promise<boolean> | undefined;
    function Harness() {
      const inputRef = useRef<HTMLTextAreaElement>(null);
      return (
        <>
          <button
            type="button"
            onClick={() => {
              confirmation = requestConfirmDialog("Remove item?");
              void confirmation?.then((confirmed) => {
                if (confirmed) inputRef.current?.focus();
              });
            }}
          >
            Trigger
          </button>
          <textarea ref={inputRef} aria-label="Message" />
          <ConfirmDialogHost />
        </>
      );
    }

    await using _screen = await render(<Harness />);
    const trigger = page.getByRole("button", { name: "Trigger", exact: true });
    const textarea = page.getByRole("textbox", { name: "Message" });
    await userEvent.click(trigger);

    const confirm = page.getByRole("button", { name: "Confirm", exact: true });
    await expect.element(confirm).toBeVisible();
    await userEvent.click(confirm);
    await expect(confirmation).resolves.toBe(true);
    await expect.element(textarea).toHaveFocus();

    await userEvent.keyboard("hi");

    // Wait until the 200 ms closing transition finishes, the popup unmounts from the DOM,
    // and Base UI's finalFocus has run before continuing to type.
    await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();
    await vi.waitFor(() => {
      expect(document.querySelector("[data-confirm-dialog-popup]")).toBeNull();
      expect(isConfirmDialogActive()).toBe(false);
    });
    await expect.element(textarea).toHaveFocus();

    await userEvent.keyboard("!");
    await expect.element(textarea).toHaveValue("hi!");
  });

  it("returns focus to the trigger when the dialog closes without moving focus elsewhere", async () => {
    resetConfirmDialogForTests();
    let confirmation: Promise<boolean> | undefined;
    function Harness() {
      return (
        <>
          <button
            type="button"
            onClick={() => {
              confirmation = requestConfirmDialog("Continue?");
            }}
          >
            Trigger
          </button>
          <ConfirmDialogHost />
        </>
      );
    }

    await using _screen = await render(<Harness />);
    const trigger = page.getByRole("button", { name: "Trigger", exact: true });
    await userEvent.click(trigger);

    const cancel = page.getByRole("button", { name: "Cancel", exact: true });
    await expect.element(cancel).toBeVisible();
    await userEvent.click(cancel);
    await expect(confirmation).resolves.toBe(false);

    await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();
    await vi.waitFor(() => {
      expect(document.querySelector("[data-confirm-dialog-popup]")).toBeNull();
      expect(isConfirmDialogActive()).toBe(false);
    });
    await expect.element(trigger).toHaveFocus();
  });

  it("does not return focus to the trigger while a guest focus wish is still pending", async () => {
    resetConfirmDialogForTests();
    let confirmation: Promise<boolean> | undefined;
    function Harness() {
      return (
        <>
          <button
            type="button"
            onClick={() => {
              confirmation = requestConfirmDialog("Close other tabs?");
              void confirmation?.then((confirmed) => {
                if (confirmed) requestGuestFrameFocus("figcraft");
              });
            }}
          >
            Trigger
          </button>
          <ConfirmDialogHost />
        </>
      );
    }

    try {
      await using _screen = await render(<Harness />);
      const trigger = page.getByRole("button", { name: "Trigger", exact: true });
      await userEvent.click(trigger);

      const confirm = page.getByRole("button", { name: "Confirm", exact: true });
      await expect.element(confirm).toBeVisible();
      await userEvent.click(confirm);
      await expect(confirmation).resolves.toBe(true);

      await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();
      await vi.waitFor(() => {
        expect(document.querySelector("[data-confirm-dialog-popup]")).toBeNull();
        expect(isConfirmDialogActive()).toBe(false);
      });
      await expect.element(trigger).not.toHaveFocus();
      expect(hasPendingGuestFrameFocus("figcraft")).toBe(true);
    } finally {
      cancelGuestFrameFocus();
    }
  });
});
