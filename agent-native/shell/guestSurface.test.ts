import { expect, it } from "vite-plus/test";
import {
  GUEST_SURFACE_ATTRIBUTE,
  GUEST_SURFACE_VARIABLE,
  adoptGuestSurface,
  applyGuestSurface,
  parseGuestSurfaceColor,
} from "./guestSurface";

it("accepts the opaque colours the guest apps actually paint", () => {
  expect(parseGuestSurfaceColor("rgb(10, 10, 10)")).toBe("rgb(10, 10, 10)");
  expect(parseGuestSurfaceColor("rgb(20,20,20)")).toBe("rgb(20, 20, 20)");
  expect(parseGuestSurfaceColor("rgba(255, 255, 255, 1)")).toBe("rgb(255, 255, 255)");
});

it("refuses anything that would erase or mispaint the shell frame", () => {
  for (const value of [
    "rgba(0, 0, 0, 0)",
    "transparent",
    "",
    "red",
    "rgb(300, 0, 0)",
    null,
    undefined,
    42,
  ]) {
    expect(parseGuestSurfaceColor(value)).toBeNull();
  }
});

it("applies and clears the adopted surface on the document", () => {
  const attributes = new Map<string, string>();
  const properties = new Map<string, string>();
  const element = {
    setAttribute: (name: string, value: string) => attributes.set(name, value),
    removeAttribute: (name: string) => attributes.delete(name),
    style: {
      setProperty: (name: string, value: string) => properties.set(name, value),
      removeProperty: (name: string) => properties.delete(name),
    },
  };
  applyGuestSurface("rgb(10, 10, 10)", element);
  expect(attributes.get(GUEST_SURFACE_ATTRIBUTE)).toBe("rgb(10, 10, 10)");
  expect(properties.get(GUEST_SURFACE_VARIABLE)).toBe("rgb(10, 10, 10)");
  applyGuestSurface("transparent", element);
  expect(attributes.has(GUEST_SURFACE_ATTRIBUTE)).toBe(false);
  expect(properties.has(GUEST_SURFACE_VARIABLE)).toBe(false);
});

it("adopts the colour a guest reports, and stays put when the guest cannot answer", async () => {
  const seen: Array<string | null> = [];
  const element = {
    setAttribute: (_n: string, value: string) => seen.push(value),
    removeAttribute: (_n: string) => seen.push(null),
    style: { setProperty: () => {}, removeProperty: () => {} },
  };
  await expect(
    adoptGuestSurface({ executeJavaScript: async () => "rgb(10, 10, 10)" }, element as never),
  ).resolves.toBe("rgb(10, 10, 10)");
  await expect(
    adoptGuestSurface({ executeJavaScript: async () => "transparent" }, element as never),
  ).resolves.toBeNull();
  await expect(
    adoptGuestSurface(
      {
        executeJavaScript: async () => {
          throw new Error("gone");
        },
      },
      element as never,
    ),
  ).resolves.toBeNull();
  await expect(adoptGuestSurface({}, element as never)).resolves.toBeNull();
  expect(seen).toEqual(["rgb(10, 10, 10)", null]);
});

it("calls the guest's method on the guest, not detached from it", async () => {
  // Electron's webview.executeJavaScript throws "Illegal invocation" when called detached; that made the first
  // version of this fix silently clear the frame instead of adopting the app colour.
  const guest = {
    seenThis: false,
    async executeJavaScript(this: { seenThis: boolean }, _code: string) {
      this.seenThis = true;
      return "rgb(10, 10, 10)";
    },
  };
  const element = {
    setAttribute: (_n: string, _v: string) => {},
    removeAttribute: (_n: string) => {},
    style: { setProperty: () => {}, removeProperty: () => {} },
  };
  await expect(adoptGuestSurface(guest, element as never)).resolves.toBe("rgb(10, 10, 10)");
  expect(guest.seenThis).toBe(true);
});
