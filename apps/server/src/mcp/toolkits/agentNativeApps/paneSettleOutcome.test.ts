import { describe, expect, it } from "vite-plus/test";

import { paneSettleOutcome } from "./handlers.ts";

const pane = (note?: string) => ({
  app: "mail",
  url: "https://example.test/mail/home",
  title: "Mail",
  screen: "x",
  ...(note === undefined ? {} : { note }),
});

describe("paneSettleOutcome", () => {
  it("tells a refresh that spent its budget from one that settled", () => {
    expect(paneSettleOutcome(undefined)).toBe("none");
    expect(
      paneSettleOutcome({ app: "mail", status: "error", code: "pane_not_available", message: "m" }),
    ).toBe("failed");
    expect(paneSettleOutcome(pane())).toBe("settled");
    expect(paneSettleOutcome(pane("Pane snapshot may predate the update."))).toBe("stale");
    expect(
      paneSettleOutcome(
        pane("Pane snapshot may predate the update. Pane snapshot only; it may lack rows."),
      ),
    ).toBe("stale");
    expect(paneSettleOutcome(pane("Pane snapshot only; it may lack rows."))).toBe("partial");
    expect(paneSettleOutcome(pane("The app routed /a to /b."))).toBe("settled");
  });
});
