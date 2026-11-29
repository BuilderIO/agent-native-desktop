import { describe, expect, it } from "vite-plus/test";

import {
  type FieldDescription,
  classifySensitiveField,
  isRiskyClick,
  isTypingKey,
} from "./BrowserSafety.ts";

const field = (overrides: Partial<FieldDescription>): FieldDescription => ({
  type: "text",
  autocomplete: "",
  name: "",
  id: "",
  label: "",
  ...overrides,
});

describe("classifySensitiveField", () => {
  it.each([
    [{ type: "password" }, "password"],
    [{ autocomplete: "new-password" }, "password"],
    [{ autocomplete: "one-time-code" }, "one-time-code"],
    [{ autocomplete: "section-pay cc-number" }, "payment"],
    [{ name: "otp_code" }, "one-time-code"],
    [{ label: "Enter the 6-digit verification code" }, "one-time-code"],
    [{ label: "Card number" }, "payment"],
    [{ id: "cvv" }, "payment"],
    [{ label: "Security code" }, "one-time-code"],
    [{ label: "Account passphrase" }, "password"],
    [{ label: "PIN" }, "password"],
  ] as const)("flags %j as %s", (overrides, kind) => {
    expect(classifySensitiveField(field(overrides))).toBe(kind);
  });

  it.each([
    { label: "Search" },
    { name: "email", autocomplete: "email" },
    { label: "Pinterest board" },
    { name: "username", autocomplete: "username" },
    { label: "Compass heading" },
  ])("leaves %j alone", (overrides) => {
    expect(classifySensitiveField(field(overrides))).toBeNull();
  });
});

describe("isRiskyClick", () => {
  it.each([
    "Buy now",
    "Place order",
    "Send message",
    "Submit",
    "Pay now",
    "Delete account",
    "Post reply",
    "Donate",
  ])("blocks %s", (label) => {
    expect(isRiskyClick({ label, submits: false, fields: [] })).toBe(true);
  });

  it.each(["Search", "Next", "Read more", "Open menu", "Add to cart", "Sign in with Google"])(
    "allows %s",
    (label) => {
      expect(isRiskyClick({ label, submits: false, fields: [] })).toBe(false);
    },
  );

  it("blocks a bland submit on a form that holds a secret", () => {
    const login = [field({ name: "email" }), field({ type: "password" })];
    expect(isRiskyClick({ label: "Continue", submits: true, fields: login })).toBe(true);
    expect(isRiskyClick({ label: "Continue", submits: false, fields: login })).toBe(false);
    expect(isRiskyClick({ label: "Continue", submits: true, fields: [field({ name: "q" })] })).toBe(
      false,
    );
  });
});

describe("isTypingKey", () => {
  it("separates characters from navigation and shortcuts", () => {
    expect(isTypingKey("a")).toBe(true);
    expect(isTypingKey("5")).toBe(true);
    expect(isTypingKey("Enter")).toBe(false);
    expect(isTypingKey("Tab")).toBe(false);
    expect(isTypingKey("a", ["Meta"])).toBe(false);
    expect(isTypingKey("a", ["Shift"])).toBe(true);
  });
});
