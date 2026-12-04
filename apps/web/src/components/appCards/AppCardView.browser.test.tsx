import type { AppCardSpec } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { AppCardView } from "./AppCardView";

const card: AppCardSpec = {
  id: "card-1",
  app: "Calendar",
  cardKind: "meeting_prep",
  title: "Meeting prep",
  subtitle: "A quick overview",
  status: "pending",
  snoozedUntil: null,
  draftPayload: { context: "Context", draft: "Draft" },
  primaryAction: { label: "Review conflict", kind: "send" },
  expandPath: "/meeting/1",
  embedCardUrl: "https://calendar.example/meeting/1",
};

it("keeps the inline preview inside the card's single outer border", async () => {
  await using screen = await render(<AppCardView card={card} />);

  const appCard = screen.getByTestId("app-card").element();
  const preview = screen.getByTitle("Meeting prep").element().parentElement;
  expect(appCard.className).toContain("border");
  expect(preview?.tagName).toBe("SECTION");
  expect(preview?.className).not.toContain("border");
  expect(preview?.className).toContain("overflow-hidden");
  expect(preview?.className).not.toContain("-mx-");
});
