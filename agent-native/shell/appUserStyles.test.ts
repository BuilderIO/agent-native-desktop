import { beforeEach, describe, expect, it } from "vite-plus/test";
import {
  appUserStyleAppliesTo,
  applyAppUserStyle,
  readAppUserStyle,
  undoAppUserStyle,
  validateAppUserCss,
} from "./appUserStyles";

describe("app user styles", () => {
  it.each([
    "@import url(https://evil.example/x.css);",
    "a{background:url(https://evil.example/p.png)}",
    "a{background:image-set('https://evil.example/p.png' 1x)}",
    "a{background:u\\72l(https://evil.example/p.png)}",
    "a{background:src('https://evil.example/p.png')}",
    "a{width:expression(alert(1))}",
  ])("blocks network and script reach: %s", (css) =>
    expect(validateAppUserCss(css)).toBe("blocked"),
  );

  it("allows plain appearance rules, inline data urls and gap/font-src like names", () => {
    expect(validateAppUserCss("body{background:#10243a}.a{gap:4px}")).toBe("ok");
    expect(validateAppUserCss("a{background:url(data:image/png;base64,AAAA)}")).toBe("ok");
    expect(validateAppUserCss("a{unicode-range:U+0-7F;font-display:swap}")).toBe("ok");
    expect(validateAppUserCss("x".repeat(64 * 1024 + 1))).toBe("too-large");
  });

  it("never applies on sign-in, consent or off-origin pages", () => {
    const app = "https://mail.example.com/";
    expect(appUserStyleAppliesTo("https://mail.example.com/inbox", app)).toBe(true);
    expect(appUserStyleAppliesTo("https://mail.example.com/login", app)).toBe(false);
    expect(appUserStyleAppliesTo("https://mail.example.com/_agent-native/oauth/consent", app)).toBe(
      false,
    );
    expect(appUserStyleAppliesTo("https://accounts.idp.example/signin", app)).toBe(false);
    expect(appUserStyleAppliesTo("", app)).toBe(false);
  });

  it("stays inside the app mount, not sibling apps on the same origin", () => {
    const app = "https://labs.example.com/mail-2";
    expect(appUserStyleAppliesTo("https://labs.example.com/mail-2", app)).toBe(true);
    expect(appUserStyleAppliesTo("https://labs.example.com/mail-2/inbox", app)).toBe(true);
    for (const sibling of ["/calendar-2", "/mail-22", "/mail-2x/inbox", "/dispatch", "/"]) {
      expect(appUserStyleAppliesTo(`https://labs.example.com${sibling}`, app)).toBe(false);
    }
  });

  describe("store", () => {
    beforeEach(() => {
      const data = new Map<string, string>();
      Object.assign(globalThis, {
        localStorage: {
          getItem: (k: string) => data.get(k) ?? null,
          setItem: (k: string, v: string) => void data.set(k, v),
        },
        window: { addEventListener() {}, removeEventListener() {} },
      });
    });

    it("keeps styles per app, undoes, redoes and resets without touching other apps", () => {
      const a = '["ws","a"]';
      const b = '["ws","b"]';
      expect(applyAppUserStyle(a, "body{color:red}")).toBe(true);
      expect(applyAppUserStyle(a, "body{color:blue}")).toBe(true);
      expect(applyAppUserStyle(b, "body{color:green}")).toBe(true);
      undoAppUserStyle(a);
      expect(readAppUserStyle(a).css).toBe("body{color:red}");
      undoAppUserStyle(a);
      expect(readAppUserStyle(a).css).toBe("body{color:blue}");
      applyAppUserStyle(a, "");
      expect(readAppUserStyle(a).css).toBe("");
      expect(readAppUserStyle(b).css).toBe("body{color:green}");
      expect(applyAppUserStyle(a, "@import 'x';")).toBe(false);
      expect(readAppUserStyle(a).css).toBe("");
    });
  });
});
