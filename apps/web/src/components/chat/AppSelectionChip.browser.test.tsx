import { GTProvider } from "gt-react";
import { expect, it } from "vite-plus/test";
import { publishAppSelection, readAppSelection } from "@agent-native/shell";
import { selectedItemForSend } from "~/lib/selectedItem";
import { appViewContextForSend } from "~/lib/appViewContext";
import { render, act } from "../../../test/render";
import { TooltipProvider } from "../ui/tooltip";
import { AppSelectionChip } from "./AppSelectionChip";

const layer = {
  documentId: "doc",
  id: "2",
  kind: "layer",
  title: "Cover",
  metadata: { opacity: 0.5 },
};
it("attaches only the visible selection and honors dismissal, reselection and clearing", async () => {
  const publish = (value: unknown) =>
    act(() => publishAppSelection("test", "design", "Design", value));
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <TooltipProvider>
        <AppSelectionChip scope="draft" workspaceKey="test" launcher={false} />
      </TooltipProvider>
    </GTProvider>,
  );
  await publish({ ...layer, appId: "other" });
  await expect.element(screen.getByText("Cover")).toBeVisible();
  const selectedItem = selectedItemForSend("draft");
  expect(selectedItem?.appId).toBe("design");
  expect(selectedItemForSend("other")).toBeNull();
  const record = appViewContextForSend("Describe", null, "draft", new Set(), {
    selectedItem,
  })?.record;
  expect(record?.payload).toMatchObject({
    appId: "design",
    selection: JSON.stringify({
      id: "2",
      documentId: "doc",
      kind: "layer",
      title: "Cover",
      metadata: { opacity: 0.5 },
    }),
  });
  await screen.getByRole("button", { name: "Remove Cover from context" }).click();
  await publish(layer);
  expect(selectedItemForSend("draft")).toBeNull();
  await publish(null);
  await publish(layer);
  expect(selectedItemForSend("draft")?.id).toBe("2");
  await publish({ ...layer, id: "3", title: "Sky" });
  expect(selectedItemForSend("draft")?.title).toBe("Sky");
  await publish(null);
  expect(selectedItemForSend("draft")).toBeNull();
});
it("rejects nested, nonfinite and oversize selection data", () => {
  for (const metadata of [{ x: {} }, { x: NaN }, { text: "a".repeat(257) }])
    expect(readAppSelection({ ...layer, metadata })).toBeNull();
  expect(readAppSelection({ ...layer, title: "a".repeat(200) })).toEqual({
    ...layer,
    title: "a".repeat(200),
  });
});
