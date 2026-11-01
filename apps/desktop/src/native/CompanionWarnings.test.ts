import { describe, expect, it } from "vite-plus/test";
import { createCompanionWarnings } from "./CompanionWarnings.ts";
describe("companion cleanup warnings", () => {
  it("recognizes only exact bounded status lines and keeps child streams separate", () => {
    const warnings = createCompanionWarnings();
    const first = warnings.collect();
    const second = warnings.collect();
    first("unrecognized arbitrary output\nbridge remote recording cleanup unav");
    second("ailable\n");
    expect(warnings.list()).toEqual([]);
    first("ailable\n");
    expect(warnings.list()).toEqual(["remote-cleanup-unconfirmed"]);
    second("x".repeat(10000) + "\nbridge capture stop unconfirmed; run files preserved\n");
    expect(warnings.list()).toEqual(["remote-cleanup-unconfirmed", "files-retained"]);
    expect(JSON.stringify(warnings.list())).not.toContain("arbitrary");
  });
  it("marks forced termination as unconfirmed without leaking paths", () => {
    const warnings = createCompanionWarnings();
    warnings.interrupted();
    warnings.interrupted();
    expect(warnings.list()).toEqual(["files-retained", "remote-cleanup-unconfirmed"]);
  });
});
