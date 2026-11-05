import { describe, expect, it } from "vite-plus/test";
import { isAuthAppSession, isRegisteredAppSession, registerAppSession } from "./authPolicy";

describe("workspace close session scope", () => {
  it("protects local app editors without allowing hosted sign-in", () => {
    const local = {};
    registerAppSession(local, "http://127.0.0.1:4173");
    expect(isRegisteredAppSession(local)).toBe(true);
    expect(isAuthAppSession(local)).toBe(false);
    expect(isRegisteredAppSession({})).toBe(false);
  });
});
