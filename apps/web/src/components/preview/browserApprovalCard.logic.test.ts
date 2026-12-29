import type { BrowserApprovalKind } from "@t3tools/contracts/browserApproval";
import { describe, expect, it } from "vite-plus/test";

import { m } from "~/i18n/messages";
import { browserApprovalChoices } from "./browserApprovalCard.logic";

const choices = (kind: BrowserApprovalKind) =>
  browserApprovalChoices(kind).map((choice) => [choice.decision, m(choice.label)]);

describe("browserApprovalChoices", () => {
  it("offers a step that submits only approve or deny", () => {
    expect(choices("action")).toEqual([
      ["deny", "Deny"],
      ["allow", "Approve"],
    ]);
  });

  it("offers a saved login only fill in or deny", () => {
    expect(choices("credential")).toEqual([
      ["deny", "Deny"],
      ["allow", "Fill in"],
    ]);
  });

  it("offers a site the chat, every chat, a block, or a deny", () => {
    expect(choices("site")).toEqual([
      ["blockSite", "Block site"],
      ["deny", "Deny"],
      ["allowSite", "Always allow"],
      ["allow", "Allow for this chat"],
    ]);
  });

  it.each(["action", "credential", "site"] as const)(
    "marks exactly one answer primary, and it is the last non-quiet one, for %s",
    (kind) => {
      const offered = browserApprovalChoices(kind);
      const primary = offered.filter((choice) => choice.emphasis === "primary");
      expect(primary).toHaveLength(1);
      expect(primary[0]?.decision).toBe("allow");
      expect(offered.at(-1)).toBe(primary[0]);
    },
  );

  it("never makes a permanent decision the primary one", () => {
    for (const kind of ["action", "credential", "site"] as const) {
      for (const choice of browserApprovalChoices(kind)) {
        if (choice.decision === "allowSite" || choice.decision === "blockSite") {
          expect(choice.emphasis).not.toBe("primary");
        }
      }
    }
  });

  it("only offers a permanent answer on a site question", () => {
    for (const kind of ["action", "credential"] as const) {
      const decisions = browserApprovalChoices(kind).map((choice) => choice.decision);
      expect(decisions).not.toContain("allowSite");
      expect(decisions).not.toContain("blockSite");
    }
  });
});
