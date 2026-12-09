import { describe, expect, it } from "vite-plus/test";
import { smokeAppUrlOverridesResponse } from "./smokeAppUrlOverrides.ts";

describe("desktop smoke app URL overrides IPC response", () => {
  it("sets an empty synchronous response outside smoke mode", () => {
    const event: { returnValue?: Record<string, string> } = {};
    event.returnValue = smokeAppUrlOverridesResponse(false, undefined);
    expect(event.returnValue).toEqual({});
  });
});
